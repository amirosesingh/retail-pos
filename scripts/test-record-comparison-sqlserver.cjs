"use strict";
// Isolated SQL Server only. Never open an operator profile or a hosted service.
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {createOwnedUpgradeFixture}=require("./lib/owned-upgrade-fixture.cjs");
const {loadRegistry}=require("../electron/db/schema-registry.cjs");
const {LegacyShiftRecoveryService}=require("../electron/sync/legacy-shift-recovery-service.cjs");
const {createComparisonReader}=require("../electron/sync/record-comparison.cjs");
async function run(){
  assert.deepEqual(process.argv.slice(2),["--run"]);
  const fixture=await createOwnedUpgradeFixture();
  try {
    await fixture.installCore();
    const registry=loadRegistry(), branchId="branch-test", terminalId=randomUUID();
    const cloud={captureSyncScope:()=>()=>{},bootstrapPage:async()=>({rows:[]})};
    const service=new LegacyShiftRecoveryService({
      connectionManager:fixture.manager,registry,cloud,evidenceStore:{},outbox:{},
      authority:{capture:()=>({branchId,assertCurrent:()=>{}})},
      readContext:()=>({branchId,terminalId,backendOriginHash:"a".repeat(64),profileKey:"fixture"}),
    });
    const read=createComparisonReader(service);
    let details=0,restricted=0;
    for(const table of registry.tables){
      const page=await read(table.cloudTable);
      if(page.restricted){restricted++;continue;}
      assert.ok(page.next);
      assert.equal((await read(table.cloudTable,page.next)).next,null);
      details++;
    }
    console.log("Scoped page queries compiled for",details,"tables,",restricted,"restricted routes");
    const snapshot=async()=> (await fixture.pool.request().input("branch",branchId).query(
      "SELECT CONVERT(varchar(26),CHANGE_TRACKING_CURRENT_VERSION()) AS version,"+
      "(SELECT COUNT_BIG(*) FROM dbo.sync_change_journal) AS journal,"+
      "(SELECT COUNT_BIG(*) FROM dbo.sync_checkpoints) AS positions,"+
      "(SELECT COUNT_BIG(*) FROM dbo.audit_logs WHERE store_id=@branch) AS total")).recordset[0];
    await fixture.pool.request().input("branch",branchId).query(
      "INSERT dbo.audit_logs(id,store_id,action_category,action_name,created_at) "+
      "SELECT TOP (51102) NEWID(),@branch,'fixture','sample',SYSDATETIMEOFFSET() FROM sys.all_objects a CROSS JOIN sys.all_objects b;"+
      "INSERT dbo.audit_logs(id,store_id,action_category,action_name,created_at) VALUES(NEWID(),'branch-other','fixture','foreign',SYSDATETIMEOFFSET());");
    const before=await snapshot();
    const rows=(await fixture.pool.request().input("branch",branchId)
      .query("SELECT TOP (51073) * FROM dbo.audit_logs WHERE store_id=@branch ORDER BY id")).recordset;
    rows[0].action_name="private alternative";
    rows.push({...rows[1],id:randomUUID()});
    cloud.bootstrapPage=async({cursor,limit,table,branchId:branch})=>{
      assert.equal(table,"audit_logs");assert.equal(branch,branchId);
      const start=Number(cursor??0),end=start+limit;
      return {rows:rows.slice(start,end),cursor:end<rows.length?String(end):null};
    };
    const start=Date.now();
    const kinds={both:0,cloud:0,pc:0};
    let cursor=null,calls=0;
    do {
      const page=await read("audit_logs",cursor);
      for(const item of page.items){
        kinds[item.side]++;
        assert(!JSON.stringify(item).includes("private"));
      }
      cursor=page.next;
      assert(++calls<=210);
    } while(cursor);
    assert.deepEqual(kinds,{both:1,cloud:1,pc:29});
    assert.deepEqual(await snapshot(),before);
    console.log("PASS two-way review of 51102 PC / 51074 simulated cloud logs. One differing, 29 PC-only, one cloud-only. No journal, checkpoint or CT change.",calls,"pages,",Date.now()-start,"ms");
  } finally {await fixture.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
