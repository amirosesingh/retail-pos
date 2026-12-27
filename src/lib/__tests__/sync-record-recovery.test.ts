import { createRequire } from "node:module";
import { expect, it } from "vitest";
const require = createRequire(import.meta.url);
const { tables } = require("../../../electron/db/schema-registry.cjs").loadRegistry();
const { canonicalRow } = require("../../../electron/sync/verifier.cjs");
const { difference } = require("../../../electron/sync/recovery-transitions.cjs");

it.each([["authorization_requests","requested_amount"],["authorization_requests","approved_amount"],["activity_events","amount"]])(
  "compares %s.%s at SQL scale without rounding to money", (name, field) => {
    const table = tables.find((t: {cloudTable:string}) => t.cloudTable === name);
    const row = (value:unknown) => ({ [field]:value });
    const value = (n:unknown) => canonicalRow(table,row(n));
    expect(difference(table,row("0.300000000000"),row(0.1+0.2))).toEqual([]);
    expect(value("-0.00000000000050")).toEqual(value("-1e-12"));
    expect(value(0)).toEqual(value("4.99e-13"));
    expect(value(0)).not.toEqual(value(null));
    expect(value(0)).not.toEqual(value("5e-13"));
    expect(value(0.3)).not.toEqual(value("0.300000000001"));
    expect(value("12345678901234567.000000000001")).not.toEqual(value("12345678901234567.000000000002"));
  });

it("blocks sign-in against a closed or foreign shift, with offline scope still enforced", async()=>{
  const {verifyOnline}=require("../../../electron/db/shift-session-guard.cjs");
  const {TABLES}=require("../../../electron/sync/shift-gap-recovery.cjs");
  const id=crypto.randomUUID(), branchId="A";
  let revoked=false;
  const parent={id,store_id:branchId,status:"OPEN",state:"ACTIVE",closed_at:null as string|null};
  const cloud={
    captureSyncScope:()=>()=>{if(revoked)throw Error("revoked");},
    shiftGraph:async()=>({ok:true,shiftId:id,branchId,shiftGraphVersion:1,graphToken:null,closedAtRaw:null,
      tables:TABLES.map((table:string)=>({table,rows:table==="shifts"?[parent]:[]}))}),
  };
  const fence=await verifyOnline(cloud,branchId,id);
  fence();
  parent.store_id="B";
  await expect(verifyOnline(cloud,branchId,id)).rejects.toMatchObject({code:"SYNC_BRANCH_FORBIDDEN"});
  parent.store_id="A";
  parent.state="CLOSING";
  await expect(verifyOnline(cloud,branchId,id)).rejects.toMatchObject({code:"ESHIFT_SESSION_CLOSED"});
  parent.state="CLOSED";parent.status="CLOSED";parent.closed_at=new Date().toISOString();
  await expect(verifyOnline(cloud,branchId,id)).rejects.toThrow();
  const denied={...cloud,shiftGraph:async()=>{throw Object.assign(Error("denied"),{status:403,code:"ETIMEDOUT"});}};
  await expect(verifyOnline(denied,branchId,id)).rejects.toThrow("denied");
  const absent={...cloud,shiftGraph:async()=>{throw Object.assign(Error("SYNC_SHIFT_GRAPH_MISSING"),{status:400,code:"P0001"});}};
  await expect(verifyOnline(absent,branchId,id,true,false)).rejects.toThrow("SYNC_SHIFT_GRAPH_MISSING");
  (await verifyOnline(absent,branchId,id,true,true))();
  await expect(verifyOnline(denied,branchId,id,true,true)).rejects.toThrow("denied");
  await expect(verifyOnline(cloud,branchId,id,true,true)).rejects.toThrow();
  const offline=await verifyOnline(denied,branchId,id,false);
  revoked=true;
  expect(offline).toThrow("revoked");
  expect(fence).toThrow("revoked");
});

it("refuses direct amount reads for non-admin or foreign IPC senders",async()=>{
  const {CHANNELS,installLegacyShiftRecoveryIpc}=require("../../../electron/sync/legacy-shift-recovery-ipc.cjs");
  const handlers=new Map();
  const session={identity:()=>({source:"pos",level:"cashier"})};
  installLegacyShiftRecoveryIpc({ipcMain:{handle:(name:string,fn:unknown)=>handlers.set(name,fn)},session,
    service:{capture:()=>{throw Error("must not read");}},isPosSender:(sender:boolean)=>sender});
  const input={amountTable:"authorization_requests"};
  expect(await handlers.get(CHANNELS.list)(true,input)).toMatchObject({ok:false,code:"PERMISSION_DENIED"});
  session.identity=()=>({source:"pos",level:"admin"});
  expect(await handlers.get(CHANNELS.list)(false,input)).toMatchObject({ok:false,code:"PERMISSION_DENIED"});
});
