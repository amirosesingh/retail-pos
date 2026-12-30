import {createRequire} from "node:module";
import {it,expect,vi} from "vitest";
const require=createRequire(import.meta.url);
const {LocalDataLifecycle}=require("../../../electron/jobs/lifecycle.cjs");
const {SyncCoordinator}=require("../../../electron/sync/coordinator.cjs");
const {loadRegistry}=require("../../../electron/db/schema-registry.cjs");
import {nativeSyncSummary} from "../../lib/sync-status-summary";

it("uses one journal snapshot for pending and saved uploads without implying recovery on acknowledgement",async()=>{
  const pendingSummary=vi.fn().mockResolvedValueOnce({pending:3,failed:0,queuedTables:[
    {table:"payment_transactions",pending:2,failed:0},{table:"audit_logs",pending:1,failed:0},
  ]}).mockResolvedValueOnce({pending:1,failed:0,queuedTables:[{table:"audit_logs",pending:1,failed:0}]});
  const coordinator=new SyncCoordinator({pushWorker:{reader:{connectionManager:{pool:{}},pendingSummary}}});
  coordinator.status.mirrorRecovery={state:"waiting",branchId:"A",table:"sales",
    code:"ELOCAL_UPLOAD_PENDING",uploads:{count:5}};
  coordinator.reportMirrorRecovery(coordinator.status.mirrorRecovery);
  expect(coordinator.snapshot().pendingUnavailable).toBe(true);
  expect(await coordinator.refresh("A")).toMatchObject({pending:3,mirrorRecovery:{uploads:{count:2}}});
  const snapshot=await coordinator.refresh("A");
  expect(snapshot).toMatchObject({pending:1,mirrorRecovery:{state:"waiting",uploads:{count:0}}});
  expect(nativeSyncSummary(snapshot,{enabled:true,connected:true}).label).toBe("Verification pending");
  expect(snapshot.lastVerifiedAt).toBeNull();
});

it("never clears an owner of uncertain scope using a branch-only summary",async()=>{
  const coordinator=new SyncCoordinator({});
  coordinator.status.mirrorRecovery={branchId:"A",table:"audit_logs",code:"ELOCAL_UPLOAD_PENDING",uploads:{count:1,unscoped:true}};
  coordinator.refreshRecoveryUploads("A",{queuedTables:[]});
  expect(coordinator.snapshot()).toMatchObject({pendingUnavailable:true,mirrorRecovery:{uploads:{count:1}}});
});

it("compares audit records by ID, rejects duplicate and foreign keys, and keeps values private",async()=>{
  const {inspectAuditPage}=require("../../../electron/sync/audit-proof.cjs");
  const table=loadRegistry().tables.find((t:{cloudTable:string})=>t.cloudTable==="audit_logs");
  const row={id:crypto.randomUUID(),store_id:"A",action_name:"original"};
  const request={input:vi.fn().mockReturnThis(),query:vi.fn(async()=>({recordset:[row]}))};
  const fields=new Set();
  const inspect=(rows:unknown[])=>inspectAuditPage({request:()=>request},"A",table,rows,vi.fn(),fields);
  await expect(inspect([row,row])).rejects.toMatchObject({code:"ESYNC_LOG_SCOPE"});
  await expect(inspect([{...row,store_id:"B"}])).rejects.toMatchObject({code:"ESYNC_LOG_SCOPE"});
  expect(request.query).not.toHaveBeenCalled();
  const missing={...row,id:crypto.randomUUID()};
  expect(await inspect([{...row,action_name:"new"},missing])).toEqual([missing]);
  expect([...fields]).toEqual(["action_name"]);
});

function setup(trigger="membership_tiers"){
  const calls:string[]=[];
  const request={input:vi.fn().mockReturnThis(),query:async()=>({recordset:["activity_events","audit_logs"].map(entity_type=>({entity_type}))})};
  const coordinator=new SyncCoordinator({});
  const gap=Object.assign(Error("Expired"),{code:"ECHANGEGAP",table:trigger});
  coordinator.rememberFailure(gap,{branchId:"A"},"push");
  coordinator.runPush=vi.fn(async()=>{calls.push("push");throw gap;});
  const lifecycle=new LocalDataLifecycle({registry:loadRegistry(),cloud:{},connectionManager:{pool:{request:()=>request}},syncCoordinator:coordinator});
  const run=()=>lifecycle.pushWithGapRecovery("A",7300);
  return {run,lifecycle,coordinator,calls};
}

it("finishes the independently routed root before a held audit and keeps the real hold",async()=>{
  const {run,lifecycle,calls,coordinator}=setup();
  lifecycle.recoverChangeTrackingGap=async(_b:string,_d:number,name:string)=>{
    calls.push(name);
    if(name==="audit_logs")throw Object.assign(Error("private"),{table:name,code:"ESYNC_GAP_REVIEW"});
    return {table:name,currentVersion:25,completed:1};
  };
  await expect(run()).rejects.toMatchObject({code:"ESYNC_GAP_REVIEW",table:"audit_logs"});
  expect(calls).toEqual(["push","membership_tiers","audit_logs","activity_events"]);
  expect(coordinator.status.recoveryRun).toMatchObject({verified:1,phase:"held",holds:[{table:"audit_logs"}]});
  expect(coordinator.status.lastError??"").not.toContain("membership_tiers");
});

it("rechecks an audit upload once before lengthy work, without starving other tables",async()=>{
  const {run,lifecycle,calls}=setup("audit_logs");
  const guard=vi.fn();
  lifecycle.recoverChangeTrackingGap=async(_b:string,_d:number,name:string)=>{
    calls.push(name);
    if(name==="audit_logs")throw Object.assign(Error("pending"),{table:name,code:"ELOCAL_UPLOAD_PENDING",recheckMirror:guard});
  };
  await expect(run()).rejects.toMatchObject({code:"ELOCAL_UPLOAD_PENDING"});
  expect(calls).toEqual(["push","audit_logs","push","audit_logs","activity_events"]);
  expect(guard).toHaveBeenCalledTimes(2);
});

it("stops a paused independent refresh and never dispatches a stale scope",async()=>{
  const {run,lifecycle,coordinator}=setup();
  coordinator.paused=true;
  lifecycle.recoverChangeTrackingGap=vi.fn();
  await expect(run()).rejects.toMatchObject({code:"ESYNC_PAUSED"});
  expect(lifecycle.recoverChangeTrackingGap).not.toHaveBeenCalled();
});
