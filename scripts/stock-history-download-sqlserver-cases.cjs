const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const contract = require("../electron/db/stock-history-contract.cjs");
const { StockHistoryStore } = require("../electron/db/stock-history.cjs");
const { createStockHistoryInstaller } = require("../electron/db/stock-history-download.cjs");
const { createStockHistoryDownloader } = require("../electron/sync/stock-history-download.cjs");
const { createManagementStockHistory } = require("../electron/sync/management-stock-history.cjs");
const { createStockHistoryReader } = require("../electron/stock-history-ipc.cjs");

module.exports = async function stockHistoryDownloadCases({ pool, sql, inTx, pass }) {
  const manager = { pool, sql: () => sql };
  const at = "2026-11-09T00:00:00.1234567Z", through = "2026-11-10T00:00:00.7654321Z";
  const scope = { branchId: "replica-fixture", terminalId: randomUUID(), projectOrigin: "https://replica.fixture" };
  const product = { id: randomUUID(), name: "Fixture 📦", stock_by_store: { [scope.branchId]: "9007199254740993" } };
  const opening = [randomUUID(), product.id, "9007199254740993", product.name, null, "00040", scope.branchId];
  const auditedBaseline = (openingId, cutoff = at, sourceCursor = "7") => [
    openingId, cutoff, cutoff, sourceCursor, "physical_count", 1, "reviewer", "a".repeat(64), JSON.stringify({
      kind: "paused_physical_stocktake", retiredOpeningResolution: "forward_only_unverified_prior_history",
      retiredApprovalHash: "b".repeat(64), projectOrigin: scope.projectOrigin, stocktakeId: openingId, custodyHash: "a".repeat(64),
    }),
  ];
  const selectedBaseline = auditedBaseline(randomUUID());
  const envelope = { ...scope, ok: true, version: 1 };
  const hash = value => createHash("sha256").update(value).digest("hex");
  const movement = (terminalId = randomUUID(), effectiveAt = through, clockState = "verified") => contract.changes(
    contract.normalizeContext({ operationId: randomUUID(), branchId: scope.branchId, terminalId, actorId: randomUUID(),
      kind: "stock", clockState, effectiveAt }, effectiveAt),
    [product], [{ ...product, stock_by_store: { [scope.branchId]: "9007199254740994" } }])[0];
  const remote = movement();
  const databaseGuid = (await pool.request().query("SELECT LOWER(CONVERT(nvarchar(36),database_guid)) guid FROM sys.database_recovery_status WHERE database_id=DB_ID();")).recordset[0].guid;
  const installer = createStockHistoryInstaller(manager, databaseGuid);
  const reader = (authority = scope) => new StockHistoryStore(manager, { authorizeRead: async () => ({
    ...authority, contextKey: "download-fixture", canViewInventory: true,
  }) });
  const store = reader();
  const query = (text, value) => pool.request().input("branch", scope.branchId).input("value", value ?? null).query(text);
  const state = async () => (await query(`SELECT (SELECT * FROM dbo.stock_history_heads WHERE store_id=@branch FOR JSON PATH) head,
   (SELECT * FROM dbo.stock_history_baselines WHERE store_id=@branch ORDER BY id FOR JSON PATH) baseline,
   (SELECT * FROM dbo.stock_history_openings WHERE store_id=@branch ORDER BY id FOR JSON PATH) openings,
   (SELECT * FROM dbo.stock_history_movements WHERE store_id=@branch ORDER BY id FOR JSON PATH) movements,
   (SELECT * FROM dbo.sync_change_journal WHERE branch_id=@branch ORDER BY change_id FOR JSON PATH) journal,
   (SELECT * FROM dbo.products ORDER BY id FOR JSON PATH) business;`)).recordset[0];
  const noChange = async action => {
    const before = await state();
    await assert.rejects(action);
    assert.deepEqual(await state(), before);
  };
  const payload = (cursor, row) => [cursor, through, row.payload_hash, row.payload_json];
  const replica = { tokenId: scope.terminalId, deviceUse: "management", deviceType: "pc" };
  const receive = (generation, headCursor, selectedOpening, selectedRows, baseline = selectedBaseline, coverageState = "complete", changes,
    management = false, destination = scope, snapshotId = randomUUID(), supportedThrough = through, proofThrough = null) => {
    const chunks = [["openings", JSON.stringify([selectedOpening])]];
    if (selectedRows.length) chunks.push(["movements", JSON.stringify(selectedRows)]);
    const manifest = { snapshotId, headCursor, coverageGeneration: generation, coverageState,
      coverageFrom: String(contract.instant(baseline[1])), coverageThrough: String(contract.instant(supportedThrough)), baseline,
      pages: chunks.map(([kind, raw]) => [kind, JSON.parse(raw).length, hash(raw)]),
    };
    manifest.revision = hash(JSON.stringify([manifest.snapshotId, destination.projectOrigin, destination.branchId, destination.terminalId,
      manifest.headCursor, manifest.coverageGeneration, manifest.coverageState, manifest.coverageFrom, manifest.coverageThrough, manifest.baseline, manifest.pages]));
    if (proofThrough !== null) {
      const ticks = String(contract.instant(proofThrough));
      manifest.automationProof = [ticks, hash(JSON.stringify([manifest.revision, ticks]))];
    }
    const binding = { ...envelope, ...destination };
    const response = { ...binding, manifest };
    const request = async ({ action, index, branchId, terminalId }) => {
      assert.equal(branchId, destination.branchId);
      assert.equal(terminalId, destination.terminalId);
      if (action === "manifest") return response;
      return { ...binding, snapshotId: manifest.snapshotId, revision: manifest.revision, index,
        kind: chunks[index][0], rowsJson: changes?.(chunks[index][1]) ?? chunks[index][1] };
    };
    if (management) {
      const source = { pool, fingerprint: "fixture-profile", stamp: "fixture-branches",
        branches: [destination.branchId], terminal: replica, project: { projectOrigin: destination.projectOrigin } };
      return createManagementStockHistory({ manager, ready: () => true, cloud: {
        verifiedManagementStockScope: () => source, downloadStockHistory: request,
      } })(work => work(() => true));
    }
    const run = createStockHistoryDownloader({ ...installer, request });
    return run(destination, () => undefined);
  };
  const before = await state();
  assert.equal(await receive("11", "8", opening, [payload("8", remote)], undefined, undefined, undefined, true), "installed");
  const loaded = await store.readPage({ cutoff: through, timeZone: "Asia/Brunei" });
  assert.equal(loaded.status, "complete", JSON.stringify(loaded));
  assert.equal(loaded.rows[0].quantity, "9007199254740994");
  const imported = await state();
  assert.equal(imported.business, before.business);
  assert.equal(imported.journal, before.journal);
  assert.equal(JSON.parse(imported.movements)[0].ingested_cursor, 8);
  pass("owned download installs pinned opening and accepted cursor atomically with exact SQL quantity and original bytes");

  const reopenManagementReader = (projectOrigin = scope.projectOrigin, terminalId = scope.terminalId, branchId = scope.branchId) => {
    const admission = { branchId, contextKey: "new-session", projectOrigin, terminalId, canViewInventory: true };
    return createStockHistoryReader({ manager, session: { hasPosAuthority: () => true, epoch: () => 1, identity: () => null, touch: () => {} },
      terminal: () => replica, branch: () => null, isPosSender: () => true,
      managementHistoryAdmission: async () => ({ ...admission, assertCurrent: () => {},
        authorizeRead: async () => admission }) });
  };
  const managementRequest = { cutoff: through, branchId: scope.branchId, timeZone: "Asia/Brunei" };
  const reopened = await reopenManagementReader()(null, managementRequest);
  assert.equal(reopened.page.status, "complete");
  assert.equal(reopened.page.rows[0].quantity, "9007199254740994");
  const wrongReceiver = await reopenManagementReader("https://other.fixture")(null, managementRequest);
  assert.equal(wrongReceiver.page.status, "unavailable");
  assert.deepEqual(wrongReceiver.page.rows, []);
  pass("a new Management reader loads only its receiving terminal's stored stock history without any cloud request");

  for (const identity of [{ terminalId: randomUUID() }, { projectOrigin: "https://foreign.fixture" }]) {
    const wrongReader = reader({ ...scope, ...identity });
    const foreign = await wrongReader.readPage(managementRequest);
    assert.equal(foreign.status, "unavailable");
    assert.deepEqual(foreign.reasons, ["STOCK_HISTORY_REPLICA_MISMATCH"]);
    assert.deepEqual(foreign.rows, []);
    const foreignMovements = await wrongReader.readMovements({
      ...managementRequest, sourceRevision: loaded.sourceRevision, productId: product.id,
    });
    assert.equal(foreignMovements.status, "unavailable");
    assert.deepEqual(foreignMovements.rows, []);
  }
  pass("an Operations reader cannot reuse another terminal or project's downloaded ledger");
  const { readStockHistoryFrontierSnapshot } = require("../electron/db/stock-history-frontier-snapshot.cjs");
  const observation = await readStockHistoryFrontierSnapshot({ manager, branchId: scope.branchId, terminalId: scope.terminalId,
    assertCurrent: () => undefined, assertLease: () => true });
  assert.equal(observation.available, true, JSON.stringify(observation));
  assert.equal(observation.pending.unsigned, "0");
  assert.equal(observation.pending.metadata, "0");
  pass("downloaded accepted rows do not manufacture unsigned local frontier debt or outbound claims");

  const afterCutoff = "2026-11-10T00:00:00.7654322Z";
  const laterPending = movement(scope.terminalId, afterCutoff);
  await inTx(async tx => store.insertMovements(tx, scope.branchId, [laterPending]));
  const offlinePrior = await store.readPage({ cutoff: through, timeZone: "Asia/Brunei" });
  assert.equal(offlinePrior.status, "complete");
  assert.equal(offlinePrior.rows[0].quantity, loaded.rows[0].quantity);
  assert.equal(offlinePrior.pendingCount, "0");
  assert(JSON.parse((await state()).movements).some(row => row.id.toLowerCase() === laterPending.id && row.ingested_cursor == null));
  await inTx(async tx => store.insertMovements(tx, scope.branchId, [movement(scope.terminalId, afterCutoff, "unverified")]));
  const uncertainPrior = await store.readPage({ cutoff: through, timeZone: "Asia/Brunei" });
  assert.equal(uncertainPrior.status, "incomplete");
  assert(uncertainPrior.reasons.includes("PENDING_UPLOADS"));
  pass("only a pending movement with proven timing after the cutoff leaves earlier verified history readable");

  const pending = movement(scope.terminalId);
  await inTx(async tx => store.insertMovements(tx, scope.branchId, [{ ...pending, author_proof_json: '{"fixture":"original"}' }]));
  const localSaved = await state();
  const other = { ...scope, branchId: "another-ledger-fixture" };
  const otherOpening = [randomUUID(), product.id, "0", "Separate branch product", null, "00040", other.branchId];
  const otherBaseline = [randomUUID(), ...selectedBaseline.slice(1)];
  assert.equal(await receive("11", "7", otherOpening, [], otherBaseline, "complete", undefined, true, other), "installed");
  assert.deepEqual(await state(), localSaved);
  const otherRequest = { ...managementRequest, branchId: other.branchId };
  await assert.rejects(store.readPage(otherRequest), { code: "SYNC_BRANCH_FORBIDDEN" });
  const otherReport = await reopenManagementReader(other.projectOrigin, other.terminalId, other.branchId)(null, otherRequest);
  assert.equal(otherReport.page.status, "complete");
  assert.equal(otherReport.page.rows[0].quantity, "0");
  assert.equal(otherReport.page.rows[0].locationId, other.branchId);
  pass("a Management PC reads two independent ledgers and downloading one leaves the other's pending work and cursor intact");

  const quietScope = { ...scope, branchId: "quiet-ledger-fixture" };
  const quietOpening = [randomUUID(), product.id, "0", "Quiet branch product", null, null, quietScope.branchId];
  const quietBaseline = [randomUUID(), ...selectedBaseline.slice(1)];
  const quietSnapshot = randomUUID();
  const receiveQuiet = proof => receive("11", "7", quietOpening, [], quietBaseline, "complete", undefined, true,
    quietScope, quietSnapshot, at, proof);
  const quietReader = reader(quietScope);
  const quietRequest = { cutoff: through, timeZone: "Asia/Brunei" };
  assert.equal(await receiveQuiet(null), "installed");
  assert.equal((await quietReader.readPage(quietRequest)).status, "incomplete");
  assert.equal(await receiveQuiet(through), "proof-updated");
  const quiet = await quietReader.readPage(quietRequest);
  assert.equal(quiet.status, "complete");
  assert.equal(quiet.rows[0].quantity, "0");
  assert.deepEqual(quiet.coverage, { acceptedLedger: "complete", writers: "confirmed", balanceGrade: "verified", timeGrade: "recorded" });
  const quietDay = await quietReader.readPage({ ...quietRequest, timeZone: "UTC", periodStart: "2026-11-10T00:00:00.0000000Z" });
  assert.equal(quietDay.status, "complete");
  const { openingQuantity, inQuantity, outQuantity, quantity } = quietDay.rows[0];
  assert.deepEqual([openingQuantity, inQuantity, outQuantity, quantity], ["0", "0", "0", "0"]);
  assert.equal((await quietReader.readPage({ ...quietRequest, verifiedOnly: true })).status, "incomplete");
  assert.equal((await quietReader.readPage({ ...quietRequest, cutoff: afterCutoff })).status, "incomplete");
  assert.equal(await receiveQuiet(through), null);
  assert.equal(await receiveQuiet(null), "proof-updated");
  assert.equal((await quietReader.readPage(quietRequest)).status, "incomplete");
  await assert.rejects(quietReader.readPage({ ...quietRequest, sourceRevision: quiet.sourceRevision }), { code: "ESTOCK_HISTORY_SOURCE_CHANGED" });
  assert.deepEqual(await state(), localSaved);
  pass("Windows installs, reuses and withdraws a scoped quiet proof without changing ledger rows or pending business work");

  const recordedScope = { ...scope, branchId: "recorded-ledger-fixture" };
  const recordedOpening = [randomUUID(), product.id, "5", "Recorded branch product", null, null, recordedScope.branchId];
  const recordedBaseline = [randomUUID(), ...selectedBaseline.slice(1)];
  const recordedSnapshot = randomUUID();
  const sale = contract.changes(contract.normalizeContext({ operationId: randomUUID(), branchId: recordedScope.branchId,
    terminalId: randomUUID(), kind: "sale", clockState: "unverified", effectiveAt: at }, at),
  [{ ...product, stock_by_store: { [recordedScope.branchId]: "5" } }],
  [{ ...product, stock_by_store: { [recordedScope.branchId]: "3" } }])[0];
  const receiveRecorded = proof => receive("11", "8", recordedOpening, [payload("8", sale)], recordedBaseline, "recorded",
    undefined, true, recordedScope, recordedSnapshot, through, proof);
  const recordedReader = reader(recordedScope);
  assert.equal(await receiveRecorded(null), "installed");
  const provisional = await recordedReader.readPage(quietRequest);
  assert.equal(provisional.status, "incomplete");
  assert.deepEqual(provisional.reasons, ["WRITER_COVERAGE_UNKNOWN"]);
  assert.equal(provisional.rows[0].quantity, "3");
  assert.equal(await receiveRecorded(through), "proof-updated");
  const verified = await recordedReader.readPage(quietRequest);
  assert.equal(verified.status, "complete");
  assert.equal(verified.rows[0].quantity, "3");
  assert.deepEqual(verified.coverage, { acceptedLedger: "complete", writers: "confirmed", balanceGrade: "verified", timeGrade: "recorded" });
  assert.equal((await recordedReader.readPage({ ...quietRequest, cutoff: at })).rows[0].quantity, "5");
  await assert.rejects(receiveRecorded(afterCutoff), { code: "ESTOCK_HISTORY_DOWNLOAD_UNVERIFIED" });
  pass("Windows verifies an accepted-sale prefix at the database acceptance instant and rejects coverage beyond the installed prefix");

  const anotherRemote = movement();
  assert.equal(await receive("12", "9", opening, [payload("8", remote), payload("9", anotherRemote)]), "installed");
  const retained = await state();
  const original = JSON.parse(localSaved.movements).find(row => row.id.toLowerCase() === pending.id);
  assert.equal(original.author_proof_json, '{"fixture":"original"}');
  assert.deepEqual(JSON.parse(retained.movements).find(row => row.id.toLowerCase() === pending.id), original);
  assert.equal(retained.journal, localSaved.journal);
  const report = await store.readPage({ cutoff: through, timeZone: "Asia/Brunei" });
  assert(report.reasons.includes("PENDING_UPLOADS"));
  const newOpening = [randomUUID(), ...opening.slice(1)], newBaseline = [randomUUID(), at, at, "9", ...selectedBaseline.slice(4)];
  await noChange(() => receive("13", "10", newOpening, [payload("10", pending)], newBaseline));
  await noChange(() => receive("13", "9", [...opening.slice(0, 2), "4", ...opening.slice(3)], [payload("8", remote), payload("9", anotherRemote)]));
  await noChange(() => receive("13", "9", opening, [payload("8", remote), payload("9", anotherRemote)], selectedBaseline, "complete", raw => raw + " "));
  pass("pending journal bytes survive a replica advance; pending overlap, immutable row conflict, and corrupt chunks roll back");

  assert.equal(await installer.withdraw("13", scope, () => undefined), "withdrawn");
  const revoked = await state();
  assert.equal(JSON.parse(revoked.head)[0].coverage_state, "incomplete");
  assert.equal(revoked.baseline, retained.baseline);
  assert.equal(revoked.movements, retained.movements);
  await noChange(() => receive("12", "9", opening, [payload("8", remote), payload("9", anotherRemote)]));
  await noChange(() => installer.withdraw("14", { ...scope, projectOrigin: "https://different.fixture" }, () => undefined));
  pass("authoritative withdrawal fences stale coverage without removing report or business evidence");

  const newerCutoff = "2026-11-09T02:00:00.1234567Z", newerOpening = [randomUUID(), ...opening.slice(1)];
  const anotherFirstOpening = auditedBaseline(randomUUID(), newerCutoff, "8");
  await noChange(() => receive("14", "9", newerOpening, [payload("9", anotherRemote)], anotherFirstOpening));
  const sameCutoff = [randomUUID(), ...selectedBaseline.slice(1, 8), "{}"];
  await noChange(() => receive("14", "9", newerOpening, [payload("8", remote), payload("9", anotherRemote)], sameCutoff));

  const snapshotId = randomUUID();
  assert.equal(await receive("14", "9", opening, [payload("8", remote), payload("9", anotherRemote)], selectedBaseline,
    "complete", undefined, false, scope, snapshotId), "installed");
  const originalAtReconnect = await state();
  // Model a restored replica whose verified rows survived but whose report
  // head lost its baseline binding. A matching revision alone cannot skip it.
  await query(`UPDATE dbo.stock_history_heads SET baseline_id=NULL,coverage_state=N'incomplete',
    coverage_from_ticks=NULL,coverage_through_ticks=NULL WHERE store_id=@branch;`);
  assert.equal(await installer.hasVerifiedOpening(scope.branchId, () => undefined), true);
  assert.equal(await receive("14", "9", opening, [payload("8", remote), payload("9", anotherRemote)], selectedBaseline,
    "complete", undefined, false, scope, snapshotId), "installed");
  const reinstalled = await state();
  assert.equal(JSON.parse(reinstalled.head)[0].baseline_id, JSON.parse(originalAtReconnect.head)[0].baseline_id);
  for (const kind of ["baseline", "openings", "movements", "journal", "business"]) {
    assert.equal(reinstalled[kind], originalAtReconnect[kind]);
  }
  assert.equal(await installer.hasVerifiedOpening(scope.branchId.toUpperCase(), () => undefined), false);
  pass("a restored or withdrawn replica recovers the same first opening and keeps pending bytes; a second first opening is rejected");

  const cutoffOnly = (generation, destination = scope, acceptedOpening = opening, baseline = selectedBaseline) =>
    receive(generation, "7", acceptedOpening, [], baseline, "complete", undefined, false, destination, randomUUID(), at);
  assert.equal(await cutoffOnly("15"), null);
  assert.deepEqual(await state(), reinstalled);
  assert.equal(await installer.withdraw("15", scope, () => undefined), "withdrawn");
  assert.equal(await cutoffOnly("16"), "installed");
  const cutoffRestored = await state();
  assert.equal(JSON.parse(cutoffRestored.head)[0].committed_cursor, 9);
  assert.equal(JSON.parse(cutoffRestored.head)[0].coverage_state, "complete");
  assert.equal(String(JSON.parse(cutoffRestored.head)[0].coverage_through_ticks),
    String(JSON.parse(cutoffRestored.head)[0].coverage_from_ticks));
  assert.equal(cutoffRestored.movements, reinstalled.movements);
  assert.equal(cutoffRestored.journal, reinstalled.journal);
  assert.equal(cutoffRestored.business, reinstalled.business);

  const restoredScope = { ...scope, branchId: "opening-only-restore-fixture" };
  const restoredOpening = [randomUUID(), product.id, "0", product.name, null, "00040", restoredScope.branchId];
  const restoredBaseline = auditedBaseline(randomUUID());
  assert.equal(await cutoffOnly("16", restoredScope, restoredOpening, restoredBaseline), "installed");
  const restoredReader = reader(restoredScope);
  const zeroAtOpening = await restoredReader.readPage({ cutoff: at, timeZone: "Asia/Brunei" });
  assert.equal(zeroAtOpening.status, "complete");
  assert.equal(zeroAtOpening.rows[0].quantity, "0");
  const laterThanOpening = await restoredReader.readPage({ cutoff: through, timeZone: "Asia/Brunei" });
  assert.notEqual(laterThanOpening.status, "complete");
  pass("opening-only coverage recovers zero at its original cutoff without rewinding accepted movement progress or later proven coverage");

  const newerBaseline = [...anotherFirstOpening.slice(0, 8), "{}"];
  assert.equal(await receive("17", "9", newerOpening, [payload("9", anotherRemote)], newerBaseline), "installed");
  const olderDate = await store.readPage({ cutoff: "2026-11-09T01:00:00.1234567Z", timeZone: "Asia/Brunei" });
  assert.equal(olderDate.status, "unsupported");
  assert(olderDate.reasons.includes("BEFORE_BASELINE"));
  const newerCheckpoint = await state();
  assert.equal(JSON.parse(newerCheckpoint.baseline).length, 2);
  assert.equal(await cutoffOnly("18"), null);
  assert.deepEqual(await state(), newerCheckpoint);
  pass("a later authorized checkpoint is kept while earlier immutable opening records stay available for recovery");
};
