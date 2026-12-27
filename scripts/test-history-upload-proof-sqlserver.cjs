"use strict";
// Opt-in: fresh Windows LocalDB tills and an in-memory authenticated-reader
// fixture. No operator database, domain, registration or saved key is read.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createLocal } = require("./lib/shift-protocol-integration-fixture.cjs");
const { JobManager } = require("../electron/jobs/manager.cjs");
const { JobRepository } = require("../electron/jobs/repository.cjs");
const { CheckpointRepository } = require("../electron/sync/checkpoints.cjs");
const { ChangeReader } = require("../electron/sync/change-reader.cjs");
const { PushWorker } = require("../electron/sync/push-worker.cjs");
const { SyncCoordinator } = require("../electron/sync/coordinator.cjs");
const { LocalDataLifecycle } = require("../electron/jobs/lifecycle.cjs");
const { PROJECTION } = require("../electron/sync/history-index-protocol.cjs");
const id = i => "aaaaaaaa-aaaa-4aaa-8aaa-"+String(i).padStart(12,"0");
const branch = id(300), registry = require("../electron/db/schema-registry.cjs").loadRegistry();
const table = registry.tables.find(t=>t.cloudTable==="change_history");
const remote = new Map(Array.from({length:23},(_,i)=>[id(i),{
  id:id(i),organization_id:"default",scope_type:"BRANCH",scope_id:branch,entity_id:String(i),entity_type:"fixture",
  action:"insert",old_value_json:null,new_value_json:'{"amount":9007199254740993.125}',revision:"9007199254740993",
  changed_by:null,source_application:"fixture",device_id:null,terminal_id:null,server_timestamp:"2026-12-01T01:02:03.1234560Z"
}]));
function bind(till,terminal) {
  const cm=till.manager, jobs=new JobRepository(cm), checkpoints=new CheckpointRepository(cm);
  const base={projection:PROJECTION,policy:"branch-history-v1",history_scope:"branch",organization_id:"default",
    branch_id:branch,terminal_id:terminal,keep_commerce:false};
  const calls=[];
  const cloud={
    token:"a", terminalId:()=>terminal, backendUrl:()=>"https://fixture.invalid",
    terminalStore:{read:()=>({tokenId:terminal,locationId:branch,deviceUse:"operations",deviceType:"pc"})},
    requestContext:()=>({pool:cm.pool,fingerprint:cloud.token.repeat(64)}),
    historyIndex:async({action,afterId,upperId})=>{
      const upper=action==="begin"?[...remote.keys()].at(-1):upperId;
      const ids=[...remote.keys()].filter(k=>k<=upper && (!afterId||k>afterId));
      return {...base,protocol:"history-index-v2",action,upper_id:upper,after_id:afterId??null,
        ids:action==="finish"?[]:ids,complete:true,next_id:null,range_count:action==="finish"?String(ids.length):null};
    },
    historyMissingRows:async({ids})=>{
      calls.push(ids);
      await cloud.beforeRows?.();
      return {...base,protocol:"history-rows-v2",requested_ids:ids,remaining_ids:[],rows:ids.map(i=>remote.get(i))};
    },
    pushBatch:async()=>assert.fail("Unexpected upload"),pushAggregate:async()=>assert.fail("Unexpected aggregate")
  };
  const onlyHistory={tables:[table]},reader=new ChangeReader(cm,onlyHistory);
  const syncCoordinator=new SyncCoordinator({pushWorker:new PushWorker({registry:onlyHistory,connectionManager:cm,reader,cloud,checkpoints})});
  const lifecycle=new LocalDataLifecycle({connectionManager:cm,jobRepository:jobs,jobManager:new JobManager(jobs),registry,cloud,reader,checkpoints,syncCoordinator});
  return {cloud,calls,checkpoints,step:()=>lifecycle.historyStep(branch),final:()=>syncCoordinator.runFinal({branchId:branch}),
    position:async()=>Number((await checkpoints.get(branch,"change_history","push")).change_tracking_version)};
}
async function setup(till,terminal){
  const cm=till.manager, full=readFileSync("database/sqlserver/schema.sql","utf8");
  const start=full.indexOf("IF OBJECT_ID(N'dbo.pos_jobs'"),end=full.indexOf("IF OBJECT_ID(N'dbo.sync_checkpoints'",start);
  assert(start>=0 && end>start);
  await cm.pool.request().batch(full.slice(start,end));
  await cm.pool.request().batch(`CREATE TABLE dbo.change_history(${table.columns.map(c=>"["+c.sqlServerColumn+"] "+c.sqlServerType+(c.nullable?" NULL":" NOT NULL")).join(",")}, PRIMARY KEY(id));
    ALTER TABLE dbo.change_history ENABLE CHANGE_TRACKING;`);
  const h=bind(till,terminal);
  for(let i=0;i<8;i++) await h.step();
  await h.checkpoints.save(branch,"change_history","push",{change_tracking_version:1,committed_cursor:"keep"});
  await cm.pool.request().batch("ALTER TABLE dbo.change_history DISABLE CHANGE_TRACKING; ALTER TABLE dbo.change_history ENABLE CHANGE_TRACKING;");
  assert.equal((await h.final()).code,"EHISTORY_UPLOAD_REVIEW");
  return h;
}
async function main(){
  assert.deepEqual(process.argv.slice(2),["--run"]);
  const tills=[];
  try{
    for(let i=0;i<2;i++)tills.push(await createLocal(branch));
    let a=await setup(tills[0],id(100));
    const b=await setup(tills[1],id(101));
    assert.equal((await a.step()).pending,true);
    assert.equal(await a.position(),1);
    await tills[0].restart();
    a=bind(tills[0],id(100));
    assert.equal((await a.final()).code,"EHISTORY_UPLOAD_REVIEW");
    await a.step();
    assert.equal(a.calls[0][0],id(10));
    const advance=a.checkpoints.advanceRecovery.bind(a.checkpoints);
    a.checkpoints.advanceRecovery=async(...args)=>{await advance(...args);throw Error("interrupted commit")};
    await assert.rejects(a.step(),/interrupted commit/);
    assert.equal(await a.position(),1);
    a.checkpoints.advanceRecovery=advance;
    assert.equal((await a.step()).historyUploadVerified,true);
    assert((await a.position())>1);
    assert.equal((await a.final()).ok,true);
    assert.equal((await a.checkpoints.get(branch,"change_history","push")).committed_cursor,"keep");
    console.log("PASS expired upload verified after restart and rollback, same stored cursor, no echo");
    const first=remote.get(id(0));
    remote.set(first.id,{...first,revision:"9007199254740992"});
    assert.equal((await b.step()).error_code,"EHISTORY_UPLOAD_REVIEW");
    remote.set(first.id,{...first,scope_id:id(999)});
    await assert.rejects(b.step(),{code:"EHISTORY_INDEX_PROTOCOL"});
    remote.set(first.id,first);
    b.cloud.beforeRows=async()=>{b.cloud.token="b"};
    await assert.rejects(b.step(),{code:"ESYNC_REQUEST_CONTEXT_CHANGED"});
    b.cloud.token="a";
    b.cloud.beforeRows=async()=>{throw Object.assign(Error("offline"),{code:"ECONNRESET"})};
    await assert.rejects(b.step(),{code:"ECONNRESET"});
    b.cloud.beforeRows=null;
    await b.step();await b.step();
    const cm=tills[1].manager;
    b.cloud.beforeRows=async()=>cm.pool.request().input("branch",branch).query(
      "INSERT dbo.sync_change_journal(entity_type,entity_id,branch_id,operation,entity_version) VALUES(N'change_history',N'unknown',@branch,N'delete',1)");
    assert.equal((await b.step()).error_code,"EHISTORY_UPLOAD_REVIEW");
    assert.equal(await b.position(),1);
    const journal=await cm.pool.request().query("SELECT * FROM dbo.sync_change_journal WHERE acknowledged_at IS NULL");
    assert.equal(journal.recordset.length,1);
    console.log("PASS mismatch, foreign scope, registration change, offline interruption and racing deletion all retain the hold");
    for(const till of tills){
      const rows=(await till.manager.pool.request().query("SELECT id,CONVERT(varchar(30),revision) rev,new_value FROM dbo.change_history")).recordset;
      assert.equal(rows.length,23);
      assert(rows.every(r=>r.rev===first.revision && r.new_value===first.new_value_json));
    }
    console.log("PASS 23 exact records retained on each of two isolated Windows tills");
  }finally{for(const till of tills)await till.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
