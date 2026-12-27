import { expect, it } from "vitest";
import { comparisonList } from "@/platforms/windows/components/recovery-problems";
const {CHANNELS,installLegacyShiftRecoveryIpc}=require("../../../electron/sync/legacy-shift-recovery-ipc.cjs");
const registry=require("../../../electron/db/schema-registry.cjs").loadRegistry();
const id=crypto.randomUUID();
type Row=Record<string,unknown>;
const saved={id,store_id:"A",created_at:"2026-12-27T02:14:00Z",variance_total:"1.00",message:"secret-local"};
function harness(){
  const session={identity:()=>({source:"pos",level:"admin"}),touch:()=>{}};
  let epoch=0,allowed=true;
  const pages:{rows:Row[];cursor?:string}[]=[];
  const locals:Row[][]=[];
  const statements:string[]=[];
  const handlers=new Map();
  const service={
    registry,
    capture:(admin:boolean)=>{expect(admin).toBe(true);return {context:{branchId:"A",terminalId:"t"},approval:{branchId:"A"},epoch};},
    assertCurrent:(c:{epoch:number})=>{if(c.epoch!==epoch)throw Error("stale");},
    atomic:async (_:unknown,read:CallableFunction)=>read({},{branchId:"A",terminalId:"t"}),
    query:async (_:unknown,sql:string,params:Row)=>{
      statements.push(sql);expect(sql).toMatch(/^SELECT /);expect(params.branch).toBe("A");
      return {recordset:locals.shift()??[]};
    },
    cloud:{captureSyncScope:()=>()=>{},bootstrapPage:async (input:Row)=>{
      expect(input.branchId).toBe("A");return pages.shift();
    }},
  };
  installLegacyShiftRecoveryIpc({ipcMain:{handle:(s:string,f:unknown)=>handlers.set(s,f)},service,session,
    isPosSender:(v:boolean)=>v,canCompareRecords:()=>allowed});
  const call=(value:Row,sender=true)=>handlers.get(CHANNELS.list)(sender,value);
  const read=(cursor:string|null=null,recordTable="shift_variance_alerts")=>call({recordTable,cursor});
  return {service,call,read,session,pages,locals,statements,revoke:()=>epoch++,deny:()=>{allowed=false;}};
}
it("keeps holds, linked tables and equal-count conflicts available exactly once",()=>{
  const list=comparisonList([{table:"sales",local:"1",cloud:"5"}],
    [{table:"shifts",reason:"Missing alert",code:"review",waiting:["drawer_events","sales"]}],["sales","pin_attempts"]);
  expect(list.map(t=>t.table)).toEqual(["shifts","sales","pin_attempts","drawer_events"]);
  expect(list[1]).toMatchObject({local:"1",cloud:"5"});
  expect(list[3].reason).toContain("Shifts");
});
it("compares a matched alert, excludes matches and separates both one-sided cases",async()=>{
  const f=harness(), same={...saved,id:crypto.randomUUID()}, pc={...saved,id:crypto.randomUUID()};
  f.pages.push({rows:[{...saved,message:"secret-remote",variance_total:2},same,{...saved,id:crypto.randomUUID()}]});
  f.locals.push([{...saved,id:id.toUpperCase()},same],[saved,same,pc]);
  const first=await f.read();
  expect(first).toMatchObject({ok:true,phase:"cloud",items:[{side:"both"},{side:"cloud"}]});
  expect(first.items[0].differences).toContainEqual({field:"variance_total",pc:"1.00",cloud:"2"});
  expect(first.items[0].differences).toContainEqual({field:"message"});
  expect(JSON.stringify(first)).not.toContain("secret-");
  expect(JSON.stringify(first)).not.toContain(id);
  const last=await f.read(first.next);
  expect(last).toMatchObject({ok:true,phase:"pc",items:[{side:"pc"}],next:null});
  expect(f.statements.every(sql=>sql.includes("store_id")&&sql.includes("@branch"))).toBe(true);
  expect((await f.read(first.next)).ok).toBe(false);
});
it("keeps percentage units and rejects a changed secondary branch",async()=>{
  const f=harness(), amount={id,store_id:"A",value_unit:"percent",approved_amount:15};
  f.pages.push({rows:[{...amount,approved_amount:20}]},{rows:[{...saved,branch_id:"B"}]});
  f.locals.push([amount]);
  const first=await f.read(null,"authorization_requests");
  expect(first.items[0].differences).toContainEqual({field:"approved_amount",pc:"15%",cloud:"20%"});
  expect((await f.read(null,"activity_events")).ok).toBe(false);
  expect(f.statements).toHaveLength(1);
});
it("pages a long audit, masks free text and never returns a cloud cursor",async()=>{
  const f=harness();
  const page=Array.from({length:500},()=>({id:crypto.randomUUID(),store_id:"A",details:{note:"private"}}));
  f.pages.push({rows:page,cursor:"remote-private"},{rows:[{...saved,details:{note:"redacted"}}]});
  f.locals.push(page.map(row=>({...row,details:JSON.stringify(row.details)})),[{...saved,details:'{"note":"private"}'}],page,[saved]);
  const step=(cursor:string|null)=>f.read(cursor,"audit_logs");
  const first=await step(null);
  expect(first.items).toEqual([]);
  expect(first.next).not.toContain("remote-private");
  const second=await step(first.next);
  expect(second.items[0].differences).toEqual([{field:"details"}]);
  const third=await step(second.next);
  expect(third).toMatchObject({phase:"pc",checked:500,items:[]});
  expect(await step(third.next)).toMatchObject({next:null,items:[]});
});
it("does not leak foreign data, accept a forged scope, repeat a key or continue a stale review",async()=>{
  const f=harness();
  expect((await f.call({recordTable:"audit_logs",branchId:"B"})).ok).toBe(false);
  expect((await f.read(null,"products]")).ok).toBe(false);
  f.pages.push({rows:[{...saved,store_id:"B"}]},{rows:[saved,saved]},{rows:[saved],cursor:"a"});
  expect((await f.read()).ok).toBe(false);
  expect((await f.read()).ok).toBe(false);
  expect(f.statements).toEqual([]);
  const first=await f.read();
  expect(first.ok).toBe(true);
  expect((await f.read(first.next,"audit_logs")).ok).toBe(false);
  f.revoke();
  expect((await f.read(first.next)).ok).toBe(false);
  f.service.cloud.bootstrapPage=async()=>{f.revoke();return {rows:[saved]};};
  expect((await f.read()).ok).toBe(false);
  expect(f.statements.length).toBe(1);
});
it("denies a non-POS sender, non-admin and management device",async()=>{
  const f=harness();
  expect((await f.call({recordTable:"sales"},false)).ok).toBe(false);
  f.session.identity=()=>({source:"pos",level:"cashier"});
  expect((await f.read()).ok).toBe(false);
  f.session.identity=()=>({source:"pos",level:"admin"});
  f.deny();
  expect((await f.read()).ok).toBe(false);
  expect(f.statements).toEqual([]);
});
it("classifies every registry entry, never reading restricted rows",async()=>{
  const f=harness();
  const restricted:string[]=[];
  for(const table of registry.tables){
    f.pages.length=0;f.pages.push({rows:[]});
    const result=await f.read(null,table.cloudTable);
    expect(result.ok,table.cloudTable).toBe(true);
    if(result.restricted){
      restricted.push(table.cloudTable);
      expect(f.pages.length).toBe(1);
    }else expect((await f.read(result.next,table.cloudTable)).next).toBeNull();
  }
  expect(restricted).toEqual(expect.arrayContaining(["pin_attempts","terminal_tokens","secure_settings","members","app_users","terminal_recovery_secrets","change_history","shifts"]));
  expect(restricted.length+f.statements.length/2).toBe(70);
});
