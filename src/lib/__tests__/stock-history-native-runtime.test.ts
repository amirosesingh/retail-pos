import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createStockHistoryRuntime, installedStockHistoryEnrollment } = require("../../../electron/stock-history-runtime.cjs");
const { SyncCoordinator } = require("../../../electron/sync/coordinator.cjs");
const { StockHistoryStore } = require("../../../electron/db/stock-history.cjs");
const { instant } = require("../../../electron/db/stock-history-contract.cjs");

const enrollment = {
  branchId: "pilot-a",
  terminalId: "11111111-1111-4111-8111-111111111111",
  backendOrigin: "https://pos.fixture",
  projectOrigin: "https://project.fixture",
  databaseGuid: "22222222-2222-4222-8222-222222222222",
};
const product = "33333333-3333-4333-8333-333333333333";
const operation = "44444444-4444-4444-8444-444444444444";
const actor = "55555555-5555-4555-8555-555555555555";
const operations = [{ table: "products", kind: "update", match: { id: product }, values: { stock_quantity: 2 } }];
const movement = { operationId: operation, branchId: enrollment.branchId, terminalId: enrollment.terminalId, kind: "transfer" };
const history = { aggregateId: operation, changes: [{ entity_type: "stock_history_movements" }] };

function fixture(configured: typeof enrollment | null = enrollment, allowPreopening = false, withCutover = false) {
  const pool = {}, tx = {};
  const terminal = { tokenId: enrollment.terminalId, locationId: enrollment.branchId, deviceUse: "operations", deviceType: "pc",
    deviceBindingProof: "a".repeat(64) };
  const source = { terminal, base: enrollment.backendOrigin, project: { projectOrigin: enrollment.projectOrigin, branchId: enrollment.branchId },
    profile: { id: "fixture" }, pool, fingerprint: "verified-source" };
  const person = { source: "pos", level: "staff", branchId: enrollment.branchId, authorId: actor, canonicalSubject: "pilot-actor" };
  let epoch = 1;
  const cloud = { requestContext: vi.fn(() => source), assertRequestContext: vi.fn(), pushStockHistory: vi.fn(),
    stockPreopeningScope: vi.fn(), downloadStockHistory: vi.fn() };
  const query = vi.fn();
  class Request {
    input() { return this; }
    query = query;
  }
  const manager = { pool, sql: () => ({ Request, NVarChar: () => undefined }) };
  const prepareKey = vi.fn();
  const signStockEvent = vi.fn(() => ({ signature: "fixture-stock-proof" }));
  const stocktakeBackend = withCutover ? { loadLease: vi.fn(), drain: vi.fn(), resumeRollout: vi.fn() } : undefined;
  const runtime = createStockHistoryRuntime({
    enrollment: configured, allowPreopening, manager, cloud, stocktakeBackend, keys: { prepare: prepareKey, signStockEvent },
    session: { hasPosAuthority: () => true, identity: () => person, epoch: () => epoch, hasPermission: vi.fn(() => true),
      hasLevel: (level: string) => person.level === level },
    terminal: () => terminal, branch: () => enrollment.branchId, project: () => enrollment.projectOrigin, ready: () => true,
  });
  return { runtime, manager, source, person, terminal, tx, query, cloud, stocktakeBackend, prepareKey, signStockEvent, switchActor: () => { epoch++; } };
}

function exactCapture(f: ReturnType<typeof fixture>, before = 4, after = 2) {
  const databaseKey = enrollment.databaseGuid + ":31:exact";
  vi.spyOn(f.runtime.capture, "capability").mockResolvedValue({ available: true, databaseKey });
  vi.spyOn(f.runtime.capture, "identity").mockResolvedValue(databaseKey);
  vi.spyOn(f.runtime.capture, "snapshot")
    .mockResolvedValueOnce([{ id: product, name: "Fixture", stock_by_store: { [enrollment.branchId]: before } }])
    .mockResolvedValueOnce([{ id: product, name: "Fixture", stock_by_store: { [enrollment.branchId]: after } }]);
  vi.spyOn(f.runtime.capture, "sources").mockResolvedValue([]);
  vi.spyOn(f.runtime.capture, "ensureHead").mockResolvedValue(undefined);
  f.query.mockResolvedValue({ recordset: [{ recorded_at: "2026-11-20T00:00:00.0000000Z" }] });
}

describe("Main stock history pilot scope", () => {
  it("accepts only an exact locally configured installation binding", () => {
    const install = (value: unknown) => installedStockHistoryEnrollment({ POS_STOCK_HISTORY_PILOT_ENROLLMENT: JSON.stringify(value) });
    expect(install(enrollment)).toEqual(enrollment);
    expect(install({ ...enrollment, backendOrigin: "http://pos.fixture" })).toBeNull();
    expect(install({ ...enrollment, authorId: actor })).toBeNull();
    expect(installedStockHistoryEnrollment({})).toBeNull();
  });

  it("preserves a stock-only pending aggregate without opening a connection for a disabled pilot", async () => {
    const f = fixture(null);
    expect(f.runtime.capture).toBeNull();
    expect(await f.runtime.uploader.upload(history, enrollment.branchId, enrollment.terminalId))
      .toMatchObject({ held: { code: "ESTOCK_HISTORY_ROUTE_UNAVAILABLE", fresh: false } });
    expect(f.cloud.requestContext).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.cloud.pushStockHistory).not.toHaveBeenCalled();
    await expect(f.runtime.uploader.upload({ ...history, changes: [...history.changes, { entity_type: "sales" }] },
      enrollment.branchId, enrollment.terminalId)).rejects.toMatchObject({ code: "ESTOCK_HISTORY_ACK_UNCONFIRMED" });
  });

  it("discovers preopening scope on the Beta download pass without enabling a stock writer", async () => {
    const stable = fixture(null), beta = fixture(null, true);
    const branchId = enrollment.branchId;
    const runInstall = vi.fn();
    const skipped = { branchId, runInstall };
    await stable.runtime.download(skipped);
    expect(stable.cloud.stockPreopeningScope).not.toHaveBeenCalled();

    beta.cloud.stockPreopeningScope.mockResolvedValue(null);
    await beta.runtime.observe({ branchId, assertLease: () => true });
    expect(beta.cloud.stockPreopeningScope).not.toHaveBeenCalled();
    await beta.runtime.download({ ...skipped, branchId: "another-shop" });
    expect(beta.cloud.stockPreopeningScope).not.toHaveBeenCalled();
    await beta.runtime.download(skipped);
    await beta.runtime.download(skipped);
    expect(beta.cloud.stockPreopeningScope).toHaveBeenCalledExactlyOnceWith({ branchId, terminalId: enrollment.terminalId, discoverLocation: true });
    expect(beta.runtime.capture).toBeNull();
    expect(beta.query).not.toHaveBeenCalled();
    expect(runInstall).not.toHaveBeenCalled();
  });

  it("checks for the canonical replica without giving a discovered location authority to start a stocktake", async () => {
    const f = fixture(null, true, true);
    f.person.level = "admin";
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: enrollment.databaseGuid, observationOnly: true });
    f.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId: enrollment.branchId,
      terminalId: enrollment.terminalId, projectOrigin: enrollment.projectOrigin, manifest: null });
    const runInstall = vi.fn();
    await f.runtime.download({ branchId: enrollment.branchId, runInstall });
    expect(f.cloud.stockPreopeningScope).toHaveBeenCalledWith({
      branchId: enrollment.branchId, terminalId: enrollment.terminalId, discoverLocation: true,
    });
    expect(f.cloud.downloadStockHistory).toHaveBeenCalledExactlyOnceWith({
      version: 1, action: "manifest", branchId: enrollment.branchId, terminalId: enrollment.terminalId,
    });
    expect(runInstall).not.toHaveBeenCalled();
    await expect(f.runtime.stocktake("arm", { assertLease: () => true, stocktakeId: operation }))
      .rejects.toMatchObject({ code: "ESTOCK_STOCKTAKE_UNAVAILABLE" });
    expect(f.stocktakeBackend?.loadLease).not.toHaveBeenCalled();
    expect(f.runtime.capture).toBeNull();
  });

  it("requires a current approved ordinary source and a hosted lease before preparing a local fence", async () => {
    const f = fixture(null, true, true);
    f.person.level = "admin";
    const request = { assertLease: () => true, stocktakeId: operation };
    await expect(f.runtime.stocktake("arm", request)).rejects.toMatchObject({ code: "ESTOCK_STOCKTAKE_UNAVAILABLE" });
    expect(f.stocktakeBackend?.loadLease).not.toHaveBeenCalled();
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: enrollment.databaseGuid });
    f.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId: enrollment.branchId,
      terminalId: enrollment.terminalId, projectOrigin: enrollment.projectOrigin, manifest: null });
    const capability = vi.spyOn(StockHistoryStore.prototype, "capability").mockResolvedValueOnce({ available: true });
    f.query.mockResolvedValueOnce({ recordset: [{ present: false }] });
    try {
      await f.runtime.download({ branchId: enrollment.branchId, runInstall: vi.fn() });
    } finally {
      capability.mockRestore();
    }
    // The arm request below must prove the hosted lease before querying SQL.
    f.query.mockClear();
    await expect(f.runtime.stocktake("approve-financial", request)).rejects.toMatchObject({ code: "ESTOCK_STOCKTAKE_INVALID" });
    await expect(f.runtime.stocktake("arm", request)).rejects.toMatchObject({ code: "ESTOCK_STOCKTAKE_SCOPE" });
    expect(f.stocktakeBackend?.loadLease).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      terminalId: enrollment.terminalId, databaseId: enrollment.databaseGuid, stocktakeId: operation,
    }), "arm");
    expect(f.query).not.toHaveBeenCalled();
    f.source.fingerprint = "different-profile";
    await expect(f.runtime.stocktake("arm", request)).rejects.toMatchObject({ code: "ESTOCK_STOCKTAKE_UNAVAILABLE" });
  });

  it("runs the approved one-time opening only for the current administrator when the exclusive lane is acquired", async () => {
    const staff = fixture(null, true, true), f = fixture(null, true, true);
    for (const source of [staff, f]) {
      source.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: enrollment.databaseGuid, automaticRollout: true });
      source.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId: enrollment.branchId,
        terminalId: enrollment.terminalId, projectOrigin: enrollment.projectOrigin, manifest: null });
    }
    const runInstall = vi.fn(async (work: (ownsLease: () => boolean) => unknown) => {
      f.switchActor();
      return work(() => true);
    });
    await staff.runtime.download({ branchId: enrollment.branchId, runInstall });
    expect(runInstall).not.toHaveBeenCalled();
    f.person.level = "admin";
    const capability = vi.spyOn(StockHistoryStore.prototype, "capability").mockResolvedValueOnce({ available: true });
    f.query.mockResolvedValueOnce({ recordset: [{ present: false }] });
    try {
      await expect(f.runtime.download({ branchId: enrollment.branchId, runInstall }))
        .rejects.toMatchObject({ code: "ESTOCK_HISTORY_CONTEXT_CHANGED" });
      expect(runInstall).toHaveBeenCalledTimes(1);
      expect(f.query).toHaveBeenCalledTimes(1);
      expect(f.stocktakeBackend?.loadLease).not.toHaveBeenCalled();
    } finally {
      capability.mockRestore();
    }
  });

  it("does not attempt an opening or change saved evidence while the cloud is unreachable", async () => {
    const f = fixture(null, true, true);
    const { branchId, databaseGuid } = enrollment;
    f.person.level = "admin";
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: databaseGuid, automaticRollout: true });
    f.cloud.downloadStockHistory.mockRejectedValue(new Error("Cloud disconnected"));
    const runInstall = vi.fn();
    await expect(f.runtime.download({ branchId, runInstall })).rejects.toThrow("Cloud disconnected");
    expect(runInstall).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.stocktakeBackend?.loadLease).not.toHaveBeenCalled();
  });

  it("preserves the scoped SQL failure when checking whether a local opening exists", async () => {
    const f = fixture(null, true, true);
    const { branchId, terminalId, projectOrigin, databaseGuid } = enrollment;
    f.person.level = "admin";
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: databaseGuid, automaticRollout: true });
    f.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId, terminalId, projectOrigin, manifest: null });
    const capability = vi.spyOn(StockHistoryStore.prototype, "capability").mockResolvedValueOnce({ available: true });
    f.query.mockRejectedValueOnce(Object.assign(new Error("SQL access denied"), { code: "ELOGIN" }));
    const runInstall = vi.fn();
    try {
      await expect(f.runtime.download({ branchId, runInstall })).rejects.toMatchObject({ code: "ELOGIN" });
      expect(runInstall).not.toHaveBeenCalled();
      expect(f.stocktakeBackend?.resumeRollout).not.toHaveBeenCalled();
    } finally {
      capability.mockRestore();
    }
  });

  it.each([true, false])("retains the verified SQL opening without a hosted export and rollout approval %s", async automaticRollout => {
    const f = fixture(null, true, true);
    const { branchId, terminalId, projectOrigin, databaseGuid } = enrollment;
    f.person.level = "admin";
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: databaseGuid, automaticRollout });
    f.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId, terminalId, projectOrigin, manifest: null });
    const capability = vi.spyOn(StockHistoryStore.prototype, "capability").mockResolvedValueOnce({ available: true });
    f.query.mockResolvedValueOnce({ recordset: [{ present: true }] });
    const runInstall = vi.fn(async (work: (ownsLease: () => boolean) => unknown) => work(() => true));
    try {
      await expect(f.runtime.download({ branchId, runInstall }))
        .resolves.toEqual({ state: "retained", reason: "HOSTED_OPENING_NOT_EXPORTED" });
      expect(runInstall).not.toHaveBeenCalled();
      expect(f.query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("verification_state=N'verified'"));
      expect(f.stocktakeBackend?.loadLease).not.toHaveBeenCalled();
      expect(f.stocktakeBackend?.resumeRollout).not.toHaveBeenCalled();
    } finally {
      capability.mockRestore();
    }
  });

  it("looks up the exact published release when rebuilding a replica, without starting a new rollout", async () => {
    const f = fixture(null, true, true);
    const { branchId, terminalId, projectOrigin, databaseGuid } = enrollment;
    f.person.level = "admin";
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: databaseGuid, automaticRollout: true });
    const at = "2026-11-20T00:00:00.0000000Z", ticks = String(instant(at));
    const baseline = [operation, at, at, "0", "system_snapshot", 0, "reviewer", "a".repeat(64),
      JSON.stringify({ kind: "fenced_rollout_snapshot", projectOrigin,
        proofs: [{ terminalId, databaseId: databaseGuid, fenceGeneration: product }] })];
    const manifest = { snapshotId: actor, headCursor: "0", coverageGeneration: "12", coverageState: "complete",
      coverageFrom: ticks, coverageThrough: ticks, baseline, pages: [],
      revision: createHash("sha256").update(JSON.stringify([actor, projectOrigin, branchId, terminalId,
        "0", "12", "complete", ticks, ticks, baseline, []])).digest("hex") };
    f.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId, terminalId, projectOrigin, manifest });
    const capability = vi.spyOn(StockHistoryStore.prototype, "capability").mockResolvedValueOnce({ available: true });
    f.query.mockResolvedValueOnce({ recordset: [] });
    f.stocktakeBackend?.loadLease.mockRejectedValueOnce(Object.assign(new Error("Local fence expired"),
      { code: "STOCK_CUTOVER_LEASE_CLOSED" }));
    const runInstall = vi.fn()
      .mockImplementationOnce(async (work: (ownsLease: () => boolean) => unknown) => work(() => true))
      .mockResolvedValueOnce("installed");
    try {
      await expect(f.runtime.download({ branchId, runInstall })).resolves.toBe("installed");
      expect(f.stocktakeBackend?.loadLease).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        stocktakeId: operation, terminalId, databaseId: databaseGuid, branchId, projectOrigin,
      }), "release");
      expect(f.stocktakeBackend?.resumeRollout).not.toHaveBeenCalled();
    } finally {
      capability.mockRestore();
    }
  });

  it("downloads the opening through the existing replica path for the approved ordinary till", async () => {
    const f = fixture(null, true, true);
    const { branchId, terminalId, projectOrigin, databaseGuid } = enrollment;
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: databaseGuid, coordinatedRollout: true, rolloutCoordinator: false });
    f.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId, terminalId, projectOrigin, manifest: null });
    const runInstall = vi.fn();
    await expect(f.runtime.download({ branchId, runInstall })).resolves.toBeNull();
    expect(f.cloud.downloadStockHistory).toHaveBeenCalledExactlyOnceWith({ action: "manifest", version: 1, branchId, terminalId });
    expect(runInstall).not.toHaveBeenCalled();
    expect(f.runtime.capture).toBeNull();
  });

  it("collects the first opening proof and retains replica downloads when stock capture is already configured", async () => {
    const f = fixture(enrollment, true, true);
    const { branchId, terminalId, projectOrigin, databaseGuid } = enrollment;
    f.person.level = "admin";
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: databaseGuid, automaticRollout: true });
    f.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId, terminalId, projectOrigin, manifest: null });
    const runInstall = vi.fn().mockRejectedValue(Object.assign(new Error("Fence is temporarily unavailable"),
      { code: "ESTOCK_STOCKTAKE_FENCE_UNAVAILABLE" }));
    const capability = vi.spyOn(StockHistoryStore.prototype, "capability").mockResolvedValueOnce({ available: true });
    f.query.mockResolvedValueOnce({ recordset: [{ present: false }] });
    try {
      await expect(f.runtime.download({ branchId, runInstall })).resolves.toBeNull();
      expect(f.runtime.capture).not.toBeNull();
      expect(runInstall).toHaveBeenCalledTimes(1);
      expect(f.cloud.downloadStockHistory).toHaveBeenCalledExactlyOnceWith({ action: "manifest", version: 1, branchId, terminalId });
    } finally {
      capability.mockRestore();
    }
    f.query.mockClear();

    const begin = vi.fn().mockRejectedValue(Object.assign(new Error("First-opening evidence lock"), { code: "ESTOCK_FRONTIER_BUSY" }));
    vi.spyOn(f.manager, "sql").mockReturnValue({
      Request: f.manager.sql().Request,
      NVarChar: f.manager.sql().NVarChar,
      Transaction: class { begin = begin; },
      ISOLATION_LEVEL: { SERIALIZABLE: 4 },
    } as ReturnType<typeof f.manager.sql>);
    await expect(f.runtime.observe({ branchId, assertLease: () => true }))
      .resolves.toMatchObject({ state: "unconfirmed", reason: "ESTOCK_FRONTIER_BUSY" });
    expect(begin).toHaveBeenCalledTimes(1);
    expect(f.query).not.toHaveBeenCalled();
  });

  it("rejects an approved opening for a different database without interrupting its configured replica route", async () => {
    const f = fixture(enrollment, true, true);
    const { branchId, terminalId, projectOrigin } = enrollment;
    f.person.level = "admin";
    f.cloud.stockPreopeningScope.mockResolvedValue({ databaseId: actor, automaticRollout: true });
    f.cloud.downloadStockHistory.mockResolvedValue({ ok: true, version: 1, branchId, terminalId, projectOrigin, manifest: null });
    const runInstall = vi.fn();
    const capability = vi.spyOn(StockHistoryStore.prototype, "capability").mockResolvedValueOnce({ available: true });
    f.query.mockResolvedValueOnce({ recordset: [{ present: false }] });
    try {
      await expect(f.runtime.download({ branchId, runInstall })).resolves.toBeNull();
      expect(runInstall).not.toHaveBeenCalled();
      expect(f.stocktakeBackend?.loadLease).not.toHaveBeenCalled();
      expect(f.cloud.downloadStockHistory).toHaveBeenCalledTimes(1);
    } finally {
      capability.mockRestore();
    }
  });

  it("rejects a foreign source before querying SQL or loading authority", async () => {
    const f = fixture();
    f.source.base = "https://different.fixture";
    expect(await f.runtime.capture.begin(f.tx, operations, movement)).toBeNull();
    expect(await f.runtime.captureReady({ pool: f.manager.pool, branchId: enrollment.branchId,
      terminalId: enrollment.terminalId, authorId: actor })).toBe(false);
    expect(f.query).not.toHaveBeenCalled();
    expect(f.prepareKey).not.toHaveBeenCalled();
  });

  it("checks the real SQL GUID before reading schema or claiming an arrival capability", async () => {
    const f = fixture();
    f.query.mockResolvedValue({ recordset: [{ database_guid: product, schema_generation: "31" }] });
    expect(await f.runtime.capture.begin(f.tx, operations, movement)).toBeNull();
    expect(await f.runtime.captureReady({ pool: f.manager.pool, branchId: enrollment.branchId,
      terminalId: enrollment.terminalId, authorId: actor })).toBe(false);
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(f.prepareKey).not.toHaveBeenCalled();
  });

  it("captures an unsupported writer as unsigned history and an explicit gap", async () => {
    const f = fixture();
    exactCapture(f);
    const insert = vi.spyOn(f.runtime.capture, "insertMovements").mockResolvedValue(undefined);
    const gap = vi.spyOn(f.runtime.capture, "invalidateCoverage").mockResolvedValue(undefined);
    const token = await f.runtime.capture.begin(f.tx, operations, movement);
    expect(await f.runtime.capture.finish(f.tx, token)).toMatchObject({ captured: 1, incomplete: true });
    expect(insert).toHaveBeenCalledWith(f.tx, enrollment.branchId, [
      expect.objectContaining({ product_id: product, actor_id: actor, clock_state: "unverified", source_kind: "transfer", quantity_delta: "-2" }),
    ]);
    expect(insert.mock.calls[0]?.[2]).not.toMatchObject([expect.objectContaining({ author_proof_json: expect.any(String) })]);
    expect(gap).toHaveBeenCalledWith(f.tx, enrollment.branchId, "UNVERIFIED_STOCK_WRITER");
    expect(f.prepareKey).not.toHaveBeenCalled();
  });

  it.each([true, false])("signs only the attested grouped checkout stock evidence (grouped cash %s)", async groupedCashOrigin => {
    const f = fixture();
    exactCapture(f);
    const keyId = "66666666-6666-4666-8666-666666666666", publicKey = "fixture-key";
    f.prepareKey.mockReturnValue({ enrolled: true, keyId, publicKey });
    f.query.mockImplementation(async (sql: string) => ({ recordset: sql.includes("pos_sync_shift_author_keys")
      ? [{ project_origin: enrollment.projectOrigin, terminal_id: enrollment.terminalId, author_id: actor, key_id: keyId, public_key: publicKey }]
      : [{ recorded_at: "2026-11-20T00:00:00.0000000Z" }] }));
    const insert = vi.spyOn(f.runtime.capture, "insertMovements").mockResolvedValue(undefined);
    const gap = vi.spyOn(f.runtime.capture, "invalidateCoverage").mockResolvedValue(undefined);
    const token = await f.runtime.capture.begin(f.tx, operations, { ...movement, kind: "sale", groupedCashOrigin });
    expect(await f.runtime.capture.finish(f.tx, token)).toMatchObject({ captured: 1, incomplete: !groupedCashOrigin });
    const rows = insert.mock.calls[0]?.[2];
    if (!Array.isArray(rows)) throw new Error("Expected captured stock movements");
    const [row] = rows;
    expect(row).toMatchObject({ actor_id: actor, source_kind: "sale", quantity_delta: "-2", clock_state: "unverified" });
    if (groupedCashOrigin) {
      expect(f.signStockEvent).toHaveBeenCalledWith({ projectOrigin: enrollment.projectOrigin, terminalId: enrollment.terminalId, authorId: actor },
        expect.objectContaining({ expectedKeyId: keyId, action: "SALE", branchId: enrollment.branchId, operationId: operation }));
      expect(row).toHaveProperty("author_proof_json", JSON.stringify({ signature: "fixture-stock-proof" }));
      expect(gap).not.toHaveBeenCalled();
    } else {
      expect(f.signStockEvent).not.toHaveBeenCalled();
      expect(row).not.toHaveProperty("author_proof_json");
      expect(gap).toHaveBeenCalledWith(f.tx, enrollment.branchId, "UNVERIFIED_STOCK_WRITER");
    }
  });

  it("does not attach a newly signed-in author to an admitted original write", async () => {
    const f = fixture();
    exactCapture(f);
    const token = await f.runtime.capture.begin(f.tx, operations, movement);
    f.switchActor();
    await expect(f.runtime.capture.finish(f.tx, token)).rejects.toMatchObject({ code: "ESTOCK_HISTORY_CONTEXT_CHANGED" });
  });

  it.each(["original", "missing", "malformed", "other-key", "different-shift"])("requires the finalized original financial sale before signing stock (%s)", async mode => {
    const f = fixture();
    exactCapture(f);
    const keyId = "66666666-6666-4666-8666-666666666666", publicKey = "fixture-key";
    const shiftId = "77777777-7777-4777-8777-777777777777", saleId = "88888888-8888-4888-8888-888888888888";
    f.prepareKey.mockReturnValue({ enrolled: true, keyId, publicKey });
    f.query.mockImplementation(async (sql: string) => ({ recordset: sql.includes("pos_sync_shift_author_keys")
      ? [{ project_origin: enrollment.projectOrigin, terminal_id: enrollment.terminalId, author_id: actor, key_id: keyId, public_key: publicKey }]
      : [{ recorded_at: "2026-11-20T00:00:00.0000000Z" }] }));
    const insert = vi.spyOn(f.runtime.capture, "insertMovements").mockResolvedValue(undefined);
    const gap = vi.spyOn(f.runtime.capture, "invalidateCoverage").mockResolvedValue(undefined);
    const payloadJson = mode === "malformed" ? "invalid" : JSON.stringify({ action: "SALE", operationId: operation, terminalId: enrollment.terminalId,
      branchId: enrollment.branchId, shiftId, changes: [{ saleId, before: null, after: { id: saleId,
        branchId: enrollment.branchId, shiftId: mode === "different-shift" ? product : shiftId } }] });
    const payloadHash = createHash("sha256").update(payloadJson).digest("hex");
    const finalized = mode === "missing" ? null : { operationId: operation, payloadJson, payloadHash, proof: {
      action: "SALE", operationId: operation, projectOrigin: enrollment.projectOrigin, terminalId: enrollment.terminalId,
      branchId: enrollment.branchId, authorId: actor, subject: f.person.canonicalSubject,
      keyId: mode === "other-key" ? product : keyId, payloadHash,
    } };
    const token = await f.runtime.capture.begin(f.tx, operations, { ...movement, kind: "sale", financialSaleOrigin: true });
    expect(await f.runtime.capture.finish(f.tx, token, finalized)).toMatchObject({ captured: 1, incomplete: mode !== "original" });
    const rows = insert.mock.calls[0]?.[2];
    if (!Array.isArray(rows)) throw new Error("Expected captured stock movements");
    expect(rows[0]).toMatchObject({ operation_id: operation, actor_id: actor, quantity_delta: "-2" });
    if (mode === "original") {
      expect(f.signStockEvent).toHaveBeenCalledWith(expect.objectContaining({ authorId: actor }),
        expect.objectContaining({ action: "SALE", expectedKeyId: keyId, operationId: operation }));
      expect(rows[0]).toHaveProperty("author_proof_json");
      expect(gap).not.toHaveBeenCalled();
    } else {
      expect(f.signStockEvent).not.toHaveBeenCalled();
      expect(rows[0]).not.toHaveProperty("author_proof_json");
      expect(gap).toHaveBeenCalledWith(f.tx, enrollment.branchId, "UNVERIFIED_STOCK_WRITER");
    }
  });

  it.each(["original", "other-key", "legacy"])("requires the original enrolled refund signer (%s)", async mode => {
    const f = fixture();
    exactCapture(f, 2, 4);
    const movementId = "77777777-7777-4777-8777-777777777777";
    vi.mocked(f.runtime.capture.sources).mockResolvedValueOnce([]).mockResolvedValueOnce([{
      table: "stock_delta_applied", id: movementId, productId: product, branchId: enrollment.branchId, delta: "2",
    }]);
    const keyId = "66666666-6666-4666-8666-666666666666", publicKey = "fixture-key";
    f.prepareKey.mockReturnValue({ enrolled: true, keyId, publicKey });
    f.query.mockImplementation(async (sql: string) => ({ recordset: sql.includes("pos_sync_shift_author_keys")
      ? [{ project_origin: enrollment.projectOrigin, terminal_id: enrollment.terminalId, author_id: actor, key_id: keyId, public_key: publicKey }]
      : [{ recorded_at: "2026-11-20T00:00:00.0000000Z" }] }));
    const insert = vi.spyOn(f.runtime.capture, "insertMovements").mockResolvedValue(undefined);
    vi.spyOn(f.runtime.capture, "invalidateCoverage").mockResolvedValue(undefined);
    const refundStockAuthor = mode === "legacy" ? null : { action: "REFUND", operationId: operation, branchId: enrollment.branchId,
      projectOrigin: enrollment.projectOrigin, terminalId: enrollment.terminalId, authorId: actor, subject: f.person.canonicalSubject,
      keyId: mode === "original" ? keyId : product };
    const token = await f.runtime.capture.begin(f.tx, operations, { ...movement, kind: "refund", refundStockAuthor });
    expect(await f.runtime.capture.finish(f.tx, token)).toMatchObject({ captured: 1, incomplete: mode !== "original" });
    const rows = insert.mock.calls[0]?.[2];
    const row = Array.isArray(rows) ? rows[0] : undefined;
    expect(row).toMatchObject({ source_kind: "refund", quantity_delta: "2", clock_state: "unverified",
      effective_at_raw: "2026-11-20T00:00:00.0000000Z", recorded_at_raw: "2026-11-20T00:00:00.0000000Z",
      source_refs: [["stock_delta_applied", movementId, "2"]], });
    if (mode === "original") {
      expect(f.signStockEvent).toHaveBeenCalledWith(expect.objectContaining({ authorId: actor }),
        expect.objectContaining({ action: "REFUND", expectedKeyId: keyId, operationId: operation }));
      expect(row).toHaveProperty("author_proof_json");
    } else {
      expect(f.signStockEvent).not.toHaveBeenCalled();
      expect(row).not.toHaveProperty("author_proof_json");
    }
  });
});

describe("stock frontier scheduling in the existing coordinator", () => {
  it("runs under the ordinary lease and does not affect the result or delay a final pass with another observation", async () => {
    const observe = vi.fn(async ({ assertLease }: { assertLease: () => boolean }) => {
      expect(assertLease()).toBe(true);
      throw new Error("Optional frontier unavailable");
    });
    const reader = { connectionManager: { pool: {} }, pendingSummary: vi.fn(async () => ({ pending: 0, failed: 0 })) };
    const push = vi.fn(async () => ({ pushed: 1 }));
    const pull = vi.fn(async () => ({ merged: 1 }));
    const coordinator = new SyncCoordinator({ pushWorker: { reader, run: push }, pullWorker: { run: pull }, observeStockFrontier: observe });
    expect(await coordinator.runNow({ branchId: enrollment.branchId })).toMatchObject({ ok: true, pushed: 1, merged: 1 });
    expect(observe).toHaveBeenCalledTimes(1);
    expect(await coordinator.runFinal({ branchId: enrollment.branchId })).toMatchObject({ ok: true, allUploaded: true });
    expect(observe).toHaveBeenCalledTimes(1);
    expect(pull).toHaveBeenCalledTimes(1);
  });
});
