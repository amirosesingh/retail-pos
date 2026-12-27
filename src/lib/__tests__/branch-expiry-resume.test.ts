import {createRequire} from "node:module";
import {expect,it,vi} from "vitest";
import {exactShiftGraphDownload} from "../shift-graph-exact-download.server";
import {closingHold, recoveryProblems} from "../../platforms/windows/components/recovery-problems";
const require=createRequire(import.meta.url);
const {LocalDataLifecycle}=require("../../../electron/jobs/lifecycle.cjs");
const {tables}=require("../../../electron/db/schema-registry.cjs").loadRegistry();
const {exactRows}=require("../../../electron/sync/shift-recovery-exact.cjs");
const {SyncCoordinator}=require("../../../electron/sync/coordinator.cjs");

it("does not strand a newly queued upload behind a different closing hold",async()=>{
  const names=["shifts","audit_logs","authorization_requests"];
  const request={input:vi.fn().mockReturnThis(),query:vi.fn(async()=>({recordset:names.map(entity_type=>({entity_type}))}))};
  const gap=Object.assign(Error("Expired"),{code:"ECHANGEGAP",table:"authorization_requests"});
  const runPush=vi.fn().mockRejectedValue(gap);
  const lifecycle=new LocalDataLifecycle({registry:{tables},cloud:{},
    connectionManager:{pool:{request:()=>request}},syncCoordinator:{runPush,status:{}}});
  const guard=vi.fn();
  const shift=Object.assign(Error("private closing"),{table:"shifts",code:"ELOCAL_PENDING_UNVERIFIED"});
  lifecycle.recoverChangeTrackingGap=async(_branch:string,_days:number,table:string)=>{
    if(table==="shifts")throw shift;
    if(table==="audit_logs" && runPush.mock.calls.length===1)
      throw Object.assign(Error("new upload"),{code:"ELOCAL_UPLOAD_PENDING",table,recheckMirror:guard});
    if(table==="authorization_requests")throw Object.assign(Error("private request"),{code:"ESYNC_GAP_REVIEW",table});
  };
  await expect(lifecycle.pushWithGapRecovery("A",7300)).rejects.toBe(shift);
  expect(runPush).toHaveBeenCalledTimes(2);
  expect(guard).toHaveBeenCalled();
  expect(guard.mock.invocationCallOrder[0]).toBeLessThan(runPush.mock.invocationCallOrder[1]);
  expect(shift).toHaveProperty("bootstrapDiagnostic.origin","gap_recovery");
  expect(lifecycle.syncCoordinator.status.recoveryRun).toMatchObject({phase:"held",verified:1});
  expect(JSON.stringify(lifecycle.syncCoordinator.status)).not.toContain("private");
});

it("prioritizes audit only when the journal was just drained",()=>{
  const {order}=require("../../../electron/sync/expiry-plan.cjs");
  const logs=["authorization_log","audit_logs"].map(cloudTable=>({cloudTable,columns:[]}));
  expect(order(logs)).toEqual(logs);
  expect(order(logs,{afterPush:true})).toEqual([logs[1],logs[0]]);
});

it("keeps a closing review available alongside the authorization hold",()=>{
  const holds=[{table:"shifts",code:"ELOCAL_PENDING_UNVERIFIED",reason:"Saved shift needs verification"},
    {table:"authorization_requests",code:"ESYNC_GAP_REVIEW",reason:"Request status differs"}];
  expect(closingHold(holds)).toBe(true);
  expect(closingHold(holds.slice(1))).toBe(false);
  expect(recoveryProblems(holds)).toContain("Authorization requests · Request status differs");
  const status={recoveryRun:{branchId:"A",running:false,phase:"held",holds}};
  const state=Object.assign(Object.create(SyncCoordinator.prototype),{status});
  state.rememberFailure(Object.assign(Error("Expired"),{code:"ECHANGEGAP",table:"authorization_requests"}),{branchId:"A"},"push");
  expect(state.unresolved().size).toBe(1);
  expect(status).toMatchObject({lastError:"Authorization requests · Request status differs"});
  state.rememberFailure(Object.assign(Error("Denied"),{code:"HTTP_403",table:"authorization_requests"}),{branchId:"A"},"push");
  expect(state.status.lastError).toContain("Denied");
});

it("compares UUID-shaped branch and terminal text consistently without folding labels",()=>{
  const id="3c97cd71-04e0-44bc-a55c-797425f37630";
  for(const field of ["store_id","terminal_id","note"]){
    const table={columns:[{cloudColumn:field,sqlServerColumn:field,cloudType:"text"}]};
    expect(exactRows(table,[{id,[field]:id.toUpperCase()}],[{id,[field]:id}])).toBe(field!=="note");
    expect(exactRows(table,[{id,[field]:"Till"}],[{id,[field]:"TILL"}])).toBe(false);
  }
});

it("retains a bounded exact witness for larger recovery graphs only on request",async()=>{
  const json=(length:number)=>'{"ok":true,"tables":[{"table":"shifts","rows":[{"note":"'+"a".repeat(length)+'","opening_float":0.0000000000000012345}]}]}';
  const normal=await exactShiftGraphDownload(new Response(json(35000)),false);
  expect(normal.headers.get("X-POS-Shift-Graph-Exact")).toBeNull();
  const exact=await exactShiftGraphDownload(new Response(json(35000)),false,true);
  expect(exact.headers.get("X-POS-Shift-Graph-Exact")).toBe("1");
  expect(await exact.text()).toContain("0.0000000000000012345");
  const large=await exactShiftGraphDownload(new Response(json(262144)),false,true);
  expect(large.headers.get("X-POS-Shift-Graph-Exact")).toBeNull();
});

const {allowed,difference}=require("../../../electron/sync/recovery-transitions.cjs");
type Facts=Record<string,unknown>;
const fixture=(name:string,values:Facts)=>{
  const table=tables.find((t:{cloudTable:string})=>t.cloudTable===name);
  const local=Object.fromEntries(table.columns.map((c:{cloudColumn:string,nullable:boolean})=>
    [c.cloudColumn,values[c.cloudColumn]??(c.nullable?null:"fixture")]));
  return (patch:Facts,branch="shop")=>{
    const remote={...local,...patch};
    return allowed(table,local,remote,branch,difference(table,local,remote));
  };
};
const earlier="2026-12-27T00:00:00.000Z",later="2026-12-27T01:00:00.000Z";
it("never grants an approval or resolves a changed request, branch or financial payload by timestamp",()=>{
  const original={id:"one",terminal_id:"front",store_id:"shop",requested_by:"cashier",snapshot_hash:"a".repeat(64),
    created_at:earlier,expires_at:later,updated_at:earlier,status:"pending",payload:{amount:10}};
  const can=fixture("authorization_requests",original);
  const reject={status:"rejected",decided_by:"manager",decided_at:later,updated_at:later};
  expect(can(reject)).toBe(true);
  expect(can(reject,"warehouse")).toBe(false);
  for(const patch of [{id:"two"},{terminal_id:"back"},{status:"approved"},{decided_by:null},{updated_at:earlier},
    {store_id:"other"},{snapshot_hash:"b".repeat(64)},{payload:{amount:12}},{requested_by:"other"}])
    expect(can({...reject,...patch})).toBe(false);
  expect(fixture("authorization_requests",{...original,snapshot_hash:""})(reject)).toBe(false);
  const approved=fixture("authorization_requests",{...original,status:"approved"});
  expect(approved({consumed_at:later,updated_at:later})).toBe(true);
  expect(approved(reject)).toBe(false);
});
it("only adds an exact branch proof to unchanged product facts",()=>{
  const can=fixture("products",{id:"one",catalogue_store_ids:[],selling_price:12,cost_price:5,stock_quantity:7});
  const proof={catalogue_store_ids:["shop"]};
  expect(can(proof)).toBe(true);
  for(const patch of [{catalogue_store_ids:["other"]},{catalogue_store_ids:["shop","other"]},{selling_price:9},
    {cost_price:4},{stock_quantity:8},{owner_store_id:"shop"},{deleted_at:later}])expect(can({...proof,...patch})).toBe(false);
});
it("checks the terminal and branch proof and both heartbeat clocks",()=>{
  const can=fixture("branch_telemetry",{terminal_id:"front",store_id:"shop",branch_id:"shop",updated_at:earlier,last_seen_at:earlier});
  const beat={updated_at:later,last_seen_at:later};
  expect(can(beat)).toBe(true);
  for(const patch of [{last_seen_at:earlier},{updated_at:earlier},{branch_id:"other"},{terminal_id:"other"},{store_id:"other"}])
    expect(can({...beat,...patch})).toBe(false);
});
