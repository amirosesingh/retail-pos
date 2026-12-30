import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { nativeSyncSummary } from "../sync-status-summary";
const require = createRequire(import.meta.url);
const { installDailyProgress, readDays } = require("../../../electron/sync/daily-progress.cjs");
const { databaseIssues } = require("../../../electron/sync/database-issues.cjs");
const { UnitUploadProof } = require("../../../electron/sync/unit-upload-proof.cjs");

describe("Windows SQL connection messages", () => {
  const { safeError } = require("../../../electron/db/errors.cjs");
  const { failureKind } = require("../../../electron/db/startup-activity.cjs");
  it("separates an incomplete application package from a missing ODBC driver", () => {
    const error = safeError(Object.assign(new Error("Cannot find module '@tediousjs/connection-string' in private-path"), { code: "MODULE_NOT_FOUND" }));
    expect(error).toMatchObject({ ok: false, code: "EDATABASE_MODULE" });
    expect(JSON.stringify(error)).not.toMatch(/private-path|tediousjs|install microsoft/i);
    expect(safeError(error)).toEqual(error);
    expect(failureKind(error)).toEqual({ failure: "blocked", reason: "configuration" });
  });
  it("keeps ODBC, login and temporary failures distinct", () => {
    expect(safeError(new Error("[IM002] Data source name not found")).code).toBe("EDRIVER_MISSING");
    expect(safeError(new Error("Login failed for user")).code).toBe("EAUTH");
    expect(safeError(new Error("Request timeout")).code).toBe("ETIMEOUT");
  });
});

describe("catalogue units in one push cycle", () => {
  const row = { id: "77777777-abcd-4321-9000-444444444444", code: "pack", row_version: 3 };
  const operation = { table: "uom_units", rows: [row], changes: [{}] };
  const change = { key: { id: row.id.toUpperCase() }, operation: "U", version: "55" };
  function context() {
    const manager = { pool: {} };
    const request = { pool: manager.pool, fingerprint: "till-A" };
    const reader = { connectionManager: manager, currentVersion: vi.fn(async () => 55) };
    const cloud = { requestContext: () => ({ ...request }) };
    return { reader, request, proof: new UnitUploadProof(reader, cloud) };
  }
  it("skips only the exact acknowledged row and preserves concurrent edits and deletes", async () => {
    const { proof, reader } = context();
    await proof.begin();
    await proof.begin();
    expect(reader.currentVersion).toHaveBeenCalledTimes(1);
    expect(proof.remaining([change], [row])).toEqual([change]);
    proof.accept({ ...operation, table: "payments" });
    expect(proof.hasCandidates([change])).toBe(false);
    proof.accept(operation);
    expect(proof.hasCandidates([change])).toBe(true);
    expect(proof.remaining([change], [{ ...row, code: "case" }])).toEqual([change]);
    const keep = [{ ...change, version: "56" }, { ...change, operation: "D" },
      { ...change, key: { id: "another" } }, { ...change, version: "invalid" }];
    expect(proof.remaining([change, ...keep], [row])).toEqual(keep);
    expect(context().proof.hasCandidates([change])).toBe(false);
  });
  it("refuses evidence after a registration change or database reconnection", async () => {
    const { proof, request } = context();
    await proof.begin();
    proof.accept(operation);
    request.fingerprint = "till-B";
    expect(() => proof.remaining([change], [row])).toThrow(/context changed/);
    request.fingerprint = "till-A";
    request.pool = {};
    expect(() => proof.remaining([change], [row])).toThrow(/context changed/);
  });
});

function request(rows: unknown[]) {
  const args = new Map<string, unknown>();
  return {
    args,
    input(key: string, value: unknown) { args.set(key, value); return this; },
    query: vi.fn(async (_sql: string) => ({ recordset: rows })),
  };
}
const change = { stamp: "2026-12-15", entity_type: "sales", pending: "2", failed: "1" };

describe("daily journal activity", () => {
  it("paginates complete dates with separate data types and no payloads", async () => {
    const sql = request([change, { ...change, entity_type: "sale_items", pending: "4", failed: "0" },
      ...Array.from({ length: 14 }, (_, i) => ({ ...change, stamp: "2026-12-" + String(14 - i).padStart(2, "0") }))]);
    const result = await readDays(sql, "shop-a", "2026-12-16");
    expect(sql.args.get("branch")).toBe("shop-a");
    expect(sql.query.mock.calls[1][0]).toContain("source.[created_at]");
    expect(sql.query.mock.calls[1][0]).not.toContain("j.created_at");
    expect(sql.query.mock.calls[0][0]).toContain("acknowledged_at IS NULL");
    expect(result.older).toBe(true);
    expect(result.rows).toHaveLength(14);
    expect(result.rows[0]).toEqual({ day: "2026-12-15", pending: 6, failed: 1,
      items: [{table: "sales", pending: 2, failed: 1}, {table: "sale_items", pending: 4, failed: 0}] });
    expect(result.rows.at(-1).day).toBe("2026-12-02");
    await expect(readDays(request([]), "shop-a", "2026-02-30")).rejects.toThrow();
    await expect(readDays(request([{...change, failed: 3}]), "shop-a")).rejects.toThrow();
  });
  it("rejects denied reads, joins duplicates, and discards delayed results after a branch switch", async () => {
    let read!: (event: object) => Promise<{ ok: boolean; code?: string }>;
    let allowed = false;
    let branchId = "shop-a";
    const sql = request([change]);
    installDailyProgress({
      ipcMain: { handle: (_: string, handler: typeof read) => { read = handler; } },
      manager: { pool: {}, sql: () => ({ Request: class { constructor() { return sql; } } }) },
      isPosSender: () => true, canCheck: () => true,
      session: { hasPosAuthority: () => true, hasLevel: () => false, hasPermission: () => allowed, epoch: () => 1 },
      readScope: () => ({ branchId, terminalId: "till", fingerprint: "profile" }),
    });
    expect((await read({})).code).toBe("PERMISSION_DENIED");
    expect(sql.query).not.toHaveBeenCalled();
    allowed = true;
    const both = [read({}), read({})];
    branchId = "shop-b";
    expect((await Promise.all(both)).every(result => !result.ok)).toBe(true);
    expect(sql.query).toHaveBeenCalledTimes(2); // one shared table discovery and one grouped read
    expect((await read({})).ok).toBe(true);
    expect(sql.args.get("branch")).toBe("shop-b");
  });
  it("retains other failures and filters jobs by the authorized scope", async () => {
    const context = {
      branchId: "a", manager: { pool: { request: () => request([{ total: 2 }]) }, isConnected: () => true },
      jobs: { failures: async () => [{branch_id:"b"}, {branch_id:"a"}] },
      reader: { failedAggregates: async () => { throw new Error("offline"); } },
      diagnostics: { databaseErrors: async () => [{code:"ETIMEDOUT"}] }, current: () => true,
    };
    expect(await databaseIssues(context)).toMatchObject({databaseErrors:[{code:"ETIMEDOUT"}], conflicts:2,
      unavailable:["failed uploads"], failures:[{branch_id:"a"}]});
    expect(await databaseIssues({...context, current: () => false})).toEqual({unavailable:["errors for the current connection"]});
  });
  it("limits queue references to the current branch, table and unchanged recovery",async()=>{
    const hold={table:"authorization_log",branchId:"a",code:"ELOCAL_UPLOAD_PENDING"};
    const entry={reference:"21",created_at:"2026-12-19T12:52:11Z",kind:"unassigned"};
    const sql=request([entry]);
    const context={
      branchId:"a",current:()=>true,mirror:()=>hold,
      manager:{pool:{request:()=>sql},isConnected:()=>true},
      diagnostics:{databaseErrors:()=>[]},jobs:{failures:()=>[]},reader:{failedAggregates:()=>[]},
    };
    expect((await databaseIssues(context)).waiting).toEqual({branchId:"a",table:hold.table,entries:[entry]});
    expect(sql.args.get("entity")).toBe(hold.table);
    const query=sql.query.mock.calls.at(-1)![0];
    expect(query).toContain("TOP (100)");
    expect(query).toContain("ORDER BY CASE WHEN aggregate_id IS NULL");
    expect(query).not.toMatch(/entity_id|SELECT \*|payload/);
    expect((await databaseIssues({...context,branchId:"b"})).waiting).toBeUndefined();
    expect((await databaseIssues({...context,mirror:()=>({...hold})})).waiting).toBeUndefined();
    const saleHold={...hold,table:"sales"};
    await databaseIssues({...context,mirror:()=>saleHold});
    expect(JSON.parse(String(sql.args.get("owners")))).toContain("payment_transactions");
    expect(sql.query.mock.calls.at(-1)![0]).toContain("branch_id IN (@branch,N'global')");
    expect(sql.query.mock.calls.at(-1)![0]).toContain("OPENJSON(@owners)");
  });
  it("distinguishes a queued mirror upload from a conflict or failure", () => {
    const db = {connected:true,tradingReady:true};
    const message="Waiting for the approval upload.";
    const mirrorRecovery={state:"waiting",code:"ELOCAL_UPLOAD_PENDING",message};
    expect(nativeSyncSummary({mirrorRecovery,lastError:message,pending:2},db)).toMatchObject({state:"checking",pending:2});
    expect(nativeSyncSummary({mirrorRecovery,lastError:"Access denied"},db).state).toBe("degraded");
    expect(nativeSyncSummary({mirrorRecovery,failed:1},db).state).toBe("degraded");
    expect(nativeSyncSummary({mirrorRecovery:{...mirrorRecovery,uploads:{failed:true}}},db).label).toBe("Upload failed");
    expect(nativeSyncSummary({mirrorRecovery:{...mirrorRecovery,uploads:{failed:true,review:true}}},db).label).toBe("Upload needs verification");
    expect(nativeSyncSummary({mirrorRecovery:{...mirrorRecovery,state:"review"}},db).label).toBe("Sync needs review");
  });
  it("distinguishes empty wake-ups, real work and unconfirmed queue counts", () => {
    const db = {connected:true,tradingReady:true};
    const status = {pending:0, conflicts:0, failed:0, running:true, phase:"pulling", lastPushAt:"2026-12-01"};
    expect(nativeSyncSummary({...status, activeWork:null}, db).label).toBe("Journal queue clear");
    expect(nativeSyncSummary({...status, activeWork:{count:2}}, db).label).toBe("Receiving updates");
    expect(nativeSyncSummary({...status, activeWork:null, pendingUnavailable:true}, db).pending).toBeNull();
  });
});


it("reports the current branch's recovery separately from a zero upload queue",()=>{
  const db={connected:true,tradingReady:true,detail:{branchId:"A"}};
  const recoveryRun={branchId:"A",running:true,phase:"checking",holds:[]};
  const current={recoveryRun,pending:0};
  expect(nativeSyncSummary(current,db).label).toBe("Recovering records");
  expect(nativeSyncSummary({...current,paused:true},db).label).toBe("Paused");
  expect(nativeSyncSummary({...current,lastError:"Access denied"},db).state).toBe("degraded");
  expect(nativeSyncSummary(current,{...db,detail:{branchId:"B"}}).label).not.toBe("Recovering records");
  expect(nativeSyncSummary({...current,recoveryRun:{...recoveryRun,running:false,phase:"blocked"}},db).state).toBe("degraded");
});
