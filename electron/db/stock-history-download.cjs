const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const contract = require("./stock-history-contract.cjs");
const { StockHistoryStore } = require("./stock-history.cjs");
const installSql = readFileSync(join(__dirname, "stock-history-download-install.sql"), "utf8");

function isAuditedOpeningOnly(manifest, scope) {
  if (!manifest || manifest.coverageState !== "complete" || manifest.coverageFrom !== manifest.coverageThrough ||
      manifest.headCursor !== manifest.baseline[3] || manifest.baseline[4] !== "physical_count") return false;
  const evidence = JSON.parse(manifest.baseline[8]);
  return evidence.kind === "paused_physical_stocktake" &&
    evidence.retiredOpeningResolution === "forward_only_unverified_prior_history" &&
    typeof evidence.retiredApprovalHash === "string" && /^[a-f0-9]{64}$/.test(evidence.retiredApprovalHash) &&
    evidence.stocktakeId === manifest.baseline[0] && evidence.custodyHash === manifest.baseline[7] &&
    evidence.projectOrigin === scope.projectOrigin;
}

function createStockHistoryInstaller(manager, databaseGuid) {
  async function hasVerifiedOpening(branchId, assertCurrent) {
    const store = new StockHistoryStore(manager, { assertCurrent, expectedDatabaseGuid: databaseGuid });
    const pool = manager.pool;
    if (!(await store.capability(pool)).available) contract.fail("ESTOCK_HISTORY_SCHEMA_UNAVAILABLE");
    const { recordset } = await store.request(pool).input("branch", manager.sql().NVarChar(128), branchId).query(
      "SELECT CONVERT(bit, CASE WHEN EXISTS(SELECT 1 FROM dbo.stock_history_baselines " +
      "WHERE store_id=@branch AND CONVERT(varbinary(max),store_id)=CONVERT(varbinary(max),@branch) " +
      "AND verification_state=N'verified') THEN 1 ELSE 0 END) present;");
    assertCurrent();
    if (manager.pool !== pool || typeof recordset?.[0]?.present !== "boolean")
      contract.fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
    return recordset[0].present;
  }

  async function current(manifest, scope, assertCurrent) {
    const store = new StockHistoryStore(manager, { assertCurrent, expectedDatabaseGuid: databaseGuid });
    const pool = manager.pool;
    if (!(await store.capability(pool)).available) contract.fail("ESTOCK_HISTORY_SCHEMA_UNAVAILABLE");
    const openingOnly = isAuditedOpeningOnly(manifest, scope);
    const { recordset } = await store.request(pool)
      .input("branch", manager.sql().NVarChar(128), scope.branchId)
      .input("retained_baseline", manager.sql().NVarChar(36), openingOnly ? manifest.baseline[0] : null).query(`
      SELECT h.store_id, JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.projectOrigin') project_origin,
       JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.terminalId') terminal_id,
       JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.revision') revision,
       JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.coverageGeneration') generation,
       JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.automationThrough') automation_through,
       LOWER(CONVERT(nvarchar(36),b.id)) baseline_id,b.evidence_hash,h.coverage_state,
       CONVERT(nvarchar(21),h.coverage_through_ticks) coverage_through,retained.evidence_hash retained_evidence
      FROM dbo.stock_history_heads h LEFT JOIN dbo.stock_history_baselines b ON b.id=h.baseline_id
       AND CONVERT(varbinary(max),b.store_id)=CONVERT(varbinary(max),h.store_id) AND b.verification_state=N'verified'
      LEFT JOIN dbo.stock_history_baselines retained ON retained.id=CONVERT(uniqueidentifier,@retained_baseline)
       AND CONVERT(varbinary(max),retained.store_id)=CONVERT(varbinary(max),h.store_id) AND retained.verification_state=N'verified'
      WHERE h.store_id=@branch;`);
    assertCurrent();
    const row = recordset?.[0];
    if (!row) return false;
    if (row.store_id !== scope.branchId || (row.generation !== null &&
        (row.project_origin !== scope.projectOrigin || row.terminal_id !== scope.terminalId))) contract.fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
    if (row.generation !== null && (BigInt(row.generation) > BigInt(manifest.coverageGeneration) ||
        (row.generation === manifest.coverageGeneration && row.revision !== manifest.revision)))
      contract.fail("ESTOCK_HISTORY_DOWNLOAD_STALE");
    if (row.baseline_id === manifest.baseline[0] && row.evidence_hash === manifest.baseline[7] &&
        row.revision === manifest.revision && row.generation === manifest.coverageGeneration)
      return (row.automation_through ?? null) === (manifest.automationProof?.[0] ?? null) || "proof-changed";
    return openingOnly && row.retained_evidence === manifest.baseline[7] && row.coverage_state === "complete" &&
      row.coverage_through !== null && BigInt(row.coverage_through) >= BigInt(manifest.coverageThrough);
  }

  async function apply(staged, scope, generation, assertCurrent) {
    const sql = manager.sql(), pool = manager.pool;
    const guard = () => {
      assertCurrent();
      if (manager.pool !== pool) contract.fail("ESTOCK_HISTORY_CONTEXT_CHANGED");
    };
    const store = new StockHistoryStore(manager, { assertCurrent: guard, expectedDatabaseGuid: databaseGuid });
    guard();
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL?.SERIALIZABLE);
    try {
      if (!(await store.capability(tx)).available) contract.fail("ESTOCK_HISTORY_SCHEMA_UNAVAILABLE");
      guard();
      const manifest = staged?.manifest, revision = manifest?.revision ?? null;
      const request = new sql.Request(tx, { requestTimeout: 10_000 });
      const text = (name, value, size = 128) => request.input(name, sql.NVarChar(size), value);
      text("branch", scope.branchId);
      text("terminal", scope.terminalId);
      text("project", scope.projectOrigin, 400);
      text("generation", generation, 19);
      text("revision", revision, 64);
      request.input("proof_only", sql.Bit, staged?.proofOnly === true);
      request.input("opening_only", sql.Bit, isAuditedOpeningOnly(manifest, scope));
      text("provenance", JSON.stringify({ projectOrigin: scope.projectOrigin, terminalId: scope.terminalId,
        coverageGeneration: generation, revision, snapshotId: manifest?.snapshotId ?? null,
        ...(manifest ? { automationThrough: manifest.automationProof?.[0] ?? null } : {}),
        ...(manifest ? { headCursor: manifest.headCursor } : {}),
        ...(manifest?.coverageState === "recorded" ? { recorded: true } : {}) }), sql.MAX);
      if (manifest) {
        const [baselineId, cutoffAt, capturedAt, sourceCursor, kind, expectedPairs, verifiedBy, evidenceHash, watermarks] = manifest.baseline;
        text("baseline", baselineId, 36);
        text("cutoff_at", cutoffAt, 28);
        text("cutoff_ticks", String(contract.instant(cutoffAt)), 20);
        text("captured_at", capturedAt, 28);
        text("captured_ticks", String(contract.instant(capturedAt)), 20);
        text("source_cursor", sourceCursor, 19);
        text("head_cursor", manifest.headCursor, 19);
        text("opening_kind", kind, 20);
        request.input("expected_pairs", sql.Int, expectedPairs);
        text("verified_by", verifiedBy);
        text("evidence_hash", evidenceHash, 64);
        text("baseline_watermarks", watermarks, sql.MAX);
        text("coverage_state", manifest.coverageState === "recorded" ? "incomplete" : manifest.coverageState, 16);
        text("coverage_from", manifest.coverageFrom, 21);
        text("coverage_through", manifest.coverageThrough, 21);
        text("openings", JSON.stringify(staged.openings), sql.MAX);
        text("movements", JSON.stringify(staged.movements), sql.MAX);
      }
      // T-SQL compiles all statements in a batch even for a withdrawal. The
      // absent snapshot still binds inert parameters for that unreachable block.
      if (!manifest) {
        for (const key of ["baseline", "cutoff_at", "cutoff_ticks", "captured_at", "captured_ticks", "source_cursor", "head_cursor",
          "opening_kind", "expected_pairs", "verified_by", "evidence_hash", "baseline_watermarks", "coverage_state", "coverage_from",
          "coverage_through", "openings", "movements"]) text(key, null);
      }
      const { recordset } = await request.query(installSql);
      const status = recordset?.[0]?.status;
      if (recordset?.length !== 1 || !["installed", "unchanged", "withdrawn", "proof-updated"].includes(status))
        contract.fail("ESTOCK_HISTORY_DOWNLOAD_UNVERIFIED");
      guard();
      await tx.commit();
      return status;
    } catch (error) {
      await Promise.resolve(tx.rollback()).catch(() => undefined);
      throw error;
    }
  }

  return {
    current, hasVerifiedOpening,
    install: (staged, scope, assertCurrent) => apply(staged, scope, staged.manifest.coverageGeneration, assertCurrent),
    refresh: (manifest, scope, assertCurrent) => apply({ manifest, proofOnly: true }, scope, manifest.coverageGeneration, assertCurrent),
    withdraw: (generation, scope, assertCurrent) => apply(null, scope, generation, assertCurrent),
  };
}

module.exports = { createStockHistoryInstaller };
