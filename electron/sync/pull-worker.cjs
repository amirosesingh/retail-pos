const { canonicalEntityKey } = require("./entity-key.cjs");
const { readPage, MAX_PAGE_BYTES } = require("./page-policy.cjs");
const { refreshTable } = require("../jobs/bootstrap.cjs");
const {prepareShiftGraphs,applyShiftGraphs} = require("./shift-graph.cjs");
const { posFeedFailed, posFeedCompleted } = require("./status-evidence.cjs");
const {prepareHistoryFeed}=require('./history-feed.cjs');
const grouped = require("./grouped-store-settings.cjs");
const handoff = require("./grouped-settings-handoff.cjs");
const { prepareLegacyCashPage, applyLegacyCashCoverage, legacyShiftInputs } = require("./grouped-cash-legacy.cjs");
const { applyGroupedCashReceipt, applyGroupedCashInTransaction, parseMixedCashGroup } = require("./grouped-cash-receipt.cjs");
const { assertStoreSettingsEditHandbackClear } = require("../db/store-settings-edit-outbox.cjs");
const { recordId } = require("./uuid-fields.cjs");
const { tagBootstrapDiagnostic } = require("../diagnostics.cjs");
const { assertSaleItemDownloadScope } = require("./sale-item-download-scope.cjs");
function assertGroupedPilotRunning(isPaused) {
  if (isPaused?.()) throw grouped.fail("The grouped settings pilot is paused.", "ESYNC_PAUSED");
}
function assertGroupedEnrollment(enrollment, source, branch) {
  if (enrollment && (enrollment.branchId !== branch || enrollment.terminalId !== recordId(source.terminal.tokenId) ||
      enrollment.projectOrigin !== source.project.projectOrigin || enrollment.backendOrigin !== source.base))
    throw grouped.fail("The grouped settings pilot does not match this terminal and project.", "ESYNC_GROUPED_SCOPE");
}
const SHIFT_GRAPH_TABLES = new Set(["shifts", "shift_cash_counts", "shift_reconciliations",
  "shift_close_events", "shift_notifications", "shift_variance_alerts"]);

class PullWorker {
  constructor({ connectionManager, cloud, checkpoints, registry, reader, conflicts, publish = () => {} }) {
    this.connectionManager = connectionManager; this.cloud = cloud; this.checkpoints = checkpoints;
    this.registry = registry; this.reader = reader; this.conflicts = conflicts; this.publish = publish;
  }
  async applyTable(transaction, table, changes, branchId, checkedPending) {
    if (!changes.length) return { applied: 0, conflicts: 0 };
    try {
    if (table.cloudTable === "sale_items") await assertSaleItemDownloadScope({ transaction, connectionManager: this.connectionManager, changes, branchId });
    const entityIds = changes.map((change) => String(change.entity_id));
    const pending = new Set([...(checkedPending ?? await this.reader.unacknowledged(table, entityIds, transaction, { branchId, changes }))].map(canonicalEntityKey));
    const safe = [];
    for (const change of changes) {
      if (!pending.has(canonicalEntityKey(change.entity_id))) { safe.push(change); continue; }
      if (table.cloudTable === "held_orders" && change.tombstone) {
        // Keep the page cursor until the pending write is acknowledged. Otherwise
        // an idempotent upload retry could swallow the only cleanup tombstone.
        throw Object.assign(new Error("Held bill cleanup is waiting for its pending upload."), {code:"EHELD_CLEANUP_PENDING"});
      }
      // A pending upload is a temporary ordering barrier, not a data conflict.
      // Retain the page cursor so this cloud revision is read again after the
      // local transaction is acknowledged; never overwrite or discard either.
      throw Object.assign(new Error("Cloud download is waiting for a pending local upload."), {
        code: "ELOCAL_UPLOAD_PENDING", table: table.cloudTable,
      });
    }
    const result = safe.length ? await this.cloud.applyLocalBatch(transaction, table, {
      rows: safe.filter((change) => !change.tombstone),
      tombstones: safe.filter((change) => change.tombstone),
      ...(SHIFT_GRAPH_TABLES.has(table.cloudTable) || table.cloudTable === "products" || table.cloudTable === "sale_items" ? { branchId } : {}),
    }) : null;
    if (SHIFT_GRAPH_TABLES.has(table.cloudTable) && (!result || result.deferred || result.conflicts ||
        result.applied + result.alreadyMatching !== safe.length)) {
      const blocked = result?.outcomes?.filter(item => ["deferred", "conflict"].includes(item.status)) ?? [];
      throw Object.assign(new Error(blocked[0]?.reason ?? "The cloud closing download was not confirmed locally. Its page remains pending."), {
        code: result?.conflicts ? "ESYNC_APPLY_CONFLICT" : "ESYNC_APPLY_DEFERRED", table: table.cloudTable, outcomes: blocked,
      });
    }
    return { applied: result?.applied ?? safe.length, alreadyMatching: result?.alreadyMatching ?? 0, conflicts: 0 };
    } catch (error) {
      // Attach only the registry-owned operation context. Keep the original
      // native error/code/SQL number and never copy query values or row data.
      try {
        if ((this.registry?.tables ?? []).some(known => known.cloudTable === table.cloudTable && known.sqlServerTable === table.sqlServerTable)) {
          if (error && typeof error === "object" && !Object.getOwnPropertyDescriptor(error, "table"))
            Object.defineProperty(error, "table", { value: table.cloudTable, configurable: true, writable: true, enumerable: true });
          tagBootstrapDiagnostic(error, { table: table.cloudTable, phase: "local_apply" });
        }
      } catch { /* Diagnostics cannot replace the original failure. */ }
      throw error;
    }
  }
  async groupedSettingsContext(enrollment = null) {
    const source = this.cloud.requestContext(false);
    const branch = grouped.operationsScope(source);
    const table = this.registry.tables.find(table => table.cloudTable === grouped.TABLE && table.sqlServerTable === grouped.TABLE && table.scope === "branch");
    if (!table || source.pool !== this.connectionManager.pool)
      throw grouped.fail("The grouped settings projection is unavailable on this database.");
    assertGroupedEnrollment(enrollment, source, branch);
    const databaseGuid = await grouped.readDatabaseGuid(source.pool.request());
    this.cloud.assertRequestContext(source, false);
    if (enrollment && enrollment.databaseGuid !== databaseGuid)
      throw grouped.fail("The grouped settings pilot does not match this SQL Server database.", "ESYNC_GROUPED_DATABASE_CHANGED");
    const projection = enrollment?.projection;
    const parseCash = projection === grouped.MIXED_PROJECTION
      ? (group, epoch) => parseMixedCashGroup(group, branch, epoch, recordId(source.terminal.tokenId), this.registry)
      : null;
    return { source, branch, table, databaseGuid, projection, parseCash, recovery: enrollment?.recovery,
      extended: enrollment?.extended === true };
  }
  async cashSenderHandoff({ source, branchId, terminalId, databaseGuid, feedEpoch, installationGeneration, writingNew }, pilot) {
    if (!pilot?.enrollment?.extended || (writingNew && pilot.mode !== "run")) return false;
    const context = await this.groupedSettingsContext(pilot.enrollment);
    if (context.source.fingerprint !== source.fingerprint || context.source.pool !== source.pool ||
        context.branch !== branchId || recordId(source.terminal.tokenId) !== terminalId ||
        context.databaseGuid !== databaseGuid) return false;
    const fence = await handoff.readFence(source.pool.request(), branchId);
    if (!fence) return false;
    handoff.assertGroupedFence(fence, context);
    const position = await grouped.readPosition(source.pool.request(), context);
    this.cloud.assertRequestContext(source, false);
    return position?.extended === true && position.epoch === feedEpoch && position.cashGeneration === installationGeneration &&
      (!writingNew || position.sealedSeq === undefined);
  }
  async assertGroupedProjection(context, transaction = null) {
    if (context.parseCash && context.handoff !== "return") return;
    if (await this.checkpoints.get(context.branch, grouped.MIXED_CHECKPOINT, "pull", transaction))
      throw grouped.fail("This scope requires the mixed financial recovery and handback path.", "ESYNC_GROUPED_REVIEW_REQUIRED");
  }
  async applyGroupedSettingsChange(transaction, context, current, next, change, snapshot, fence) {
    const { source, branch, table } = context;
    const local = await grouped.readLocalRow(transaction, table, change, "store_id", branch);
    await grouped.assertLocalTracking(transaction, branch);
    const entityId = JSON.stringify({ store_id: branch });
    const pending = await this.reader.unacknowledged(table, [entityId], transaction, { branchId: branch });
    if (pending.size) throw grouped.fail("A local settings edit is still pending upload.", "ELOCAL_UPLOAD_PENDING");
    if (context.handoff === "return") {
      const { row_version: rowVersion } = change.row_data;
      if (local?.matching !== 1 || rowVersion < handoff.assertGroupedFence(fence, context))
        throw grouped.fail("The local settings must match a verified snapshot covering the skipped legacy settings.",
          "ESYNC_GROUPED_REVIEW_REQUIRED");
      const legacy = await grouped.readLocalRow(transaction, table, { row_data: snapshot.legacyRow }, "store_id", branch);
      if (legacy?.matching !== 1)
        throw grouped.fail("The existing settings download cannot reproduce the verified local settings.",
          "ESYNC_GROUPED_REVIEW_REQUIRED");
      await assertStoreSettingsEditHandbackClear(transaction, { branchId: branch,
        terminalId: recordId(source.terminal.tokenId), rowVersion });
      await handoff.deleteFence(transaction, branch);
    }
    if (context.handoff === "prepare") {
      const legacy = await this.checkpoints.get(branch, "__feed__", "pull", transaction);
      if (!/^(?:0|[1-9]\d*)$/.test(legacy?.committed_cursor ?? "") ||
          !Number.isSafeInteger(Number(legacy.committed_cursor)) || local?.matching !== 1)
        throw grouped.fail("The legacy cursor and matching local settings baseline must be verified before handoff.", "ESYNC_GROUPED_REVIEW_REQUIRED");
      await this.checkpoints.save(branch, handoff.CHECKPOINT, "pull",
        { committed_cursor: handoff.fenceValue(context) }, transaction);
    }
    // The locked row, unchanged position and clear local upload evidence
    // permit a newer settings revision from this same expired feed.
    const recoveryCanReplace = snapshot?.replayExpired === true && context.handoff === "required" &&
      current?.epoch === next.epoch && BigInt(next.seq) > BigInt(current.seq) &&
      Number.isInteger(local?.row_version) && local.row_version > 0 && change.row_data.row_version > local.row_version;
    if (snapshot && local && local.matching !== 1 && !recoveryCanReplace)
      throw grouped.fail("The retained local settings differ from the snapshot. Review is required before advancing.", "ESYNC_GROUPED_REVIEW_REQUIRED");
    if (local?.matching === 1) return false;
    await this.applyTable(transaction, table, [change], branch, pending);
    if ((await grouped.readLocalRow(transaction, table, change, "store_id", branch))?.matching !== 1)
      throw grouped.fail("The native merge did not confirm the grouped settings row.", "ESYNC_GROUPED_REVIEW_REQUIRED");
    return true;
  }
  async commitGroupedChanges(context, position, next, { change, cash = [], stock = [], financial = null, snapshot = null }, isPaused = null) {
    const { source, branch, databaseGuid, projection } = context;
    assertGroupedPilotRunning(isPaused);
    this.cloud.assertRequestContext(source, false);
    const sql = this.connectionManager.sql();
    const transaction = new sql.Transaction(source.pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const changes = [];
    const recoveredTables = new Set();
    let recoveredCount = 0;
    try {
      if (await grouped.readDatabaseGuid(transaction.request()) !== databaseGuid)
        throw grouped.fail("The SQL Server database changed before the grouped settings apply.", "ESYNC_GROUPED_DATABASE_CHANGED");
      const fence = await handoff.readFence(transaction.request(), branch, true);
      if (context.handoff === "required" || context.handoff === "return") handoff.authorizeGroupedApply(transaction, context, fence);
      else if (fence) throw handoff.legacyFenced();
      await this.assertGroupedProjection(context, transaction);
      const current = await grouped.readPosition(transaction.request(), context, true);
      if (current === null ? position !== null : position === null ||
          current.epoch !== position.epoch || current.seq !== position.seq || current.upper !== position.upper ||
          current.extended !== position.extended || current.cashGeneration !== position.cashGeneration ||
          current.sealedSeq !== position.sealedSeq)
        throw grouped.fail("Another grouped settings apply advanced the saved position.", "ESYNC_GROUPED_POSITION_CHANGED");
      if ((current?.extended && !context.extended) || (context.extended && !current?.extended && !snapshot?.runId))
        throw grouped.fail("The scope requires a verified extended recovery boundary.", "ESYNC_GROUPED_REVIEW_REQUIRED");
      if (context.extended && !current?.extended) {
        const prepared = await transaction.request().query(`
          SELECT CASE WHEN OBJECT_ID(N'dbo.pos_sync_grouped_stock_v1',N'U') IS NOT NULL
            AND OBJECT_ID(N'dbo.pos_sync_sale_outbox_v1',N'U') IS NOT NULL
            AND OBJECT_ID(N'dbo.pos_sync_sale_acceptance_v1',N'U') IS NOT NULL THEN 1 ELSE 0 END AS ready;`);
        if (prepared.recordset?.[0]?.ready !== 1)
          throw grouped.fail("Extended synchronization storage is missing.", "ELOCAL_PENDING_UNVERIFIED");
        try { await require("./grouped-refund-native.cjs").assertRefundCaptureReady(transaction); }
        catch { throw grouped.fail("Native refund journal storage is missing or unverifiable.", "ELOCAL_PENDING_UNVERIFIED"); }
      }
      if (snapshot && current?.epoch === next.epoch &&
          (BigInt(next.seq) < BigInt(current.seq) || (current.upper !== null && BigInt(next.seq) < BigInt(current.upper))))
        throw grouped.fail("The grouped settings snapshot would regress the saved sequence.");
      if (context.parseCash && snapshot && current && current.epoch !== next.epoch)
        throw grouped.fail("The mixed snapshot cannot prove continuity across a changed financial epoch.", "ESYNC_GROUPED_REVIEW_REQUIRED");
      if (context.parseCash && snapshot && !current) {
        const settings = await grouped.readPosition(transaction.request(), { ...context, projection: undefined }, true);
        if (settings && (settings.epoch !== next.epoch || BigInt(next.seq) < BigInt(settings.upper ?? settings.seq)))
          throw grouped.fail("The mixed snapshot does not cover the existing settings position.", "ESYNC_GROUPED_REVIEW_REQUIRED");
      }
      if (change && await this.applyGroupedSettingsChange(transaction, context, current, next, change, snapshot, fence))
        changes.push({ table: grouped.TABLE, entityId: branch });
      for (const facts of cash) {
        assertGroupedPilotRunning(isPaused);
        const merged = await applyGroupedCashInTransaction(this, transaction, context, facts);
        changes.push(...merged.map(({ table, id }) => ({ table: table.cloudTable, entityId: id })));
      }
      const { applyFinancialCorrection } = require("./grouped-financial-corrections.cjs");
      const applyFinancial = async (facts, recoveringFinancial) => {
        const count = await applyFinancialCorrection(this, transaction,
          { ...context, financialEpoch: next.epoch, recoveringFinancial }, facts);
        if (count) {
          for (const row of facts.changes) recoveredTables.add(row.table_name);
          if (facts.receiptGraph) for (const name of ["sales", "sale_items", "payment_transactions"]) recoveredTables.add(name);
        }
        recoveredCount += count;
      };
      if (financial) await applyFinancial(financial, false);
      if (stock.length) {
        const { applyGroupedStock } = require("./grouped-live-stock.cjs");
        const count = await applyGroupedStock(this, transaction, branch, stock, { epoch: next.epoch, seq: next.seq });
        if (count) recoveredTables.add("products");
        recoveredCount += count;
      }
      if (snapshot?.runId) {
        const assertCurrent = () => {
          assertGroupedPilotRunning(isPaused);
          this.cloud.assertRequestContext(source, false);
        };
        const { applyPagedRecovery } = require("./grouped-paged-recovery.cjs");
        const stockChanged = await applyPagedRecovery(this, transaction, context, snapshot, async (facts, seq, cashSuccessor) => {
          if (context.extended && current && BigInt(seq) <= BigInt(current.seq)) return;
          const merged = await applyGroupedCashInTransaction(this, transaction,
            context.extended ? { ...context, retiredStockEpoch: next.epoch, cashSuccessor } : context, facts);
          for (const { table } of merged) recoveredTables.add(table.cloudTable);
          recoveredCount += merged.length;
        }, assertCurrent, async facts => {
          if (current?.extended && BigInt(facts.seq) <= BigInt(current.seq)) return;
          await applyFinancial(facts, true);
        });
        if (stockChanged) recoveredTables.add("products");
        recoveredCount += stockChanged;
      }
      this.cloud.assertRequestContext(source, false);
      const cashGeneration = snapshot ? (snapshot.cashInstallation?.database_guid === databaseGuid
        ? snapshot.cashInstallation.generation : null) : current?.cashGeneration ?? null;
      const sealedSeq = snapshot?.sealedSeq ?? next.sealedSeq ?? current?.sealedSeq;
      if (current?.sealedSeq !== undefined && current.sealedSeq !== sealedSeq)
        throw grouped.fail("The cloud financial handback boundary changed.", "ESYNC_GROUPED_REVIEW_REQUIRED");
      await this.checkpoints.save(branch, grouped.checkpointFor(projection), "pull",
        { committed_cursor: JSON.stringify({ source: source.fingerprint, databaseGuid, ...next,
          ...(context.extended ? { extended: true, cashGeneration, sealedSeq } : {}) }) }, transaction);
      this.cloud.assertRequestContext(source, false);
      assertGroupedPilotRunning(isPaused);
      if (snapshot && snapshot.expires <= Date.now()) throw grouped.fail("The grouped settings snapshot pin expired.");
      await transaction.commit();
    } catch (error) {
      await Promise.resolve(transaction.rollback()).catch(() => undefined);
      throw error;
    }
    if (changes.length || recoveredCount) this.publish({ kind: "general", branchId: branch, source: "cloud",
      tables: [...new Set([...changes.map(({ table }) => table), ...recoveredTables])], changes });
    return changes.length + recoveredCount;
  }
  applyGroupedCashReceipt(input) {
    return applyGroupedCashReceipt(this, input);
  }

  async installGroupedSettingsSnapshot() {
    return this.installGroupedSettingsSnapshotFor(await this.groupedSettingsContext());
  }
  async prepareGroupedSettingsHandoff(enrollment, isPaused) {
    const context = await this.groupedSettingsContext(enrollment);
    return this.installGroupedSettingsSnapshotFor({ ...context, handoff: "prepare" }, isPaused);
  }
  async ensureGroupedSettingsHandoff(enrollment, isPaused) {
    const context = await this.groupedSettingsContext(enrollment);
    const fence = await handoff.readFence(context.source.pool.request(), context.branch);
    if (fence) {
      handoff.assertGroupedFence(fence, context);
      if (context.extended && !(await grouped.readPosition(context.source.pool.request(), context))?.extended)
        await this.installGroupedSettingsSnapshotFor({ ...context, handoff: "required" }, isPaused, true);
    } else await this.installGroupedSettingsSnapshotFor({ ...context, handoff: "prepare" }, isPaused);
  }
  async returnGroupedSettingsHandoff(enrollment, isPaused) {
    const context = await this.groupedSettingsContext(enrollment);
    const fence = await handoff.readFence(context.source.pool.request(), context.branch);
    if (fence) {
      handoff.assertGroupedFence(fence, context);
      if (context.extended) return this.returnExtendedHandoff(enrollment, context, isPaused);
      return this.installGroupedSettingsSnapshotFor({ ...context, projection: undefined, parseCash: null, handoff: "return" }, isPaused);
    }
    return null;
  }
  async returnExtendedHandoff(enrollment, context, isPaused = () => false) {
    const { source, branch, table, databaseGuid } = context;
    const progress = await this.runGroupedSettingsPilot(enrollment, isPaused);
    if (progress.status === "REVIEW_REQUIRED")
      throw grouped.fail("The grouped checkpoint needs review before handback.", "ESYNC_GROUPED_REVIEW_REQUIRED");
    if (progress.status === "PAUSED") assertGroupedPilotRunning(isPaused);
    if (progress.status !== "CAUGHT_UP" || !progress.position || progress.position.upper !== null)
      throw grouped.fail("Grouped transactions are still catching up before handback.", "ELOCAL_UPLOAD_PENDING");
    if (progress.sealedSeq === null || progress.sealedSeq === undefined ||
        BigInt(progress.position.seq) < BigInt(progress.sealedSeq))
      throw grouped.fail("The cloud financial feed has not sealed its handback boundary.", "ESYNC_GROUPED_REVIEW_REQUIRED");
    const legacy = await this.cloud.bootstrapPage({ table: grouped.TABLE, branchId: branch, historyDays: 90, cursor: null, limit: 100 });
    const row = legacy?.rows?.[0];
    if (legacy?.rows?.length !== 1 || legacy.cursor !== null || row?.store_id !== branch ||
        !Number.isInteger(Number(row.row_version)) || table.columns.some(column => !Object.hasOwn(row, column.cloudColumn)))
      throw grouped.fail("The legacy settings download could not confirm the handback boundary.", "ESYNC_GROUPED_REVIEW_REQUIRED");
    const sql = this.connectionManager.sql();
    const transaction = new sql.Transaction(source.pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      assertGroupedPilotRunning(isPaused);
      this.cloud.assertRequestContext(source, false);
      if (await grouped.readDatabaseGuid(transaction.request()) !== databaseGuid)
        throw grouped.fail("The SQL Server database changed before handback.", "ESYNC_GROUPED_DATABASE_CHANGED");
      const legacyVersion = handoff.assertGroupedFence(await handoff.readFence(transaction.request(), branch, true), context);
      const position = await grouped.readPosition(transaction.request(), context, true);
      const legacyCheckpoint = await this.checkpoints.get(branch, "__feed__", "pull", transaction);
      if (!position?.extended || position.epoch !== progress.position.epoch || position.seq !== progress.position.seq ||
          position.upper !== null || !/^(?:0|[1-9]\d*)$/.test(legacyCheckpoint?.committed_cursor ?? "") ||
          !Number.isSafeInteger(Number(legacyCheckpoint.committed_cursor)) || Number(row.row_version) < legacyVersion ||
          (await grouped.readLocalRow(transaction, table, { row_data: row }, "store_id", branch))?.matching !== 1)
        throw grouped.fail("The local database does not match the verified handback boundary.", "ESYNC_GROUPED_REVIEW_REQUIRED");
      await grouped.assertLocalTracking(transaction, branch);
      await assertStoreSettingsEditHandbackClear(transaction, { branchId: branch,
        terminalId: recordId(source.terminal.tokenId), rowVersion: Number(row.row_version) });
      await handoff.assertCashHandbackClear(transaction, branch, position.epoch, position.seq);
      const { assertRefundHandbackClear } = require("./grouped-refund-native.cjs");
      try { await assertRefundHandbackClear(transaction, branch, position.epoch, position.seq); }
      catch (error) {
        if (error?.code !== "ESYNC_REFUND_REVIEW_REQUIRED") throw error;
        throw grouped.fail("A grouped refund still needs confirmation and download.", "ELOCAL_UPLOAD_PENDING");
      }
      await transaction.request().input("branch", branch).input("entity", grouped.MIXED_CHECKPOINT).query(`
        DELETE FROM dbo.sync_checkpoints WHERE organization_id=N'default' AND branch_id=@branch
          AND entity_type=@entity AND direction=N'pull';`);
      await handoff.deleteFence(transaction, branch);
      this.cloud.assertRequestContext(source, false);
      assertGroupedPilotRunning(isPaused);
      await transaction.commit();
      return progress.position;
    } catch (error) {
      await Promise.resolve(transaction.rollback()).catch(() => undefined);
      throw error;
    }
  }
  async installGroupedSettingsSnapshotFor(context, isPaused = null, replayExpired = false) {
    const { source, branch, table, projection, parseCash } = context;
    await this.assertGroupedProjection(context);
    const position = await grouped.readPosition(source.pool.request(), context);
    assertGroupedPilotRunning(isPaused);
    const { RECOVERY, stagePagedRecovery } = require("./grouped-paged-recovery.cjs");
    if (context.recovery === RECOVERY && parseCash) {
      const snapshot = await stagePagedRecovery(this.cloud, { ...context,
        atLeastSeq: context.extended ? position?.upper ?? position?.seq : undefined }, () => {
        assertGroupedPilotRunning(isPaused);
        this.cloud.assertRequestContext(source, false);
      });
      try {
        snapshot.replayExpired = replayExpired;
        const { epoch, seq, change } = snapshot;
        const changed = await this.commitGroupedChanges(context, position, { epoch, seq, upper: null },
          { change, snapshot }, isPaused);
        await snapshot.clear().catch(() => {});
        return { epoch, seq, changed: changed > 0 };
      } catch (error) {
        if (error?.code === "ESYNC_GROUPED_PROTOCOL") await snapshot.clear().catch(() => {});
        throw error;
      }
    }
    const response = await this.cloud.groupedSettingsSnapshot(source, projection);
    assertGroupedPilotRunning(isPaused);
    const snapshot = grouped.snapshotFor(response, branch, table, parseCash);
    snapshot.replayExpired = replayExpired;
    const { epoch, seq, change } = snapshot;
    if (context.handoff === "return") {
      const legacy = await this.cloud.bootstrapPage({ table: grouped.TABLE, branchId: branch,
        historyDays: 90, cursor: null, limit: 100 });
      this.cloud.assertRequestContext(source, false);
      assertGroupedPilotRunning(isPaused);
      const row = legacy?.rows?.[0];
      if (!Array.isArray(legacy?.rows) || legacy.rows.length !== 1 || legacy.cursor !== null ||
          !row || row.store_id !== branch || Number(row.row_version) !== change.row_data.row_version ||
          table.columns.some(column => !Object.hasOwn(row, column.cloudColumn)))
        throw grouped.fail("The existing settings download did not confirm a complete same-revision branch row.",
          "ESYNC_GROUPED_REVIEW_REQUIRED");
      snapshot.legacyRow = row;
    }
    const changed = (await this.commitGroupedChanges(context, position, { epoch, seq, upper: null },
      { change, cash: snapshot.cash, snapshot }, isPaused)) > 0;
    return { epoch, seq, changed };
  }
  async pullGroupedSettingsPage({ limit = 100 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw grouped.fail("The grouped settings page limit must be between 1 and 100.");
    return this.pullGroupedSettingsPageFor(await this.groupedSettingsContext(), limit);
  }
  async pullGroupedSettingsPageFor(context, limit, isPaused = null) {
    const { source, branch, table, projection, parseCash } = context;
    await this.assertGroupedProjection(context);
    let position = await grouped.readPosition(source.pool.request(), context);
    if (!position || (context.extended && !position.extended))
      return { status: "SNAPSHOT_REQUIRED", reason: "UNINITIALIZED" };
    if (position.extended && !context.extended)
      throw grouped.fail("This scope requires the extended grouped feed.", "ESYNC_GROUPED_REVIEW_REQUIRED");
    assertGroupedPilotRunning(isPaused);
    const page = await this.cloud.pullGroupedSettings(source, position, limit, projection, context.extended);
    assertGroupedPilotRunning(isPaused);
    if (grouped.snapshotRequired(page)) return page;
    const groups = grouped.groupsFor(page, branch, table, position, limit, parseCash, context.extended);
    if (position.sealedSeq !== undefined && page.sealed_seq !== position.sealedSeq)
      throw grouped.fail("The cloud financial handback boundary changed.", "ESYNC_GROUPED_REVIEW_REQUIRED");
    const sealedSeq = page.sealed_seq;
    if (!groups.length && sealedSeq !== undefined && position.sealedSeq === undefined)
      await this.commitGroupedChanges(context, position, { epoch: position.epoch, seq: position.seq,
        upper: position.upper, sealedSeq }, {}, isPaused);
    let merged = 0;
    for (const group of groups) {
      const next = { epoch: position.epoch, seq: group.seq, upper: group.seq === page.upper_seq ? null : page.upper_seq,
        ...(sealedSeq === undefined ? {} : { sealedSeq }) };
      try {
        merged += await this.commitGroupedChanges(context, position, next,
          { change: group.change, cash: group.cash ? [group.cash] : [], stock: group.stock, financial: group.financial }, isPaused);
      } catch (error) {
        if (["ELOCAL_UPLOAD_PENDING", "ESYNC_CASH_RECEIPT_DEPENDENCY"].includes(error?.code))
          return { status: "DEFERRED", reason: error.code, merged, seq: position.seq, hasMore: true };
        throw error;
      }
      position = { ...next, ...(context.extended ? { extended: true, cashGeneration: position.cashGeneration } : {}) };
    }
    return { status: "OK", merged, seq: position.seq, hasMore: page.has_more,
      ...(context.extended ? { sealedSeq: page.sealed_seq ?? null } : {}) };
  }
  async runGroupedSettingsPilot(enrollment, isPaused) {
    const context = { ...await this.groupedSettingsContext(enrollment), handoff: "required" };
    const { source, branch } = context;
    handoff.assertGroupedFence(await handoff.readFence(source.pool.request(), branch), context);
    let snapshotUsed = false;
    const progress = async (status, reason = null, sealedSeq = null) => {
      this.cloud.assertRequestContext(source, false);
      const position = await grouped.readPosition(source.pool.request(), context);
      this.cloud.assertRequestContext(source, false);
      const saved = position ? { epoch: position.epoch, seq: position.seq, upper: position.upper } : null;
      return { status, reason, branchId: branch, position: saved, ...(context.extended ? { sealedSeq } : {}) };
    };
    try {
      let pages = 0;
      while (pages < 2 && !isPaused()) {
        const result = await this.pullGroupedSettingsPageFor(context, 25, isPaused);
        if (result.status === "SNAPSHOT_REQUIRED") {
          if (isPaused()) break;
          if (snapshotUsed || !["UNINITIALIZED", "REPLAY_EXPIRED", "EPOCH_MISMATCH"].includes(result.reason))
            return progress("REVIEW_REQUIRED", result.reason);
          await this.installGroupedSettingsSnapshotFor(context, isPaused, result.reason === "REPLAY_EXPIRED");
          snapshotUsed = true;
          continue;
        }
        if (result.status === "DEFERRED") return progress("DEFERRED", result.reason);
        if (!result.hasMore) return progress("CAUGHT_UP", null, result.sealedSeq);
        pages++;
      }
      return progress(isPaused() ? "PAUSED" : "MORE");
    } catch (error) {
      if (error?.code === "ESYNC_PAUSED") return progress("PAUSED");
      if (["ELOCAL_UPLOAD_PENDING", "ESYNC_CASH_RECEIPT_DEPENDENCY"].includes(error?.code))
        return progress("DEFERRED", error.code);
      if (["ESYNC_GROUPED_REVIEW_REQUIRED", "ELOCAL_PENDING_UNVERIFIED", "ESYNC_CASH_RECEIPT_PROTOCOL", "ESYNC_FINANCIAL_GROUP_PROTOCOL",
        "ESYNC_GROUPED_SHIFT_PROTOCOL", "ESYNC_GROUPED_DRAWER_PROTOCOL",
        "ESYNC_CASH_RECEIPT_REVIEW"].includes(error?.code))
        return progress("REVIEW_REQUIRED", error.code);
      if (["GROUPED_FEED_UNAVAILABLE", "HTTP_401", "HTTP_403"].includes(error?.code))
        return progress("UNAVAILABLE", error.code);
      if (error?.code === "ESYNC_GROUPED_PROTOCOL" || error?.code === "GROUPED_FEED_PROTOCOL")
        return progress("REVIEW_REQUIRED", error.code);
      if (["ETIMEDOUT", "ESYNC_GROUPED_POSITION_CHANGED"].includes(error?.code) || error instanceof TypeError || Number(error?.status) >= 500)
        return progress("RETRY", "ESYNC_GROUPED_RETRY");
      throw error;
    }
  }
  async ensureStoreGroups(batch, branchId) {
    const groupIds = [...new Set(batch.rows
      .filter((row) => row.table_name === "stores")
      .map((row) => String(row.row_data?.group_id ?? "").trim())
      .filter(Boolean))];
    if (!groupIds.length) return;
    const included = new Set(batch.rows
      .filter((row) => row.table_name === "store_groups")
      .map((row) => String(row.row_data?.id ?? "")));
    const needed = groupIds.filter((id) => !included.has(id));
    if (!needed.length) return;
    const sql = this.connectionManager.sql();
    const request = new sql.Request(this.connectionManager.pool);
    needed.forEach((id, index) => request.input(`group${index}`, id));
    const present = await request.query(`SELECT [id] FROM dbo.[store_groups] WHERE [id] IN (${needed.map((_, index) => `@group${index}`).join(",")});`);
    const existing = new Set((present.recordset ?? []).map((row) => String(row.id)));
    const missing = new Set(needed.filter((id) => !existing.has(id)));
    if (!missing.size) return;
    await refreshTable({
      registry: this.registry, cloud: this.cloud, connectionManager: this.connectionManager,
      branchId, tableName: "store_groups",
      rowFilter: (row) => {
        if (!missing.has(String(row.id))) return false;
        missing.delete(String(row.id));
        return true;
      },
    });
    if (missing.size) throw Object.assign(
      new Error(`The cloud store group ${[...missing].join(", ")} is missing. Check the store group on the server before retrying synchronization.`),
      { code: "ESTORE_GROUP_MISSING" },
    );
  }
  async ensureTicketDependencies(batch, branchId) {
    const completed = batch.rows.filter(row => row.table_name === "held_orders" && row.row_data?.status === "completed").map(row => row.row_data);
    const closing = batch.rows.filter(row => row.table_name === "shifts" && (row.row_data?.state !== "ACTIVE" || row.row_data?.closed_at)).map(row => String(row.row_data.id));
    const localTickets = [];
    for (const id of closing) {
      const result = await this.connectionManager.pool.request().input("shift", id).input("branch", branchId).query("SELECT id,bill_no,shift_id FROM dbo.held_orders WHERE store_id=@branch AND (shift_id=@shift OR shift_id IS NULL) AND status NOT IN ('completed','cancelled');");
      localTickets.push(...(result.recordset ?? []));
    }
    const bills = new Set([...completed.filter(row => !String(row.note ?? "").startsWith("booking:")), ...localTickets].map(row => row.bill_no).filter(Boolean));
    const bookings = new Set(completed.filter(row => String(row.note ?? "").startsWith("booking:")).map(row => row.note.slice(8)));
    const missingBills = new Set();
    for (const bill of bills) {
      const result = await this.connectionManager.pool.request().input("bill", bill).input("branch", branchId).query("SELECT id FROM dbo.sales WHERE store_id=@branch AND bill_number=@bill;");
      if (!result.recordset?.length) missingBills.add(bill);
    }
    const refresh = (tableName, rowFilter) => refreshTable({registry:this.registry,cloud:this.cloud,connectionManager:this.connectionManager,reader:this.reader,branchId,historyDays:7300,tableName,rowFilter});
    if (missingBills.size) await refresh("sales", row => missingBills.has(row.bill_number));
    for (const id of [...bookings]) {
      const result = await this.connectionManager.pool.request().input("id", id).input("branch", branchId).query("SELECT id FROM dbo.bookings WHERE store_id=@branch AND CONVERT(nvarchar(36),id)=@id;");
      if (result.recordset?.length) bookings.delete(id);
    }
    if (bookings.size || localTickets.length) await refresh("bookings", row => bookings.has(String(row.id)) || closing.includes(String(row.shift_id)));
    if (localTickets.length) {
      const ids = new Set(localTickets.map(row => String(row.id)));
      await refresh("held_orders", row => ids.has(String(row.id)));
    }
  }
  async legacySettingsPage(transaction, batch, branch, source, enrollment, checkpoint) {
    if (!enrollment) return batch;
    const settings = [...batch.rows, ...batch.tombstones].filter(change => change.table_name === grouped.TABLE);
    if (!settings.length) return batch;
    const fence = await handoff.readFence(transaction.request(), branch, true);
    if (!fence) return batch;
    if (!source) throw handoff.legacyFenced();
    this.cloud.assertRequestContext(source, false);
    if (grouped.operationsScope(source) !== branch) throw handoff.legacyFenced();
    assertGroupedEnrollment(enrollment, source, branch);
    const databaseGuid = await grouped.readDatabaseGuid(transaction.request());
    const context = { source, databaseGuid };
    if (enrollment.databaseGuid !== databaseGuid) throw handoff.legacyFenced();
    const oldVersion = handoff.assertGroupedFence(fence, context);
    const legacyVersion = handoff.legacySettingsVersion(settings, branch);
    const current = await this.checkpoints.get(branch, "__feed__", "pull", transaction);
    if (String(current?.committed_cursor ?? "") !== String(checkpoint?.committed_cursor ?? ""))
      throw grouped.fail("Another legacy download advanced the settings overlap page.", "ESYNC_CURSOR");
    if (legacyVersion > oldVersion)
      await this.checkpoints.save(branch, handoff.CHECKPOINT, "pull",
        { committed_cursor: handoff.fenceValue(context, legacyVersion) }, transaction);
    return { ...batch, rows: batch.rows.filter(change => change.table_name !== grouped.TABLE),
      tombstones: batch.tombstones.filter(change => change.table_name !== grouped.TABLE) };
  }
  async run({ branchId, batchSize = 500, skipMembership = false, onProgress = () => {}, onWork, extendedHandback = false }, enrollment = null) {
    if (!branchId) throw new Error("A branch is required for synchronization.");
    const assertScope = this.cloud.captureSyncScope?.(branchId);
    // A single legacy settings/audit row can approach 2 MiB. Keep downloads at
    // the database's byte-safe minimum even when a caller asks for a larger
    // upload batch through the coordinator's shared options object.
    batchSize = 100;
    let merged = 0; let conflictCount = 0; let membershipMirrored = 0; let membershipDeferred = false; let deferredHeldDeletion = false; let deferredLocalChanges = false;
    try {
    let groupedSource = null;
    let cashContext = null;
    if (enrollment) {
      try { groupedSource = this.cloud.requestContext(false); }
      catch { /* The legacy page remains guarded if its settings need the pilot. */ }
      if (enrollment.projection === grouped.MIXED_PROJECTION) {
        cashContext = await this.groupedSettingsContext(enrollment);
        if (cashContext.branch !== branchId) throw handoff.legacyFenced();
        groupedSource = cashContext.source;
        if (cashContext.extended && extendedHandback && !await grouped.readPosition(groupedSource.pool.request(), cashContext))
          cashContext = null;
      }
    }
    await this.conflicts?.reconcileAcknowledged?.();
    let checkpoint = await this.checkpoints.get(branchId, "__feed__", "pull");
    while (true) {
      let prepared,history,cashCoverage;
      const page = await readPage(async limit => {
        prepared=null;history=null;cashCoverage=null;
        assertScope?.();
        const downloaded=await this.cloud.pullBatch({ branchId, cursor: checkpoint?.committed_cursor ?? null, limit });
        if (typeof downloaded.continuation === "boolean" && (downloaded.count || downloaded.continuation)) {
          let previous = Number(checkpoint?.committed_cursor ?? 0);
          // An attested page must make strict progress before any local writes.
          const cursors = [...downloaded.rows, ...downloaded.tombstones]
            .map(change => Number(change.cursor)).sort((a,b) => a-b);
          if (!cursors.length || !Number.isSafeInteger(previous) || cursors.some(cursor => {
            const invalid = !Number.isSafeInteger(cursor) || cursor <= previous;
            previous = cursor;
            return invalid;
          }) || previous !== Number(downloaded.cursor))
            throw Object.assign(new Error("The protected cloud feed cursor did not advance safely. Its page remains pending."), {code:"ESYNC_CURSOR"});
        }
        if(Buffer.byteLength(JSON.stringify(downloaded),"utf8")>MAX_PAGE_BYTES)
          throw Object.assign(new Error("Download exceeds the safe page size."),{code:"EOVERSIZED"});
        if (cashContext) cashCoverage = await prepareLegacyCashPage(this.cloud, groupedSource, cashContext, downloaded);
        prepared=await prepareShiftGraphs({cloud:this.cloud,connectionManager:this.connectionManager,branchId,
          changes:legacyShiftInputs(downloaded,cashContext,cashCoverage)});
        history=await prepareHistoryFeed({cloud:this.cloud,connectionManager:this.connectionManager,branchId,changes:[...downloaded.rows,...downloaded.tombstones]});
        return downloaded;
      },batchSize);
      const batch = page.batch;
      assertScope?.();
      batchSize=Math.min(100,page.nextLimit);
      if (!batch.count) break;
      if (!Number.isFinite(Number(batch.cursor)) || Number(batch.cursor) <= Number(checkpoint?.committed_cursor ?? 0))
        throw Object.assign(new Error("The cloud change cursor did not advance. Download stopped to avoid replaying the same page."), { code: "ESYNC_CURSOR" });
      const beforePage = merged;
      const receiving=[...batch.rows,...batch.tombstones];
      onWork?.("pull",[...new Set(receiving.map(row=>row.table_name))],receiving.length,
        receiving.map(row=>({table:row.table_name,rows:[row.row_data]})));
      const conflictsBeforePage = conflictCount;
      // Feed pages are ordered by change cursor, not by foreign-key dependency.
      // A store update can arrive before the page containing its new group.
      await this.ensureStoreGroups(batch, branchId);
      const graphParents=[...prepared.graphs.values()].map(graph=>({table_name:"shifts",row_data:graph.tables.find(entry=>entry.table==="shifts").rows[0]}));
      await this.ensureTicketDependencies({...batch,rows:[...batch.rows,...graphParents]}, branchId);
      const sql = this.connectionManager.sql();
      const transaction = new sql.Transaction(this.connectionManager.pool);
      await transaction.begin(sql.ISOLATION_LEVEL?.SERIALIZABLE);
      let applicable;
      try {
        if (cashCoverage) {
          this.cloud.assertRequestContext(groupedSource, false);
          if (await grouped.readDatabaseGuid(transaction.request()) !== cashContext.databaseGuid) throw handoff.legacyFenced();
          const cashFence = await handoff.readFence(transaction.request(), branchId, true);
          if (cashCoverage.position || cashFence) handoff.assertGroupedFence(cashFence, cashContext);
          const prior = await this.checkpoints.get(branchId, "__feed__", "pull", transaction);
          if (String(prior?.committed_cursor ?? "") !== String(checkpoint?.committed_cursor ?? ""))
            throw grouped.fail("Another legacy download advanced the receipt overlap page.", "ESYNC_CURSOR");
        }
        const receipts = await applyLegacyCashCoverage(transaction, cashContext, batch, cashCoverage);
        applicable = await this.legacySettingsPage(transaction, receipts, branchId, groupedSource, enrollment, checkpoint);
        const ordered = [...this.registry.tables].sort((a, b) => a.dependencyOrder - b.dependencyOrder || a.cloudTable.localeCompare(b.cloudTable));
        merged+=await applyShiftGraphs({transaction,connectionManager:this.connectionManager,registry:this.registry,reader:this.reader,branchId,prepared});
        const graphPending = new Map();
        // Check the graph before any page writes. Parent discovery uses a short
        // pool read and must never wait on this transaction's own later X locks.
        for (const table of ordered) if (SHIFT_GRAPH_TABLES.has(table.cloudTable)) {
          const changes = [...applicable.rows, ...applicable.tombstones].filter(row => row.table_name === table.cloudTable && !prepared.covers(row));
          if (changes.length) graphPending.set(table.cloudTable, await this.reader.unacknowledged(table,
            changes.map(change => String(change.entity_id)), transaction, { branchId, changes }));
        }
        for (const table of ordered) {
          const result = await this.applyTable(transaction, table, applicable.rows.filter((row) => row.table_name === table.cloudTable && !prepared.covers(row) && !history.covers(row)), branchId, graphPending.get(table.cloudTable));
          merged += result.applied; conflictCount += result.conflicts;
        }
        for (const table of [...ordered].reverse()) {
          const result = await this.applyTable(transaction, table, applicable.tombstones.filter((row) => row.table_name === table.cloudTable && !prepared.covers(row) && !history.covers(row)), branchId, graphPending.get(table.cloudTable));
          merged += result.applied; conflictCount += result.conflicts;
        }
        // Business/closing writers acquire their rows before history/journal.
        // Do not introduce a history→business lock order in mixed feed pages.
        merged+=await history.apply(transaction);
        await history.assert(transaction);
        assertScope?.();
        if (this.checkpoints.commitFeedPage)
          await this.checkpoints.commitFeedPage(branchId,checkpoint?.committed_cursor,batch.cursor,transaction);
        else await this.checkpoints.save(branchId, "__feed__", "pull", { committed_cursor: batch.cursor }, transaction);
        if (cashCoverage || applicable !== batch) this.cloud.assertRequestContext(groupedSource, false);
        assertScope?.();
        await transaction.commit();
      } catch (error) {
        await Promise.resolve(transaction.rollback()).catch(() => undefined);
        if (error?.code === "ESYNC_APPLY_CONFLICT" && this.conflicts?.record) {
          assertScope?.();
          // The page is rolled back, but keep its actionable conflict outside
          // that transaction. Repeated retries reuse the repository's stable ID.
          const conflictTransaction = new sql.Transaction(this.connectionManager.pool);
          await conflictTransaction.begin(sql.ISOLATION_LEVEL?.SERIALIZABLE);
          try {
            for (const item of error.outcomes ?? []) if (item.status === "conflict")
              await this.conflicts.record(conflictTransaction, { entityType: error.table, entityId: item.entityId,
                branchId, localVersion: item.localVersion, remoteVersion: item.remoteVersion, reason: item.reason });
            assertScope?.();
            await conflictTransaction.commit();
          } catch (recordError) { await Promise.resolve(conflictTransaction.rollback()).catch(() => undefined); throw recordError; }
        }
        if (["EHELD_CLEANUP_PENDING", "ELOCAL_UPLOAD_PENDING"].includes(error?.code)) {
          merged = beforePage; conflictCount = conflictsBeforePage;
          deferredHeldDeletion = error.code === "EHELD_CLEANUP_PENDING";
          deferredLocalChanges = true;
          break;
        }
        throw error;
      }
      const appliedChanges = [...applicable.rows, ...applicable.tombstones];
      const tables = [...new Set(appliedChanges.map(row => row.table_name))];
      if (tables.length) this.publish({ kind: "general", branchId, source: "cloud", tables,
        changes: appliedChanges.map(row => ({ table: row.table_name, entityId: row.row_data?.product_id && row.table_name === "product_barcodes" ? row.row_data.product_id : row.row_data?.id ?? (() => { try { return JSON.parse(row.entity_id).id ?? null; } catch { return null; } })() })) });
      checkpoint = { ...(checkpoint ?? {}), committed_cursor: batch.cursor };
      if (tables.length) onProgress({ direction: "pull", table: tables.join(", "), completed: merged - beforePage });
      onWork?.(null);
      batch.rows.length = 0; batch.tombstones.length = 0;
      if (batch.count < page.limit && batch.continuation !== true) break;
    }
    } catch (error) {
      // This boundary establishes only which status failed. The original error,
      // requests and all data/checkpoint outcomes remain unchanged.
      throw posFeedFailed(error, branchId);
    }
    const finish = result => deferredLocalChanges || deferredHeldDeletion
      ? result : posFeedCompleted(result, branchId);
    // Management replication is POS-only and has no signed-in membership authority.
    if (skipMembership)
      return finish({ merged, conflicts: conflictCount, membershipMirrored, membershipDeferred, deferredHeldDeletion, deferredLocalChanges });
    let membershipCheckpoint = await this.checkpoints.get(branchId, "__membership_directory__", "pull");
    try {
      while (true) {
        const directory = (await readPage(limit => this.cloud.membershipDirectory({
          afterRevision: membershipCheckpoint?.committed_cursor ?? 0, limit,
        }),batchSize)).batch;
        if (!directory?.ok) {
          membershipDeferred = true;
          break;
        }
        membershipMirrored += Number(directory.mirrored ?? 0);
        const priorRevision = Number(membershipCheckpoint?.committed_cursor ?? 0);
        const nextRevision = Number(directory.nextRevision ?? priorRevision);
        // Never persist an invalid or regressing service cursor. An unchanged
        // final page is complete, while an unchanged page claiming more data
        // must defer instead of looping indefinitely.
        if (!Number.isFinite(nextRevision) || nextRevision < priorRevision) {
          membershipDeferred = true;
          break;
        }
        if (nextRevision === priorRevision) {
          membershipDeferred = Boolean(directory.hasMore);
          break;
        }
        await this.checkpoints.save(branchId, "__membership_directory__", "pull", { committed_cursor: nextRevision });
        membershipCheckpoint = { ...(membershipCheckpoint ?? {}), committed_cursor: nextRevision };
        if (!directory.hasMore) break;
      }
    } catch {
      // Membership is a separate service. Its outage must never block sales,
      // approvals, staff changes, or the main POS synchronization feed.
      membershipDeferred = true;
    }
    return finish({ merged, conflicts: conflictCount, membershipMirrored, membershipDeferred, deferredHeldDeletion, deferredLocalChanges });
  }
}
module.exports = { PullWorker };
