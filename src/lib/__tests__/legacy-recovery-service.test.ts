import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
const require = createRequire(import.meta.url);
const { LegacyShiftRecoveryService } = require("../../../electron/sync/legacy-shift-recovery-service.cjs");
const { rememberGraph, parseExactJson, stringifyExactJson } = require("../../../electron/sync/shift-recovery-exact.cjs");
const { LegacyShiftRecoveryOutbox } = require("../../../electron/db/legacy-shift-recovery-outbox.cjs");
const { loadRegistry } = require("../../../electron/db/schema-registry.cjs");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BRANCH = uuid(1), TERMINAL = uuid(2), SHIFT = uuid(3), DATABASE = uuid(4), RECOVERY = uuid(5);
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function fixture() {
  const context = { branchId: BRANCH, terminalId: TERMINAL, backendOriginHash: "a".repeat(64), profileKey: "project/backend/proof/profile-v1" };
  const pool = {}, cm = { pool, sql: () => sql };
  let open = 0, guid = DATABASE, epoch = 1, admin = true, schema: boolean | "partial" = true, pending = "1", convergence = "0", adoption = true;
  let metadataVisible = 1, recoveryAbsent = 0;
  const statements: string[] = [], transactions: object[] = [];
  class Transaction {
    async begin() { open++; transactions.push(this); }
    async commit() { open--; }
    async rollback() { open--; }
  }
  class Request {
    constructor(_tx: object) {}
    input() { return this; }
    async query(text: string) {
      statements.push(text);
      if (text.includes("sys.database_recovery_status")) return { recordset: [{ database_guid: guid }] };
      if (text.includes("metadata_visible")) return { recordset: [{ metadata_visible: metadataVisible, recovery_absent: recoveryAbsent }] };
      if (text.includes("adoption_id")) return { recordset: [{ adoption_id: adoption ? 4 : null }] };
      if (text.includes("OBJECT_ID")) return { recordset: [{ evidence_id: recoveryAbsent && !schema ? null : 1, event_id: schema ? 2 : null, receipt_id: schema === true ? 3 : null }] };
      if (text.includes("COUNT_BIG")) return { recordset: [{ pending_count: text.includes("AND EXISTS") ? convergence : pending }] };
      if (text.includes("CONVERT(varchar(36),e.recovery_id)")) return { recordset: convergence === "1" ? [{ recovery_id: RECOVERY }] : [] };
      if (text.includes("SELECT store_id,terminal_id")) return { recordset: [{ store_id: BRANCH, terminal_id: TERMINAL }] };
      if (text.includes("SELECT TOP(@limit)")) return { recordset: [{ id: SHIFT, status: "CLOSED", state: "CLOSED", opened_at: "2026-01-01T00:00:00Z", closed_at: "2026-01-01T08:00:00Z" }] };
      throw Error("Unexpected fixture SQL: " + text);
    }
  }
  const sql = { Transaction, Request, ISOLATION_LEVEL: { SERIALIZABLE: "SERIALIZABLE" } };
  const parent = { id: SHIFT, store_id: BRANCH, terminal_id: TERMINAL, status: "CLOSED", opened_at: "2026-01-01T00:00:00.1234567Z", closed_at: "2026-01-01T08:00:00.1234567Z",
    counted_cash: "100.1234567890123456789", counted_card: null, counted_digital: null, expected_cash: "100.1234567890123456789", expected_card: "0.00", expected_digital: "0.00" };
  const tables = [{ table: "shifts", rows: [parent] }, ...["shift_cash_counts", "shift_reconciliations", "shift_close_events", "shift_notifications", "shift_variance_alerts"].map(table => ({ table, rows: [] }))];
  const raw = JSON.stringify({ ok: true, shiftGraphVersion: 1, branchId: BRANCH, shiftId: SHIFT, graphToken: "b".repeat(64), closedAtRaw: parent.closed_at, tables })
    .replaceAll('"100.1234567890123456789"', "100.1234567890123456789");
  const branded = (shiftId = SHIFT) => {
    const graph = raw.replaceAll(SHIFT, shiftId);
    return rememberGraph(JSON.parse(graph), graph, "1");
  };
  const cloud = { shiftGraph: vi.fn(async () => { expect(open).toBe(0); return branded(); }), pushLegacyRecovery: vi.fn(async (_event: object) => { expect(open).toBe(0); return Object.freeze({}); }) };
  const authority = {
    assertPrepared: vi.fn(),
    capture: vi.fn(() => { if (!admin) throw Object.assign(Error("Denied"), { code: "PERMISSION_DENIED" }); const saved = epoch; return { assertCurrent: () => { if (!admin || saved !== epoch) throw Object.assign(Error("Session changed"), { code: "PERMISSION_DENIED" }); } }; }),
    prepare: vi.fn(async (capture: { assertCurrent: () => void }) => { capture.assertCurrent(); return Object.freeze({}); }),
  };
  const event = Object.freeze({ recoveryId: RECOVERY, shiftId: SHIFT });
  const evidenceStore = { preflight: vi.fn(async (_tx: object, _scope: object) => undefined), load: vi.fn(async () => ({ shiftId: SHIFT, localGraphText: JSON.stringify(tables), cloudGraphText: stringifyExactJson(parseExactJson(raw).tables) })), capture: vi.fn(async (tx: object, input: { scope: object; cloudGraphText: string }) => { expect(service.assertScope(tx, input.scope)).toBe(true); expect(input.cloudGraphText).toContain("100.1234567890123456789"); return { captureKey: "c".repeat(64), classification: "legacy-local-closing-needs-review" }; }) };
  const outbox = { preflight: vi.fn(async (_tx: object, _scope: object) => undefined), localGraph: vi.fn<() => Promise<unknown[]>>(async () => tables), assertOwnedGraphs: vi.fn(),
    create: vi.fn(async () => event), load: vi.fn(async () => event), pending: vi.fn(async (_tx: object, _scope: object) => pending === "1" ? [event] : []),
    acknowledge: vi.fn(async (tx: object, input: { scope: object }) => { expect(service.assertScope(tx, input.scope)).toBe(true); pending = "0"; if (service.adopter) convergence = "1"; return { acknowledged: true }; }) };
  const service = new LegacyShiftRecoveryService({ connectionManager: cm, registry: {}, cloud, evidenceStore, outbox, authority, readContext: () => context });
  const adopter = { schema: vi.fn(async () => undefined), prepareAdmin: vi.fn(() => ({})), prepareReceipt: vi.fn(() => ({})), apply: vi.fn(async (_tx: object, value: { decisionId: string }) => { convergence = "0"; return { decisionId: value.decisionId }; }) };
  return { service, context, cm, cloud, authority, outbox, evidenceStore, statements, transactions, branded, tables,
    adopter, enableAdopter: () => { service.adopter = adopter; }, setAdoption: (value: boolean) => { adoption = value; }, setConvergence: (value: string) => { convergence = value; },
    setReadOnlySchema: (visible = true) => { schema = false; recoveryAbsent = 1; metadataVisible = visible ? 1 : 0; },
    setGuid: (value: string) => { guid = value; }, setEpoch: () => { epoch++; }, setAdmin: (value: boolean) => { admin = value; }, setSchema: (value: boolean | "partial") => { schema = value; }, setPending: (value: string) => { pending = value; }, open: () => open };
}
describe("native legacy recovery coordinator", () => {
  it.each([false, true])("uses the same-transaction empty range proof without repeating full recovery preflights (adopter=%s)", async adopter => {
    const f = fixture(); f.setPending("0"); if (adopter) f.enableAdopter();
    f.outbox.pending.mockImplementation(async (tx: object, scope: object) => {
      await f.outbox.preflight(tx, scope); return [];
    });
    expect(await f.service.pushPending({ branchId: BRANCH })).toMatchObject({ skipped: false, pushed: 0, pending: 0, downloadRecoveryComplete: false });
    expect(f.transactions).toHaveLength(1); expect(f.open()).toBe(0);
    expect(f.outbox.preflight).toHaveBeenCalledOnce(); expect(f.evidenceStore.preflight).toHaveBeenCalledOnce();
    expect(f.adopter.schema).toHaveBeenCalledTimes(adopter ? 1 : 0);
    expect(f.statements.some(sql => sql.includes("COUNT_BIG"))).toBe(false);
    expect(f.cloud.pushLegacyRecovery).not.toHaveBeenCalled(); expect(f.outbox.acknowledge).not.toHaveBeenCalled();
  });
  it("does not reuse an empty result across cycles, status reads or a changed source/database", async () => {
    const f = fixture(); f.setPending("0"); f.enableAdopter();
    await f.service.pushPending({ branchId: BRANCH });
    f.setPending("1");
    expect(await f.service.pendingSummary()).toMatchObject({ pending: 1 });
    f.context.profileKey = "replacement-profile"; f.cm.pool = {}; f.setGuid(uuid(99));
    await f.service.pushPending({ branchId: BRANCH });
    expect(f.cloud.pushLegacyRecovery).toHaveBeenCalledOnce();
    expect(f.outbox.preflight).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ databaseGuid: uuid(99) }));
    expect(f.evidenceStore.preflight.mock.calls.length).toBeGreaterThan(1);
  });
  it("keeps schema/source failures from becoming a false empty queue", async () => {
    const f = fixture(); f.setPending("0");
    f.evidenceStore.preflight.mockRejectedValueOnce(Object.assign(Error("Changed metadata"), { code: "ESHIFT_RECOVERY_SCHEMA" }));
    await expect(f.service.pushPending({ branchId: BRANCH })).rejects.toMatchObject({ code: "ESHIFT_RECOVERY_SCHEMA" });
    f.evidenceStore.preflight.mockImplementationOnce(async () => { f.context.profileKey = "changed-during-read"; });
    await expect(f.service.pushPending({ branchId: BRANCH })).rejects.toMatchObject({ code: "SYNC_BRANCH_FORBIDDEN" });
    expect(f.outbox.acknowledge).not.toHaveBeenCalled(); expect(f.open()).toBe(0);
  });
  it("counts and retries valid text branch/terminal scopes without requiring UUID labels", async () => {
    const f = fixture(); f.context.branchId = "shop-one"; f.context.terminalId = "till-seven";
    f.setPending("0");
    expect(await f.service.pendingSummary()).toEqual({ available: true, pending: 0 });
    expect(await f.service.pushPending({ branchId: "shop-one" })).toMatchObject({ pending: 0, acknowledged: 0 });
    f.setPending("1");
    expect(await f.service.pendingSummary()).toEqual({ available: true, pending: 1 });
    expect(f.outbox.preflight).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ branchId: "shop-one", terminalId: "till-seven", databaseGuid: DATABASE }));
    expect(f.cloud.pushLegacyRecovery).not.toHaveBeenCalled(); expect(f.outbox.acknowledge).not.toHaveBeenCalled();
  });
  it.each(["branchId", "terminalId"] as const)("rejects malformed %s without losing exact scope boundaries", field => {
    const f = fixture();
    for (const value of ["", " padded", "padded ", "a".repeat(129), "shop\u0000", "shop\u007f"]) {
      f.context[field] = value;
      expect(() => f.service.context()).toThrow(expect.objectContaining({ code: "ELEGACY_RECOVERY_SCOPE" }));
    }
  });
  it("refuses a different valid text branch instead of widening a registered source", async () => {
    const f = fixture(); f.context.branchId = "shop-one"; f.context.terminalId = "till-seven";
    await expect(f.service.pushPending({ branchId: "shop-two" })).rejects.toMatchObject({ code: "SYNC_BRANCH_FORBIDDEN" });
    expect(f.outbox.pending).not.toHaveBeenCalled(); expect(f.cloud.pushLegacyRecovery).not.toHaveBeenCalled();
  });
  it("releases SQL locks before network and retains exact financial/time text in minimal preview", async () => {
    const f = fixture(), result = await f.service.preview(SHIFT);
    expect(result.cloud.countedCash).toBe("100.1234567890123456789"); expect(result.local.closedAt).toBe("2026-01-01T08:00:00.1234567Z");
    expect(result.canApprove).toBe(true); expect(result.captureKey).toHaveLength(64);
    expect(JSON.stringify(result)).not.toMatch(/payloadJson|proof|localGraphText|cloudGraphText|signature|profileKey/);
    expect(f.transactions).toHaveLength(2); expect(f.open()).toBe(0);
    expect(f.statements.every(sql => !/\b(UPDATE|INSERT|DELETE|ALTER|TRUNCATE)\b/.test(sql))).toBe(true);
  });
  it("rejects a parsed response without Main's exact transport witness", async () => {
    const f = fixture(); f.cloud.shiftGraph.mockResolvedValue(JSON.parse(JSON.stringify(f.branded())));
    await expect(f.service.preview(SHIFT)).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_EXACT_GRAPH_REQUIRED" }); expect(f.evidenceStore.capture).not.toHaveBeenCalled();
  });
  it.each(["branch", "profile", "pool", "session", "database"])("holds preview if %s changes during cloud read", async change => {
    const f = fixture(), started = deferred<void>(), reply = deferred<object>();
    f.cloud.shiftGraph.mockImplementation(async () => { expect(f.open()).toBe(0); started.resolve(); return reply.promise; });
    const pending = f.service.preview(SHIFT); await started.promise;
    if (change === "branch") f.context.branchId = uuid(99);
    if (change === "profile") f.context.profileKey = "changed backend/project/proof";
    if (change === "pool") f.cm.pool = {};
    if (change === "session") f.setEpoch();
    if (change === "database") f.setGuid(uuid(99));
    reply.resolve(f.branded()); await expect(pending).rejects.toThrow(); expect(f.evidenceStore.capture).not.toHaveBeenCalled(); expect(f.open()).toBe(0);
  });
  it("does not prepare or expose author keys without current Administrator authority", async () => {
    const f = fixture(); f.setAdmin(false);
    await expect(f.service.approve({ captureKey: "c".repeat(64), recoveryId: RECOVERY, reason: "Reviewed old closing" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(f.authority.prepare).not.toHaveBeenCalled(); expect(f.outbox.create).not.toHaveBeenCalled();
  });
  it("rechecks session after key preparation and before the durable decision", async () => {
    const f = fixture(); f.authority.prepare.mockImplementation(async () => { f.setEpoch(); return {}; });
    await expect(f.service.approve({ captureKey: "c".repeat(64), recoveryId: RECOVERY, reason: "Reviewed old closing" })).rejects.toThrow(); expect(f.outbox.create).not.toHaveBeenCalled();
  });
  it("approved UI result contains no payload, signing proof or implicit acceptance", async () => {
    const f = fixture(); expect(await f.service.approve({ captureKey: "c".repeat(64), recoveryId: RECOVERY, reason: "Reviewed old closing" })).toEqual({ recoveryId: RECOVERY, state: "PENDING", financialVerification: "UNVERIFIED_HISTORICAL" });
    expect(f.cloud.pushLegacyRecovery).not.toHaveBeenCalled();
  });
  it("missing optional metadata is skipped without touching ordinary checkout or upload state", async () => {
    const f = fixture(); f.setSchema(false);
    expect(await f.service.pushPending({ branchId: BRANCH })).toEqual({ skipped: true, reason: "UPGRADE_REQUIRED", acknowledged: 0, pushed: 0, pending: 0 });
    expect(f.outbox.pending).not.toHaveBeenCalled(); expect(f.cloud.pushLegacyRecovery).not.toHaveBeenCalled();
    expect(await f.service.list()).toEqual({ available: false, reason: "UPGRADE_REQUIRED", items: [] });
  });
  it("365-day pending replay and lost ACK stay durable, with no network held inside SQL", async () => {
    const f = fixture(); f.cloud.pushLegacyRecovery.mockRejectedValueOnce(Object.assign(Error("response lost"), { code: "ECONNRESET" }));
    await expect(f.service.pushPending({ branchId: BRANCH })).rejects.toMatchObject({ code: "ECONNRESET" }); expect(f.outbox.acknowledge).not.toHaveBeenCalled();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 365 * 86400000);
    try { expect(await f.service.pushPending({ branchId: BRANCH })).toEqual({ skipped: false, acknowledged: 1, pushed: 1, pending: 0, downloadRecoveryComplete: false }); } finally { clock.mockRestore(); }
    expect(f.outbox.pending).toHaveBeenCalledTimes(2); expect(f.outbox.acknowledge).toHaveBeenCalledTimes(1); expect(f.open()).toBe(0);
  });
  it("coalesces duplicate sync invocations and rejects a changed source while upload awaits", async () => {
    const f = fixture(), started = deferred<void>(), reply = deferred<object>(); f.cloud.pushLegacyRecovery.mockImplementation(async () => { started.resolve(); return reply.promise; });
    const first = f.service.pushPending({ branchId: BRANCH }); await started.promise; expect(f.service.pushPending({ branchId: BRANCH })).toBe(first);
    f.context.profileKey = "changed profile"; reply.resolve({}); await expect(first).rejects.toMatchObject({ code: "SYNC_BRANCH_FORBIDDEN" });
    expect(f.cloud.pushLegacyRecovery).toHaveBeenCalledTimes(1); expect(f.outbox.acknowledge).not.toHaveBeenCalled();
  });
  it("validates cursor/branch boundaries and requires real Main context", async () => {
    const f = fixture(); await expect(f.service.list({ afterId: "forged" })).rejects.toThrow();
    await expect(f.service.pushPending({ branchId: uuid(99) })).rejects.toThrow(); f.context.profileKey = "";
    await expect(f.service.preview(SHIFT)).rejects.toThrow(); expect(f.cloud.shiftGraph).not.toHaveBeenCalled();
    expect(stringifyExactJson(parseExactJson('{"amount":123.000000000000001}'))).toBe('{"amount":123.000000000000001}');
  });
  it("counts pending approvals read-only and distinguishes missing capability from partial/corrupt state", async () => {
    const f = fixture(); expect(await f.service.pendingSummary()).toEqual({ available: true, pending: 1 });
    f.setSchema(false); expect(await f.service.pendingSummary()).toEqual({ available: false, pending: 0 });
    f.setSchema("partial"); await expect(f.service.pendingSummary()).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_SCHEMA" });
    f.setSchema(true); f.setPending("NaN"); await expect(f.service.pendingSummary()).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_PENDING_STATE" });
    f.setPending("9007199254740992"); await expect(f.service.pendingSummary()).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_PENDING_STATE" });
    expect(f.statements.every(sql => !/\b(UPDATE|INSERT|DELETE|ALTER|TRUNCATE)\b/.test(sql))).toBe(true);
  });
  it("old schema skips the optional flow without requiring new cloud configuration and reuses its live-pool probe", async () => {
    const f = fixture(); f.setSchema(false);
    f.service.readContext = () => { throw Error("Old offline profile has no new protocol configuration"); };
    expect(await f.service.pendingSummary()).toEqual({ available: false, pending: 0 });
    expect(await f.service.pushPending({ branchId: BRANCH })).toMatchObject({ skipped: true, pushed: 0, pending: 0 });
    expect(await f.service.pendingSummary()).toEqual({ available: false, pending: 0 });
    expect(f.statements.filter(sql => sql.includes("OBJECT_ID"))).toHaveLength(1);
    expect(f.transactions).toHaveLength(0); expect(f.outbox.pending).not.toHaveBeenCalled();
    f.cm.pool = {};
    expect(await f.service.pendingSummary()).toEqual({ available: false, pending: 0 });
    expect(f.statements.filter(sql => sql.includes("OBJECT_ID"))).toHaveLength(2);
  });
  it("a reviewed schema refresh invalidates the old absence result without weakening protocol scope", async () => {
    const f = fixture(); f.setSchema(false); expect((await f.service.pendingSummary()).available).toBe(false);
    f.setSchema(true); expect((await f.service.pendingSummary()).available).toBe(false);
    f.service.invalidateCapability(); expect((await f.service.pendingSummary()).available).toBe(true);
    f.service.readContext = () => { throw Object.assign(Error("Management is not Operations"), { code: "SYNC_BRANCH_FORBIDDEN" }); };
    await expect(f.service.pushPending({ branchId: BRANCH })).rejects.toMatchObject({ code: "SYNC_BRANCH_FORBIDDEN" });
    expect(f.outbox.pending).not.toHaveBeenCalled();
  });
  it("failed/partial capability reads are errors and never cached as an empty pending queue", async () => {
    const f = fixture(); f.setSchema("partial");
    await expect(f.service.pendingSummary()).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_SCHEMA" });
    f.setSchema(true); expect((await f.service.pendingSummary()).pending).toBe(1);
    const originalQuery = f.service.query.bind(f.service); f.service.invalidateCapability();
    f.service.query = async () => { throw Error("SQL temporarily unavailable"); };
    await expect(f.service.pendingSummary()).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_CAPABILITY_UNAVAILABLE", retryable: true });
    f.service.query = originalQuery; expect((await f.service.pendingSummary()).pending).toBe(1);
  });
});

function readOnlyFixture() {
  const f = fixture(); f.enableAdopter(); f.setReadOnlySchema();
  const registry = loadRegistry() as { tables: Array<{ cloudTable: string; columns: Array<{ cloudColumn: string }> }> };
  f.service.registry = registry;
  f.outbox.assertOwnedGraphs.mockImplementation(LegacyShiftRecoveryOutbox.prototype.assertOwnedGraphs.bind({ registry }));
  const opened = "2026-11-05T01:16:00.1234567Z", closed = "2026-11-06T12:46:42.456789Z";
  const cash = "100.123456789012", countId = uuid(6);
  const counts = { counted_cash: cash, counted_card: "12.34", counted_digital: "0" };
  const totals = { ...counts, expected_cash: cash, expected_card: "12.34", expected_digital: "0",
    variance_cash: "0", variance_card: "0", variance_digital: "0", variance_total: "0", variance_status: "NO_VARIANCE" };
  const rows = (table: string, values: object) => {
    const row = Object.fromEntries(registry.tables.find(entry => entry.cloudTable === table)!.columns.map(column => [column.cloudColumn, null]));
    return [Object.assign(row, { store_id: BRANCH, ...(table === "shifts" ? {} : { shift_id: SHIFT }),
      ...(Object.hasOwn(row, "terminal_id") ? { terminal_id: TERMINAL } : {}) }, values)];
  };
  const parent = { id: SHIFT, status: "OPEN", state: "ACTIVE", opened_at: opened, created_at: opened, updated_at: opened, row_version: "1" };
  const local = ["shifts", "shift_cash_counts", "shift_reconciliations", "shift_close_events", "shift_notifications", "shift_variance_alerts"].map(table =>
    ({ table, rows: table === "shifts" ? rows(table, parent) : [] }));
  const remote = local.map(({ table }) => ({ table, rows:
    table === "shifts" ? rows(table, { ...parent, ...totals, status: "CLOSED", state: "CLOSED", closed_at: closed, updated_at: closed, row_version: "4", final_counted_cash: cash }) :
    table === "shift_cash_counts" ? rows(table, { id: countId, kind: "ORIGINAL", ...counts }) :
    table === "shift_reconciliations" ? rows(table, { id: uuid(7), count_id: countId, ...totals }) : [] }));
  const graph = () => {
    const raw = JSON.stringify({ ok: true, shiftGraphVersion: 1, branchId: BRANCH, shiftId: SHIFT, graphToken: "b".repeat(64), closedAtRaw: closed, tables: remote })
      .replaceAll(`"${cash}"`, cash);
    return rememberGraph(JSON.parse(raw), raw, "1");
  };
  f.outbox.localGraph.mockResolvedValue(local); f.cloud.shiftGraph.mockImplementation(async () => { expect(f.open()).toBe(0); return graph(); });
  return { ...f, graph, local, remote, opened, closed, cash };
}

describe("read-only shift review before optional recovery metadata is installed", () => {
  it("lists only scoped shifts and compares exact local and cloud values without saving anything", async () => {
    const f = readOnlyFixture();
    expect(await f.service.list({ limit: 1 })).toMatchObject({ available: true, readOnly: true, items: [{ shiftId: SHIFT }], nextAfterId: SHIFT });
    expect(f.statements.find(sql => sql.includes("SELECT TOP(@limit)"))).toContain("WHERE store_id=@branch AND terminal_id=@terminal");
    expect(await f.service.preview(SHIFT)).toMatchObject({ shiftId: SHIFT, readOnly: true, captureKey: null,
      classification: "unverified-difference-needs-review", canApprove: false, canAcceptCloud: false, financialVerification: "UNVERIFIED_HISTORICAL",
      local: { status: "OPEN", openedAt: f.opened, updatedAt: f.opened, closedAt: null, rowVersion: "1" },
      cloud: { status: "CLOSED", closedAt: f.closed, updatedAt: f.closed, rowVersion: "4", countedCash: f.cash } });
    expect(f.evidenceStore.capture).not.toHaveBeenCalled(); expect(f.outbox.create).not.toHaveBeenCalled();
    expect(f.adopter.apply).not.toHaveBeenCalled(); expect(f.authority.prepare).not.toHaveBeenCalled(); expect(f.cloud.pushLegacyRecovery).not.toHaveBeenCalled();
    expect(f.statements.every(sql => /^\s*SELECT\b/.test(sql))).toBe(true);
    const check = f.statements.find(sql => sql.includes("recovery_absent"));
    for (const name of ["pos_shift_recovery_evidence", "pos_sync_shift_legacy_recoveries", "pos_sync_shift_legacy_recovery_receipts", "pos_shift_recovery_adoptions"])
      expect(check).toContain(`OBJECT_ID(N'dbo.${name}') IS NULL`);
  });

  it("preserves the upgrade-required path for partial metadata and denies unknown visibility", async () => {
    const f = fixture(); f.enableAdopter(); f.setSchema(false);
    expect(await f.service.list()).toEqual({ available: false, reason: "UPGRADE_REQUIRED", items: [] });
    await expect(f.service.preview(SHIFT)).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_UPGRADE_REQUIRED" });
    f.setReadOnlySchema(false);
    await expect(f.service.list()).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_SCHEMA" });
    await expect(f.service.preview(SHIFT)).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_SCHEMA" });
    expect(f.cloud.shiftGraph).not.toHaveBeenCalled(); expect(f.evidenceStore.capture).not.toHaveBeenCalled();
  });

  it("does not switch a read-only preview to write mode when metadata changes during the network request", async () => {
    const f = readOnlyFixture();
    f.cloud.shiftGraph.mockImplementation(async () => { f.setSchema(true); return f.graph(); });
    await expect(f.service.preview(SHIFT)).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_REVIEW_CHANGED" });
    expect(f.evidenceStore.capture).not.toHaveBeenCalled(); expect(f.outbox.localGraph).not.toHaveBeenCalled();
  });

  it("keeps real administrator and terminal ownership guards in read-only mode", async () => {
    const f = readOnlyFixture(); f.setAdmin(false);
    await expect(f.service.list()).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(f.service.preview(SHIFT)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(f.statements).toHaveLength(0); expect(f.cloud.shiftGraph).not.toHaveBeenCalled();
    f.setAdmin(true); f.remote[0].rows[0].terminal_id = uuid(99);
    await expect(f.service.preview(SHIFT)).rejects.toMatchObject({ code: "SYNC_BRANCH_FORBIDDEN" });
    expect(f.evidenceStore.capture).not.toHaveBeenCalled();
  });

  it("requires the private exact response witness and rechecks the admin session across network reads", async () => {
    const f = readOnlyFixture();
    f.cloud.shiftGraph.mockResolvedValueOnce(JSON.parse(JSON.stringify(f.graph())));
    await expect(f.service.preview(SHIFT)).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_EXACT_GRAPH_REQUIRED" });
    f.cloud.shiftGraph.mockImplementationOnce(async () => { f.setEpoch(); return f.graph(); });
    await expect(f.service.preview(SHIFT)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(f.evidenceStore.capture).not.toHaveBeenCalled(); expect(f.outbox.localGraph).not.toHaveBeenCalled();
  });
});

describe("multiple closing decisions in one local transaction", () => {
  const pc = { shiftId: SHIFT, decisionId: RECOVERY, captureKey: "a".repeat(64), choice: "pc" };
  const cloud = { shiftId: uuid(6), decisionId: uuid(7), captureKey: "b".repeat(64), choice: "cloud" };
  const batch = { decisions: [pc, cloud], reason: "Checked register slips" };
  function mixed() {
    const f = fixture(); f.enableAdopter();
    const evidence = f.evidenceStore.load.getMockImplementation()!;
    f.evidenceStore.load.mockImplementationOnce(async () => ({...await evidence(),classification:"legacy-local-closing-needs-review"}))
      .mockImplementationOnce(async () => {
        const row = await evidence();
        return {...row,shiftId:cloud.shiftId,cloudGraphText:row.cloudGraphText.replaceAll(SHIFT,cloud.shiftId),classification:"competing-closings-needs-review"};
      });
    f.cloud.shiftGraph.mockImplementationOnce(async () => { expect(f.open()).toBe(0); return f.branded(); })
      .mockImplementationOnce(async () => { expect(f.open()).toBe(0); return f.branded(cloud.shiftId); });
    return f;
  }
  it("commits both choices together without declaring cloud acceptance or advancing recovery", async () => {
    const f = mixed();
    expect(await f.service.saveReviews(batch)).toEqual({results:[
      {shiftId:SHIFT,decisionId:RECOVERY,state:"PENDING"},
      {shiftId:cloud.shiftId,decisionId:cloud.decisionId,state:"ADOPTED"},
    ],checkpointAdvanced:false,downloadRecoveryComplete:false});
    expect(f.outbox.create).toHaveBeenCalledWith(f.transactions[1],expect.objectContaining({recoveryId:RECOVERY,reason:batch.reason}));
    expect(f.adopter.apply).toHaveBeenCalledWith(f.transactions[1],expect.objectContaining({decisionId:cloud.decisionId}));
    expect(f.transactions).toHaveLength(2); expect(f.open()).toBe(0);
    expect(f.service.reviewedDecisions.has(cloud.shiftId)).toBe(true);
    expect(f.cloud.pushLegacyRecovery).not.toHaveBeenCalled();
  });
  it("rolls back the PC queue insert if a later adoption fails and retains no review authority", async () => {
    const f = mixed(), rollback = vi.spyOn(f.cm.sql().Transaction.prototype, "rollback");
    f.adopter.apply.mockRejectedValueOnce(Object.assign(Error("changed"),{code:"EREVIEWED_SOURCE_CHANGED"}));
    await expect(f.service.saveReviews(batch)).rejects.toMatchObject({code:"EREVIEWED_SOURCE_CHANGED",reviewIndex:1});
    expect(f.outbox.create).toHaveBeenCalledOnce(); expect(rollback).toHaveBeenCalledOnce();
    expect(rollback.mock.instances[0]).toBe(f.transactions[1]);
    expect(f.service.reviewedDecisions.size).toBe(0); expect(f.open()).toBe(0);
  });
  it.each(["changed graph","wrong shift","unauthorized choice","authority","scope","convergence","read-only"])("holds the batch on %s", async kind => {
    const f = mixed();
    const input = structuredClone(batch);
    if (kind === "changed graph") f.cloud.shiftGraph.mockReset().mockResolvedValue(f.branded());
    if (kind === "wrong shift") input.decisions[1].shiftId = uuid(8);
    if (kind === "unauthorized choice") input.decisions[1].choice = "pc";
    if (kind === "authority") f.authority.prepare.mockImplementationOnce(async () => {f.setEpoch(); return {};});
    if (kind === "scope") f.authority.prepare.mockImplementationOnce(async () => {f.setGuid(uuid(8)); return {};});
    if (kind === "convergence") f.setConvergence("1");
    if (kind === "read-only") f.setReadOnlySchema();
    await expect(f.service.saveReviews(input)).rejects.toThrow();
    expect(f.adopter.apply).not.toHaveBeenCalled(); expect(f.outbox.create).not.toHaveBeenCalled();
    expect(f.service.reviewedDecisions.size).toBe(0); expect(f.open()).toBe(0);
  });
});

describe("reviewed local convergence service integration", () => {
  const decision = { captureKey: "c".repeat(64), decisionId: RECOVERY, reason: "Use the reviewed cloud correction" };
  it("requires current actual Admin before any cloud-choice SQL/network work", async () => {
    const f = fixture(); f.enableAdopter(); f.setAdmin(false);
    await expect(f.service.acceptCloud(decision)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(f.statements).toEqual([]); expect(f.cloud.shiftGraph).not.toHaveBeenCalled();
  });
  it("passes only Main-owned fresh graph, scope and authority to adoption", async () => {
    const f = fixture(); f.enableAdopter();
    expect(await f.service.acceptCloud(decision)).toEqual({ state: "ADOPTED", decisionId: RECOVERY, checkpointAdvanced: false, downloadRecoveryComplete: false });
    expect(f.adopter.prepareAdmin).toHaveBeenCalledOnce(); expect(f.adopter.apply).toHaveBeenCalledOnce(); expect(f.cloud.pushLegacyRecovery).not.toHaveBeenCalled(); expect(f.open()).toBe(0);
  });
  it.each(["cloud graph", "author preparation"])("holds an ACK arriving during %s before any adoption", async stage => {
    const f = fixture(); f.enableAdopter(); f.setPending("0");
    if (stage === "cloud graph") f.cloud.shiftGraph.mockImplementation(async () => { expect(f.open()).toBe(0); f.setConvergence("1"); return f.branded(); });
    else f.authority.prepare.mockImplementation(async capture => { capture.assertCurrent(); f.setConvergence("1"); return {}; });
    await expect(f.service.acceptCloud(decision)).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_CONVERGENCE_PENDING" });
    expect(f.adopter.apply).not.toHaveBeenCalled(); expect(f.outbox.create).not.toHaveBeenCalled();
    expect(await f.service.pendingSummary()).toMatchObject({ uploadPending: 0, convergencePending: 1, pending: 1 });
    expect(await f.service.pushPending({ branchId: BRANCH })).toMatchObject({ pending: 0, downloadRecoveryComplete: false });
  });
  it.each(["branch", "profile", "pool", "session", "database"])("rejects %s changing across a cloud-choice await", async change => {
    const f = fixture(); f.enableAdopter(); const started = deferred<void>(), response = deferred<object>();
    f.cloud.shiftGraph.mockImplementation(async () => { expect(f.open()).toBe(0); started.resolve(); return response.promise; });
    const pending = f.service.acceptCloud(decision); await started.promise;
    if (change === "branch") f.context.branchId = uuid(99); if (change === "profile") f.context.profileKey = "new profile";
    if (change === "pool") f.cm.pool = {}; if (change === "session") f.setEpoch(); if (change === "database") f.setGuid(uuid(99));
    response.resolve(f.branded()); await expect(pending).rejects.toThrow(); expect(f.adopter.apply).not.toHaveBeenCalled();
  });
  it("does not substitute a changed cloud graph for the reviewed preview", async () => {
    const f = fixture(); f.enableAdopter(); f.evidenceStore.load.mockResolvedValueOnce({ shiftId: SHIFT, localGraphText: JSON.stringify(f.tables), cloudGraphText: "[]" });
    await expect(f.service.acceptCloud(decision)).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_REVIEW_CHANGED" }); expect(f.adopter.apply).not.toHaveBeenCalled();
  });
  it("does not report false zero when ACK is committed but local normalization fails", async () => {
    const f = fixture(); f.enableAdopter(); f.adopter.apply.mockRejectedValueOnce(Object.assign(Error("power loss"), { code: "ELEGACY_RECOVERY_PENDING" }));
    await expect(f.service.pushPending({ branchId: BRANCH })).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_PENDING" });
    expect(await f.service.pendingSummary()).toMatchObject({ uploadPending: 0, convergencePending: 1, pending: 1 });
    expect(await f.service.pushPending({ branchId: BRANCH })).toMatchObject({ uploadPending: 0, convergencePending: 0, pending: 0, downloadRecoveryComplete: false });
    expect(f.cloud.pushLegacyRecovery).toHaveBeenCalledTimes(2); expect(f.adopter.prepareReceipt).toHaveBeenCalledTimes(2);
  });
  it("missing adoption upgrade preserves ACKed work and blocks new approvals without changing ordinary queues", async () => {
    const f = fixture(); f.enableAdopter(); f.setAdoption(false); f.setPending("0"); f.setConvergence("1");
    expect(await f.service.pendingSummary()).toMatchObject({ adoptionAvailable: false, convergencePending: 1, pending: 1 });
    await expect(f.service.approve({ ...decision, recoveryId: RECOVERY })).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_UPGRADE_REQUIRED" });
    await expect(f.service.acceptCloud(decision)).rejects.toMatchObject({ code: "ELEGACY_RECOVERY_UPGRADE_REQUIRED" });
    expect(f.outbox.create).not.toHaveBeenCalled(); expect(f.adopter.apply).not.toHaveBeenCalled();
  });
});
