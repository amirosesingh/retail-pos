// Opt-in only. Two owned Windows LocalDB instances, one disposable Postgres
// service double. No installed profiles, network, user credentials or real data.
"use strict";
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {PGlite}=require("@electric-sql/pglite");
const {createLocal}=require("./lib/shift-protocol-integration-fixture.cjs");
const path=require("node:path");
const packaged=process.argv[3]==="--packaged";
const archive=path.join(path.dirname(process.execPath),"resources","app.asar");
if(packaged) {
  assert(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE==="1");
  assert.equal(path.dirname(process.execPath),path.resolve(__dirname,"../work/test-package/win-unpacked"));
  console.log("Using packaged sync workers in Electron",process.versions.electron);
}
const native=packaged?require("node:module").createRequire(path.join(archive,"scripts","test.cjs")):require;
// A source-tree driver can work even when packaging has omitted a transitive
// dependency. Open both disposable databases through the packaged adapter.
let packagedSql;
if(packaged) {
  for(const dependency of ["mssql/msnodesqlv8","msnodesqlv8"]) {
    assert(native.resolve(dependency).startsWith(archive+path.sep),dependency+" must come from the package");
  }
  const {ConnectionManager}=native("../electron/db/connection-manager.cjs");
  packagedSql=new ConnectionManager().sql();
}
const {CloudClient}=native("../electron/sync/cloud-client.cjs");
const {PullWorker}=native("../electron/sync/pull-worker.cjs");
const {PushWorker}=native("../electron/sync/push-worker.cjs");
const {ChangeReader}=native("../electron/sync/change-reader.cjs");
const {CheckpointRepository}=native("../electron/sync/checkpoints.cjs");
const {SyncCoordinator}=native("../electron/sync/coordinator.cjs");
const {LocalDataLifecycle}=native("../electron/jobs/lifecycle.cjs");
const {AggregateRepository}=native("../electron/db/repositories/aggregates.cjs");
const {readDays}=native("../electron/sync/daily-progress.cjs");
const {signatureRows}=native("../electron/sync/verifier.cjs");
const branchId="demo";
const name="uom_units";
const unit=i=>({id:randomUUID(),code:"T"+i,name:"Fixture "+i,sort:i,is_active:true,allow_decimal:false,row_version:1});
const sql=(till,text)=>till.manager.pool.request().query(text).then(r=>r.recordset);
async function main(){
  assert.deepEqual(process.argv.slice(2),packaged?["--run","--packaged"]:["--run"]);
  const db=new PGlite(),tills=[];
  try{
    await db.exec("CREATE TABLE receipts(id uuid primary key);CREATE TABLE entries(seq serial primary key,id uuid unique,body jsonb not null)");
    async function put(conn,row){
      await conn.query("INSERT INTO entries(id,body) values ($1,$2) ON CONFLICT(id) DO NOTHING",[row.id,JSON.stringify(row)]);
    }
    function bind(till,name="uom_units"){
      const {manager:connectionManager}=till;
      const registry={tables:till.registry.tables.filter(t=>t.cloudTable===name)};
      const reader=new ChangeReader(connectionManager,registry);
      const checkpoints=new CheckpointRepository(connectionManager);
      const cloud=new CloudClient({connectionManager,configStore:{get:()=>"https://fixture.invalid"},
        terminalStore:{read:()=>({tokenId:till.registration,locationId:till.location??branchId,
          deviceType:"pc",deviceUse:"operations",deviceBindingProof:till.bindingProof})}});
      cloud.pushAggregate=async({batchId,branchId:branch,operations})=>{
        assert.equal(branch,branchId);
        if(till.traffic)till.traffic.uploaded+=operations.reduce((n,op)=>n+op.rows.length,0);
        await db.transaction(async tx=>{
          const receipt=await tx.query("INSERT INTO receipts VALUES($1) ON CONFLICT DO NOTHING RETURNING id",[batchId]);
          if(receipt.rows.length)for(const op of operations){
            assert.equal(op.table,name);
            for(const row of op.rows)await put(tx,row);
          }
        });
        if(till.lost){till.lost=false;throw Object.assign(new Error("Lost acknowledgement"),{code:"ETIMEDOUT"});}
        return {ok:true,batch_id:batchId};
      };
      cloud.pushBatch=async({batchId,branchId,rows})=>cloud.pushAggregate({batchId,branchId,operations:[{table:name,rows}]});
      cloud.pullBatch=async({cursor,branchId:branch,limit})=>{
        assert.equal(branch,branchId);
        const result=await db.query("SELECT seq,body FROM entries WHERE seq>$1 ORDER BY seq LIMIT $2",[Number(cursor??0),limit]);
        if(till.traffic){till.traffic.polls++;till.traffic.downloaded+=result.rows.length;}
        const rows=result.rows.map(({seq,body})=>({cursor:seq,table_name:name,entity_id:JSON.stringify({id:body.id}),row_data:body,operation:"insert",tombstone:false}));
        return {rows,tombstones:[],cursor:rows.at(-1)?.cursor??cursor,count:rows.length,continuation:rows.length===limit};
      };
      cloud.bootstrapPage=async({cursor,branchId:branch,table,limit})=>{
        if(till.traffic)till.traffic.snapshots++;
        assert.equal(branch,branchId);assert.equal(table,name);
        if(cursor&&till.interrupt)throw Object.assign(new Error("Snapshot interrupted"),{code:"ECONNRESET"});
        till.pages.push(cursor);
        const result=await db.query("SELECT seq,body FROM entries WHERE seq>$1 ORDER BY seq LIMIT $2",[Number(cursor??0),limit+1]);
        return {rows:result.rows.slice(0,limit).map(x=>x.body),cursor:result.rows.length>limit?String(result.rows[limit-1].seq):null};
      };
      const options={registry,connectionManager,reader,cloud,checkpoints};
      const pushWorker=new PushWorker(options),pullWorker=new PullWorker(options);
      const syncCoordinator=new SyncCoordinator({pushWorker,pullWorker});
      const lifecycle=new LocalDataLifecycle({...options,syncCoordinator});
      return Object.assign(till,{reader,cloud,checkpoints,syncCoordinator,lifecycle,table:registry.tables[0],
        recover:()=>lifecycle.recoverChangeTrackingGap(branchId,90,name),
        sync:opts=>syncCoordinator.runNow({branchId,skipMembership:true,...opts}),
        days:()=>readDays(connectionManager.pool.request(),branchId)});
    }
    for(const slot of [1,2]){
      const till=await createLocal(branchId,{extraTables:[name,"authorization_log"],packagedSql});
      tills.push(till);
      Object.assign(till,{registration:randomUUID(),pages:[]});
      await till.manager.pool.request().batch("ALTER TABLE dbo.sync_change_journal ADD created_at datetimeoffset NOT NULL DEFAULT SYSDATETIMEOFFSET();");
      bind(till);
      const row=unit(slot);
      await till.insert(name,row);
      await till.manager.pool.request().input("entity",JSON.stringify({id:row.id})).input("branch",branchId)
        .input("created","2026-12-"+(10+slot)+"T23:59:00+08:00").query(`
          INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id,created_at)
            VALUES('uom_units',@entity,'insert',@branch,1,NEWID(),CONVERT(datetimeoffset,@created))`);
      assert.equal((await till.days()).rows[0].pending,1);
    }
    const [a,b]=tills;
    a.lost=true;
    const first=await a.sync({pushOnly:true});
    assert.equal(first.ok,false,first.error);assert.match(first.error,/Lost acknowledgement/);
    assert.equal((await a.days()).rows[0].pending,1);
    await a.restart();bind(a);
    const again=await a.sync({pushOnly:true});
    assert(again.ok,again.error);
    assert.equal((await a.days()).rows.length,0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM entries")).rows[0].n,1);
    const other=await b.sync({pushOnly:true});assert(other.ok,other.error);
    const recv=await a.sync({pullOnly:true});assert(recv.ok,recv.error);
    const before=await a.checkpoints.get(branchId,"__feed__","pull");
    assert(before.committed_cursor);
    await a.restart();bind(a);
    const replay=await a.sync({pullOnly:true});assert(replay.ok,replay.error);
    assert.deepEqual(await a.checkpoints.get(branchId,"__feed__","pull"),before);
    const rollback=b.checkpoints.commitFeedPage.bind(b.checkpoints);
    b.checkpoints.commitFeedPage=async(...args)=>{await rollback(...args);throw new Error("Simulated crash before commit");};
    const aborted=await b.sync({pullOnly:true});assert.equal(aborted.ok,false);
    assert.equal(await b.checkpoints.get(branchId,"__feed__","pull"),null);
    assert.equal((await sql(b,"SELECT * FROM dbo.uom_units")).length,1);
    await b.restart();bind(b);
    const savePage=b.checkpoints.commitFeedPage.bind(b.checkpoints);
    b.checkpoints.commitFeedPage=async(...args)=>{
      await savePage(...args);
      b.bindingProof="a".repeat(64);
    };
    const rotated=await b.sync({pullOnly:true});
    assert.equal(rotated.code,"ESYNC_REQUEST_CONTEXT_CHANGED");
    assert.equal(await b.checkpoints.get(branchId,"__feed__","pull"),null);
    assert.equal((await sql(b,"SELECT * FROM dbo.uom_units")).length,1);
    b.checkpoints.commitFeedPage=savePage;
    b.location="other";
    const foreign=await b.sync({pullOnly:true});
    assert.equal(foreign.code,"EACTIVATION_BINDING");
    assert.equal(await b.checkpoints.get(branchId,"__feed__","pull"),null);
    b.location=branchId;
    const pulled=await b.sync({pullOnly:true});assert(pulled.ok,pulled.error);
    assert.equal((await b.checkpoints.get(branchId,"__feed__","pull")).committed_cursor,before.committed_cursor);
    console.log("Upload acknowledgement loss, restart, proof rotation, branch refusal and download rollback passed.");
    await db.transaction(async tx=>{for(let i=3;i<=125;i++)await put(tx,unit(i));});
    for(const till of tills){
      await till.manager.pool.request().batch(`
        UPDATE dbo.sync_checkpoints SET change_tracking_version=1 WHERE entity_type='uom_units' AND direction='push';
        ALTER TABLE dbo.uom_units DISABLE CHANGE_TRACKING;
        ALTER TABLE dbo.uom_units ENABLE CHANGE_TRACKING;`);
      await assert.rejects(till.reader.changedIds(till.table,1),{code:"ECHANGEGAP"});
      assert.equal(await till.reader.mirrorsIdle([till.table],
        new Map([[name, {change_tracking_version:1}]])),false,"An expired cursor is never idle");
    }
    b.interrupt=true;
    await assert.rejects(b.recover(),/Snapshot interrupted/);
    assert.equal(Number((await b.checkpoints.get(branchId,name,"push")).change_tracking_version),1);
    assert.equal((await sql(b,"SELECT * FROM dbo.uom_units")).length,100);
    await b.restart();bind(b);b.pages=[];b.interrupt=false;
    assert.equal((await b.recover()).verified,true);
    // Postgres sequences can have gaps, including after conflict/no-op writes.
    const position=await db.query("SELECT seq FROM entries ORDER BY seq LIMIT 1 OFFSET 99");
    assert.equal(b.pages[0],String(position.rows[0].seq));
    const repaired=await a.lifecycle.pushWithGapRecovery(branchId,90);
    assert.deepEqual(repaired.recovered,[name]);
    const canonical=(await db.query("SELECT body FROM entries")).rows.map(r=>r.body);
    assert.equal(canonical.length,125);
    for(const till of tills){
      const local=await sql(till,"SELECT * FROM dbo.uom_units");
      assert.equal(local.length,125);
      assert.equal(signatureRows(till.table,local),signatureRows(till.table,canonical));
      assert.equal((await till.days()).rows.reduce((n,r)=>n+r.pending,0),0);
      assert.equal((await readDays(till.manager.pool.request(),"unrelated")).rows.length,0);
    }
    console.log("Two expired histories recovered, interrupted snapshot resumed at row 100, 125 matching records on each till.");
    const resetTraffic=till=>{till.traffic={uploaded:0,downloaded:0,polls:0,snapshots:0};};
    const tracked=async till=>(await till.manager.pool.request().input("after",till.startVersion)
      .query("DECLARE @v bigint=CONVERT(bigint,@after); SELECT COUNT_BIG(*) AS n FROM CHANGETABLE(CHANGES dbo.uom_units,@v) AS delta")).recordset[0].n;
    for(const till of tills){
      assert.equal((await till.sync()).ok,true);
      resetTraffic(till);
      till.startVersion=(await sql(till,"SELECT CONVERT(varchar(20),CHANGE_TRACKING_CURRENT_VERSION()) AS v"))[0].v;
      const changed=till.reader.changedIds.bind(till.reader);
      let reads=0;
      till.reader.changedIds=(...args)=>{reads++;return changed(...args);};
      for(let i=0;i<3;i++){
        const idle=await till.sync();
        assert.equal(idle.ok,true);
        assert.equal(idle.pushed,0);
      }
      assert.deepEqual(till.traffic,{uploaded:0,downloaded:0,polls:3,snapshots:0});
      assert.equal(Number(await tracked(till)),0);
      assert.equal(reads,0,"Idle polls must not replay individual table scans");
    }
    console.log("Three idle cycles on each PC. Six feed checks, zero uploads, downloads, snapshot pages and tracked business changes.");
    const added=unit(126);
    const writer=new AggregateRepository(a.manager,a.repository);
    const stored=await writer.commit("general",{operationId:randomUUID(),branchId,terminalId:a.registration,
      operations:[{kind:"upsert",table:name,rows:[added]}]});
    assert.equal(stored.ok,true,stored.error);
    assert.equal((await a.days()).rows[0].pending,1);
    for(const till of tills){
      resetTraffic(till);
      const received=await till.sync();
      assert.equal(received.ok,true,received.error);
      assert.equal(till.traffic.uploaded,till===a?1:0);
      assert.equal(till.traffic.downloaded,1);
      assert.equal(till.traffic.snapshots,0);
      assert.equal(Number(await tracked(till)),1);
      const actual=await sql(till,"SELECT * FROM dbo.uom_units");
      assert.equal(actual.length,126);
      assert.equal(signatureRows(till.table,actual),signatureRows(till.table,[...canonical,added]));
    }
    for(const till of tills){
      resetTraffic(till);
      assert.equal((await till.sync()).ok,true);
      assert.deepEqual(till.traffic,{uploaded:0,downloaded:0,polls:1,snapshots:0});
      assert.equal(Number(await tracked(till)),1);
    }
    console.log("One new record uploaded once, one feed result per PC, no change to the other 125 records and no repeat upload.");
    await a.manager.pool.request().batch(`
      UPDATE dbo.uom_units SET name=N'Retained' WHERE code=N'T1';
      UPDATE dbo.sync_change_journal SET acknowledged_at=NULL;
      UPDATE dbo.sync_checkpoints SET change_tracking_version=1 WHERE entity_type='uom_units' AND direction='push';`);
    await assert.rejects(a.recover(),{code:"ELOCAL_UPLOAD_PENDING"});
    await b.manager.pool.request().batch(`
      UPDATE dbo.uom_units SET name=N'Different' WHERE code=N'T1';
      UPDATE dbo.sync_checkpoints SET change_tracking_version=1 WHERE entity_type='uom_units' AND direction='push';`);
    await assert.rejects(b.recover(),{code:"ESYNC_GAP_REVIEW"});
    for(const till of tills)assert.equal(Number((await till.checkpoints.get(branchId,name,"push")).change_tracking_version),1);
    assert.equal((await sql(a,"SELECT name FROM dbo.uom_units WHERE code=N'T1'"))[0].name,"Retained");
    assert.equal((await sql(b,"SELECT name FROM dbo.uom_units WHERE code=N'T1'"))[0].name,"Different");
    console.log("Pending and same-count/different-content cases retained. Neither checkpoint advanced.");
    // Keep the earlier fixture's pending row on a different branch while
    // testing that an unrelated branch's journal is never uploaded here.
    await a.manager.pool.request().query("UPDATE dbo.sync_change_journal SET branch_id='other-test-branch' WHERE entity_type='uom_units' AND acknowledged_at IS NULL");
    // A separate scoped snapshot on the same two disposable SQL instances.
    await db.exec("ALTER TABLE entries RENAME TO units; CREATE TABLE entries(seq serial primary key,id uuid unique,body jsonb not null)");
    const audit="authorization_log";
    for(const till of tills){
      bind(till,audit);
      resetTraffic(till);
      await till.checkpoints.save(branchId,audit,"push",{change_tracking_version:1});
      await till.manager.pool.request().batch(`
        ALTER TABLE dbo.authorization_log DISABLE CHANGE_TRACKING;
        ALTER TABLE dbo.authorization_log ENABLE CHANGE_TRACKING;`);
      await assert.rejects(till.reader.changedIds(till.table,1),{code:"ECHANGEGAP"});
    }
    const queueApproval=async(till,unassigned=false)=>{
      const id=randomUUID();
      await till.insert(audit,{id,action_key:"discount_over_limit",mode_used:"pin",store_id:branchId,
        terminal_id:till.registration,outcome:"approved",detail:{test:true},created_at:"2026-12-19T12:52:11.000Z"});
      await till.manager.pool.request().input("id",unassigned?null:id).input("key",JSON.stringify({id})).input("branch",branchId)
        .query(`INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id)
          VALUES('authorization_log',@key,'insert',@branch,1,TRY_CONVERT(uniqueidentifier,@id))`);
    };
    const page=a.cloud.bootstrapPage;
    let inserted=false;
    a.cloud.bootstrapPage=async input=>{
      const result=await page(input);
      if(!inserted){inserted=true;await queueApproval(a);}
      return result;
    };
    assert.equal((await a.sync({pushOnly:true})).code,"ECHANGEGAP");
    const resumed=await a.lifecycle.pushWithGapRecovery(branchId,90);
    assert.deepEqual(resumed.recovered,[audit]);
    assert.equal(a.syncCoordinator.snapshot().lastError,null);
    assert.equal(a.syncCoordinator.snapshot().mirrorRecovery.state,"restored");
    assert.equal(a.traffic.uploaded,1);
    assert.equal((await db.query("SELECT * FROM entries")).rows.length,1);
    assert.equal((await sql(a,"SELECT * FROM dbo.sync_change_journal WHERE entity_type='authorization_log' AND acknowledged_at IS NULL")).length,0);
    assert.ok((await sql(a,"SELECT * FROM dbo.sync_change_journal WHERE entity_type='uom_units' AND acknowledged_at IS NULL AND last_error IS NULL")).length>0);
    assert.equal((await b.recover()).verified,true);
    for(const till of tills)assert.equal((await sql(till,"SELECT id FROM dbo.authorization_log")).length,1);
    console.log("An approval committed during download was uploaded once and verified on two tills. Other queued work stayed untouched.");
    await queueApproval(b,true);
    resetTraffic(b);
    await b.checkpoints.save(branchId,audit,"push",{change_tracking_version:1});
    await assert.rejects(b.lifecycle.pushWithGapRecovery(branchId,90),{code:"ELOCAL_UPLOAD_PENDING",table:audit});
    const held=b.syncCoordinator.snapshot().mirrorRecovery;
    assert.equal(held.state,"waiting");assert.equal(held.uploads.review,true);assert.equal(held.uploads.count,1);
    assert.equal(b.traffic.snapshots,0);
    assert.equal(Number((await b.checkpoints.get(branchId,audit,"push")).change_tracking_version),1);
    assert.equal((await sql(b,"SELECT * FROM dbo.sync_change_journal WHERE entity_type='authorization_log' AND acknowledged_at IS NULL")).length,1);
    console.log("Unattributed approval retained for review without snapshot download, journal acknowledgement or cursor advance.");
  }finally{
    await Promise.all(tills.map(till=>till.close()));
    await db.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
