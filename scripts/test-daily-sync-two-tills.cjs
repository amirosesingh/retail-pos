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
    function bind(till,name="uom_units",others=[]){
      const {manager:connectionManager}=till;
      const registry={tables:till.registry.tables.filter(t=>t.cloudTable===name||others.includes(t.cloudTable))};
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
      const till=await createLocal(branchId,{extraTables:[name,"authorization_log","audit_logs","system_audit_logs","authorization_requests","shift_sessions","drawer_events"],packagedSql});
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
    const {inBackground}=native("../electron/sync/expiry-plan.cjs");
    resetTraffic(b);
    await assert.rejects(inBackground(()=>b.recover()),{code:"ESYNC_GAP_REVIEW"});
    assert.equal(b.traffic.snapshots,0);
    assert.equal(Number((await b.checkpoints.get(branchId,name,"push")).change_tracking_version),1);
    await assert.rejects(b.recover(),{code:"ESYNC_GAP_REVIEW"});
    assert(b.traffic.snapshots>0);
    resetTraffic(b);
    await b.manager.pool.request().query("UPDATE dbo.uom_units SET name=N'Different again' WHERE code=N'T1'");
    await assert.rejects(inBackground(()=>b.recover()),{code:"ESYNC_GAP_REVIEW"});
    assert(b.traffic.snapshots>0);
    assert.equal(Number((await b.checkpoints.get(branchId,name,"push")).change_tracking_version),1);
    console.log("Unchanged conflict made zero snapshot reads. Manual recheck and local change both ran fresh verification.");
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
    await db.exec("ALTER TABLE entries RENAME TO approvals; CREATE TABLE entries(seq serial primary key,id uuid unique,body jsonb not null)");
    const entry=i=>({id:randomUUID(),user_name:"Fixture",action_category:"Test",action_name:"Example "+i,
      target_module:"Test",details:{fixture:i},created_at:"2021-12-03T10:20:30.000Z",store_id:branchId});
    await db.transaction(async tx=>{for(let i=1;i<=121;i++)await put(tx,entry(i));});
    const bindAudit=till=>{
      bind(till,"audit_logs");
      const snapshot=till.cloud.bootstrapPage;
      till.cloud.bootstrapPage=async input=>{
        // The hosted reader filters older events on legacy 90-day profiles.
        if(input.historyDays<7300)return {rows:[],cursor:null};
        if(input.limit>100)throw Object.assign(new Error("Large JSON page"),{code:"EOVERSIZED"});
        return snapshot(input);
      };
    };
    for(const till of tills){
      bindAudit(till);resetTraffic(till);till.pages=[];
      await till.checkpoints.save(branchId,"audit_logs","push",{change_tracking_version:1});
      await till.manager.pool.request().batch("ALTER TABLE dbo.audit_logs DISABLE CHANGE_TRACKING; ALTER TABLE dbo.audit_logs ENABLE CHANGE_TRACKING;");
      await assert.rejects(till.reader.changedIds(till.table,1),{code:"ECHANGEGAP"});
    }
    const wrong=entry(122),readA=a.cloud.bootstrapPage;
    a.cloud.bootstrapPage=async()=>({rows:[{...wrong,store_id:"another"}],cursor:null});
    await assert.rejects(a.recover(),{code:"ESYNC_LOG_SCOPE"});
    assert.equal((await sql(a,"SELECT id FROM dbo.audit_logs")).length,0);
    assert.equal(Number((await a.checkpoints.get(branchId,"audit_logs","push")).change_tracking_version),1);
    a.cloud.bootstrapPage=readA;
    a.interrupt=true;
    await assert.rejects(a.recover(),/Snapshot interrupted/);
    assert.equal((await sql(a,"SELECT id FROM dbo.audit_logs")).length,100);
    await a.restart();bindAudit(a);a.interrupt=false;a.pages=[];
    await a.lifecycle.pushWithGapRecovery(branchId,90);
    assert.equal(a.pages[0],"100");
    // A normal audit committed immediately AFTER journal drain used to
    // hold the whole recovery until the next cycle, even on a clean queue.
    // The fixture swaps tables between domains. The simulated feed still
    // has to issue new positions beyond the till's existing units cursor.
    const feed=await a.checkpoints.get(branchId,"__feed__","pull");
    await db.query("SELECT setval(pg_get_serial_sequence('entries','seq'), $1)",[Math.max(121,Number(feed.committed_cursor))]);
    const pendingAudit=entry(122),drain=b.syncCoordinator.runPush.bind(b.syncCoordinator);
    let arrived=false;
    b.syncCoordinator.runPush=async options=>{
      try{return await drain(options);}catch(error){
        if(!arrived && error.code==="ECHANGEGAP"){
          arrived=true;
          await b.insert("audit_logs",pendingAudit);
          await b.manager.pool.request().input("key",JSON.stringify({id:pendingAudit.id})).input("branch",branchId)
            .query("INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id) VALUES('audit_logs',@key,'insert',@branch,1,NEWID())");
        }
        throw error;
      }
    };
    await b.lifecycle.pushWithGapRecovery(branchId,90);
    assert.equal(arrived,true);
    assert.equal(b.traffic.uploaded,1);
    assert.equal((await sql(b,"SELECT id FROM dbo.audit_logs")).length,122);
    b.syncCoordinator.runPush=drain;
    assert.equal((await a.sync({})).ok,true);
    const expected=(await db.query("SELECT body FROM entries")).rows.map(row=>row.body);
    for(const till of tills){
      const logs=await sql(till,"SELECT * FROM dbo.audit_logs");
      assert.equal(logs.length,122);
      assert.equal(signatureRows(till.table,logs),signatureRows(till.table,expected));
      resetTraffic(till);
      assert.equal((await till.sync({pushOnly:true})).ok,true);
      assert.equal(till.traffic.uploaded,0);assert.equal(till.traffic.snapshots,0);
    }
    console.log("Two full audit histories verified after expiry, foreign row refusal, interrupted download, restart and idle retry.");
    // Lose the verification response AFTER the last durable application page.
    // An intact snapshot only needs a new proof, even after a process restart.
    for(const till of tills){
      bind(till,"audit_logs");
      await till.checkpoints.save(branchId,"audit_logs","push",{change_tracking_version:1});
      await till.manager.pool.request().batch("ALTER TABLE dbo.audit_logs DISABLE CHANGE_TRACKING; ALTER TABLE dbo.audit_logs ENABLE CHANGE_TRACKING;");
      const original=till.cloud.bootstrapPage;
      till.cloud.bootstrapPage=async input=>{
        if(input.limit===500)throw Object.assign(Error("Proof interrupted"),{code:"ECONNRESET"});
        return original(input);
      };
      await assert.rejects(till.recover(),/Proof interrupted/);
      assert.equal(Number((await till.checkpoints.get(branchId,"audit_logs","push")).change_tracking_version),1);
      await till.restart();bind(till,"audit_logs");
      const read=till.cloud.bootstrapPage,requests=[];
      till.cloud.bootstrapPage=input=>{requests.push(input.limit);return read(input);};
      assert.equal((await till.recover()).verified,true);
      assert.deepEqual(requests,[500],"A completed audit download should resume at verification");
      assert.equal(signatureRows(till.table,await sql(till,"SELECT * FROM dbo.audit_logs")),signatureRows(till.table,expected));
    }
    console.log("Both tills verified the durable audit snapshot after restart without downloading the application pages twice.");
    // Real race: after download, an ordinary audit lands during the proof.
    // Nothing may advance until the normal uploader confirms it. A fresh
    // verification is still required even when the counts already match.
    const duringProof=entry(124);
    bind(a,"audit_logs");resetTraffic(a);
    await a.checkpoints.save(branchId,"audit_logs","push",{change_tracking_version:1});
    await a.manager.pool.request().batch("ALTER TABLE dbo.audit_logs DISABLE CHANGE_TRACKING; ALTER TABLE dbo.audit_logs ENABLE CHANGE_TRACKING;");
    const proofRead=a.cloud.bootstrapPage;
    let queued=false;
    a.cloud.bootstrapPage=async input=>{
      if(input.limit===500 && !queued){
        queued=true;
        await a.insert("audit_logs",duringProof);
        await a.manager.pool.request().input("key",JSON.stringify({id:duringProof.id})).input("branch",branchId)
          .query("INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id) VALUES('audit_logs',@key,'insert',@branch,1,NEWID())");
      }
      return proofRead(input);
    };
    await assert.rejects(a.recover(),{code:"ELOCAL_UPLOAD_PENDING"});
    assert.equal(Number((await a.checkpoints.get(branchId,"audit_logs","push")).change_tracking_version),1);
    assert.equal((await sql(a,"SELECT * FROM dbo.sync_change_journal WHERE entity_type='audit_logs' AND acknowledged_at IS NULL")).length,1);
    resetTraffic(a);
    await a.lifecycle.pushWithGapRecovery(branchId,90);
    assert.equal(a.traffic.uploaded,1);assert.equal(a.traffic.snapshots,1);
    expected.push(duringProof);
    assert.equal(signatureRows(a.table,(await db.query("SELECT body FROM entries")).rows.map(row=>row.body)),signatureRows(a.table,expected));
    assert.equal(signatureRows(a.table,await sql(a,"SELECT * FROM dbo.audit_logs")),signatureRows(a.table,expected));
    console.log("Late audit verified once through the uploader without restarting the download.");
    // An independent register commits a new cloud row after the download.
    // On both PCs keep the durable page, repair only the absent key, and
    // compare again. A same-ID conflict must never become a replacement.
    for(const till of tills){
      bind(till,"audit_logs");resetTraffic(till);
      await till.checkpoints.save(branchId,"audit_logs","push",{change_tracking_version:1});
      await till.manager.pool.request().batch("ALTER TABLE dbo.audit_logs DISABLE CHANGE_TRACKING; ALTER TABLE dbo.audit_logs ENABLE CHANGE_TRACKING;");
      const original=till.cloud.bootstrapPage;
      till.cloud.bootstrapPage=input=>{
        if(input.limit===500)throw Object.assign(Error("Reconnect"),{code:"ECONNRESET"});
        return original(input);
      };
      await assert.rejects(till.recover(),/Reconnect/);
    }
    const late=entry(125);
    await put(db,late);expected.push(late);
    for(const till of tills){
      await till.restart();bind(till,"audit_logs");
      const original=till.cloud.bootstrapPage,limits=[];
      let conflict=true;
      till.cloud.bootstrapPage=async input=>{
        limits.push(input.limit);
        const page=await original(input);
        if(conflict)page.rows[0].action_name="private changed value";
        return page;
      };
      await assert.rejects(till.recover(),error=>error.code==="ESYNC_GAP_REVIEW" &&
        error.message.includes("action name") && !error.message.includes("private changed"));
      assert.deepEqual(limits,[500,500]);
      assert.equal(Number((await till.checkpoints.get(branchId,"audit_logs","push")).change_tracking_version),1);
      assert.equal(signatureRows(till.table,await sql(till,"SELECT * FROM dbo.audit_logs")),signatureRows(till.table,expected));
      limits.length=0;
      await assert.rejects(till.recover(),{code:"ESYNC_GAP_REVIEW"});
      assert.deepEqual(limits,[500],"No repeated application pass on unchanged keys");
      await till.manager.pool.request().query("WITH CHANGE_TRACKING_CONTEXT(0x434C4F5544) UPDATE dbo.uom_units SET sort=sort WHERE id IN (SELECT TOP(1) id FROM dbo.uom_units)");
      await assert.rejects(native("../electron/sync/mirror-retry.cjs").inBackground(()=>till.recover()),{code:"ESYNC_GAP_REVIEW"});
      assert.deepEqual(limits,[500],"An unrelated write must not continually restart audit verification");
      conflict=false;
      assert.equal((await till.recover()).verified,true);
      assert.equal((await till.sync({pushOnly:true})).ok,true);
      assert.equal(till.traffic.uploaded,0);
      assert.equal(signatureRows(till.table,await sql(till,"SELECT * FROM dbo.audit_logs")),signatureRows(till.table,expected));
    }
    console.log("Both tills restored one late key, held the changed field, then verified without duplicates or upload echoes.");
    await db.exec("ALTER TABLE entries RENAME TO audits; ALTER TABLE approvals RENAME TO entries");
    const activity="activity_events",system="system_audit_logs";
    const event={id:randomUUID(),client_event_id:randomUUID(),store_id:branchId,title:"Order",event_type:"transfer_sent",
      severity:"info",message:"Fixture",whatsapp_status:"skipped",
      created_at:"2026-10-01T01:00:00.000Z",amount:7.25,meta:{example:true},cleared_by:["one","two"]};
    const nextApproval={id:randomUUID(),action_key:"discount_over_limit",store_id:branchId,outcome:"approved",
      mode_used:"pin",detail:{test:true},created_at:"2026-12-18T03:52:11.000Z"};
    await put(db,nextApproval);
    const approvals=(await db.query("SELECT body FROM entries")).rows.map(r=>r.body);
    const snapshot={
      [activity]:[event],[audit]:approvals,[system]:[{id:randomUUID(),store_id:branchId,action_type:"Example"}],
      audit_logs:[...expected,entry(123)]
    };
    const bindLogs=till=>{
      bind(till,activity,[system,audit,"audit_logs"]);
      till.cloud.bootstrapPage=async({table,branchId:branch,limit,cursor})=>{
        assert.equal(branch,branchId);
        const all=snapshot[table],start=Number(cursor??0),end=start+limit;
        return {rows:structuredClone(all.slice(start,end)),cursor:end<all.length?String(end):null};
      };
    };
    for(const till of tills){
      bindLogs(till);
      await till.insert(activity,{...event,cleared_by:till===a?["one"]:["local-only"]});
      for(const table of Object.keys(snapshot)){
        await till.checkpoints.save(branchId,table,"push",{change_tracking_version:1});
        await till.manager.pool.request().batch("ALTER TABLE dbo.["+table+"] DISABLE CHANGE_TRACKING; ALTER TABLE dbo.["+table+"] ENABLE CHANGE_TRACKING;");
      }
    }
    assert.equal((await a.sync({pushOnly:true})).code,"ECHANGEGAP");
    const originalRead=a.cloud.bootstrapPage;
    const oldProof=a.bindingProof;
    a.cloud.bootstrapPage=async input=>{
      const result=await originalRead(input);
      a.bindingProof="b".repeat(64);
      return result;
    };
    await assert.rejects(a.lifecycle.pushWithGapRecovery(branchId,90),error=>
      ["ERECONCILE_SCOPE","ESYNC_REQUEST_CONTEXT_CHANGED"].includes(error.code));
    assert.equal((await sql(a,"SELECT cleared_by FROM dbo.activity_events"))[0].cleared_by,'["one"]');
    for(const table of Object.keys(snapshot))
      assert.equal(Number((await a.checkpoints.get(branchId,table,"push")).change_tracking_version),1);
    a.bindingProof=oldProof;
    a.cloud.bootstrapPage=originalRead;
    const fixed=await a.lifecycle.pushWithGapRecovery(branchId,90);
    assert.deepEqual(fixed.recovered.sort(),Object.keys(snapshot).sort());
    assert.equal((await sql(a,"SELECT cleared_by FROM dbo.activity_events"))[0].cleared_by,JSON.stringify(event.cleared_by));
    assert.equal(a.syncCoordinator.snapshot().lastError,null);
    await a.restart();bindLogs(a);
    assert.deepEqual((await a.lifecycle.pushWithGapRecovery(branchId,90)).recovered,[]);
    await assert.rejects(b.lifecycle.pushWithGapRecovery(branchId,90),{code:"ESYNC_GAP_REVIEW",table:activity});
    assert.equal((await sql(b,"SELECT cleared_by FROM dbo.activity_events"))[0].cleared_by,'["local-only"]');
    assert.equal(Number((await b.checkpoints.get(branchId,activity,"push")).change_tracking_version),1);
    for(const till of tills){
      for(const table of [audit,"audit_logs",system]){
        const rows=await sql(till,"SELECT * FROM dbo.["+table+"]");
        const registered=till.registry.tables.find(t=>t.cloudTable===table);
        assert.equal(signatureRows(registered,rows),signatureRows(registered,snapshot[table]));
        assert.ok(Number((await till.checkpoints.get(branchId,table,"push")).change_tracking_version)>1);
      }
    }
    console.log("Concurrent gaps recovered independently. Verified notification acknowledgements adopted, local-only evidence kept, no repeated work after restart.");
    const {compareAmounts}=native("../electron/sync/amount-review.cjs");
    const session=native("../electron/db/shift-session-guard.cjs");
    for(const till of tills){
      const id=randomUUID(),shift=randomUUID(),row={id:randomUUID(),shift_id:shift,store_id:branchId,signed_out_at:null};
      const observed=[];
      const repository={connectionManager:till.manager,sessionGuard:async(branch,key,opening)=>{
        assert.equal(branch,branchId);assert.equal(key,shift);observed.push(opening);return ()=>{};
      },pool:()=>till.manager.pool};
      await till.insert("shifts",{id:shift,store_id:branchId,terminal_id:till.registration,status:"OPEN",state:"ACTIVE"});
      const signIn=()=>session.preflight(repository,[{table:"shift_sessions",kind:"upsert",rows:[row]}],{branchId});
      await signIn();
      const operation=randomUUID();
      await till.manager.pool.request().input("op",operation).input("branch",branchId).input("shift",shift)
        .input("entity",JSON.stringify({id:shift})).query(`
        INSERT dbo.pos_sync_shift_openings(aggregate_id,branch_id,shift_id,row_json,row_hash)
          VALUES(@op,@branch,@shift,'{}',REPLICATE('f',64));
        INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id)
          VALUES('shifts',@entity,'update',@branch,1,@op);`);
      await signIn();
      await till.manager.pool.request().input("op",operation).query("UPDATE dbo.sync_change_journal SET acknowledged_at=SYSDATETIMEOFFSET() WHERE aggregate_id=@op");
      await signIn();
      assert.deepEqual(observed,[false,true,false]);
      const check=()=>till.reader.serializableTransaction(tx=>session.assertLocal(repository,tx,row,branchId));
      await check();
      const {AggregateRepository}=native("../electron/db/repositories/aggregates.cjs");
      const {OperationsRepository}=native("../electron/db/repositories/operations.cjs");
      const writer=new AggregateRepository(till.manager,new OperationsRepository(till.manager,till.registry,{sessionGuard:repository.sessionGuard}));
      const attempt={branchId,terminalId:till.registration,operationId:randomUUID(),
        operations:[{table:"shift_sessions",kind:"upsert",rows:[row]}]};
      const confirmed={...attempt,operationId:randomUUID(),operations:[{table:"shift_sessions",kind:"upsert",
        rows:[{...row,id:randomUUID(),staff_name:"QA",signed_in_at:"2026-11-04T10:00:00Z"}]}]};
      assert.equal((await writer.commit("shift",confirmed)).replayed,false);
      const ticket={id:randomUUID(),store_id:branchId,shift_id:shift,bill_no:randomUUID(),status:"draft",total:12};
      const draft={...attempt,operationId:randomUUID(),operations:[{table:"held_orders",kind:"upsert",rows:[ticket]}]};
      const hold=changes=>writer.commit("held_order",{...draft,operationId:randomUUID(),
        operations:[{...draft.operations[0],rows:[{...ticket,...changes}]}]});
      assert.equal((await writer.commit("held_order",draft)).replayed,false);
      await assert.rejects(hold({shift_id:randomUUID()}),{code:"EHELD_NOT_AVAILABLE"});
      const foreign=randomUUID();
      await till.insert("held_orders",{...ticket,id:foreign,store_id:randomUUID()});
      await assert.rejects(hold({id:foreign}),{code:"EHELD_NOT_AVAILABLE"});
      const ended=randomUUID();
      await till.insert("held_orders",{...ticket,id:ended,status:"completed"});
      await assert.rejects(hold({id:ended}),{code:"EHELD_TERMINAL"});
      const paid=randomUUID();
      await till.insert("sales",{id:randomUUID(),store_id:branchId,bill_number:paid,shift_id:shift});
      await assert.rejects(hold({id:randomUUID(),bill_no:paid}),{code:"EHELD_TERMINAL"});
      await assert.rejects(hold({id:foreign,status:"waiting"}),{code:"EHELD_NOT_AVAILABLE"});
      // Receipt corrections start as a separate unnumbered ticket. A new
      // shift and bill are assigned only after the cashier reopens it.
      const correction={id:"C-"+randomUUID(),store_id:branchId,status:"held",cancelled_from:paid,
        shift_id:null,bill_no:null,total:12};
      const correctionOp={...draft,operationId:randomUUID(),operations:[
        {table:"held_orders",kind:"upsert",rows:[correction]}]};
      assert.equal((await writer.commit("held_order",correctionOp)).replayed,false);
      assert.equal((await writer.commit("held_order",correctionOp)).replayed,true);
      const reopen=id=>writer.commit("held_order",{...draft,operationId:randomUUID(),operations:[
        {table:"held_orders",kind:"update",match:{id},values:{status:"draft"}}]});
      assert.equal((await reopen(correction.id)).replayed,false);
      await assert.rejects(hold({...correction,id:foreign}),{code:"EHELD_NOT_AVAILABLE"});
      await assert.rejects(hold({...correction,id:ended}),{code:"EHELD_TERMINAL"});
      await assert.rejects(hold({...correction,id:ticket.id}),{code:"EHELD_SHIFT_CLOSED"});
      await assert.rejects(hold({...correction,id:randomUUID(),cancelled_from:null}),{code:"EHELD_SHIFT_CLOSED"});
      const bound={id:correction.id,bill_no:randomUUID()};
      assert.equal((await hold(bound)).replayed,false);
      await assert.rejects(hold(correction),{code:"EHELD_SHIFT_CLOSED"});
      await assert.rejects(writer.commit("held_order",{...draft,operationId:randomUUID(),operations:[
        {table:"held_orders",kind:"update",match:{id:randomUUID()},values:{status:"draft"}}
      ]}),{code:"EHELD_NOT_AVAILABLE"});
      await till.manager.pool.request().input("shift",shift).query("UPDATE dbo.shifts SET status='CLOSED',state='CLOSED',closed_at=SYSDATETIMEOFFSET() WHERE id=@shift");
      assert.equal((await writer.commit("held_order",draft)).replayed,true);
      await assert.rejects(hold({total:14}),{code:"EHELD_SHIFT_CLOSED",table:"held_orders"});
      assert.equal(Number((await till.manager.pool.request().input("ticket",ticket.id)
        .query("SELECT total FROM dbo.held_orders WHERE id=@ticket")).recordset[0].total),12);
      const heldPending=await sql(till,"SELECT entity_id FROM dbo.sync_change_journal WHERE entity_type='held_orders' AND acknowledged_at IS NULL");
      assert.equal(heldPending.filter(entry=>JSON.parse(entry.entity_id).id===ticket.id).length,1);
      assert.equal(heldPending.filter(entry=>JSON.parse(entry.entity_id).id===correction.id).length,3);
      assert.equal(heldPending.length,4);
      await assert.rejects(check(),{code:"ESHIFT_SESSION_CLOSED"});
      await assert.rejects(signIn(),{code:"ESHIFT_SESSION_CLOSED"});
      assert.equal((await writer.commit("shift",confirmed)).replayed,true);
      await assert.rejects(writer.commit("shift",attempt),{code:"ESHIFT_SESSION_CLOSED",table:"shift_sessions"});
      assert.equal((await sql(till,"SELECT id FROM dbo.shift_sessions")).length,1);
      assert.equal((await sql(till,"SELECT change_id FROM dbo.sync_change_journal WHERE entity_type='shift_sessions' AND acknowledged_at IS NULL")).length,1);
      assert.equal((await till.manager.pool.request().input("op",attempt.operationId)
        .query("SELECT operation_id FROM dbo.local_operation_receipts WHERE operation_id=@op")).recordset.length,0);
      const local={id,store_id:branchId,created_at:"2026-10-11T07:00:00Z",requested_amount:0.3,approved_amount:10,value_unit:"percent"};
      await till.insert("authorization_requests",local);
      const central={...local,requested_amount:0.1+0.2,approved_amount:15};
      const service={registry:till.registry,capture:()=>({context:{branchId},approval:{branchId}}),assertCurrent:()=>{},
        cloud:{captureSyncScope:()=>()=>{},bootstrapPage:async()=>({rows:[central,{...central,id:randomUUID()}],cursor:null})},
        query:(tx,query,values)=>tx.request().input("branch",values.branch).input("ids",values.ids).query(query),
        atomic:(_,work)=>till.reader.serializableTransaction(tx=>work(tx,{branchId}))};
      const compared=await compareAmounts(service,"authorization_requests");
      assert.equal(compared.items.length,1);
      assert.deepEqual(compared.items[0].differences.map(pair=>[pair.field,Number(pair.pc),Number(pair.cloud)]),[["approved_amount",10,15]]);
      central.approved_amount=10;
      assert.deepEqual((await compareAmounts(service,"authorization_requests")).items,[]);
      central.store_id="other";
      await assert.rejects(compareAmounts(service,"authorization_requests"),{code:"ELEGACY_RECOVERY_AMOUNT"});
    }
    console.log("Two tills verified closed-shift sign-in guards, actual amount conflicts, one-sided rows and branch refusal.");
    bind(b,audit);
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
    // The oldest 101 are ordinary uploads on both PCs. The final one is
    // unassigned on A and failed on B. A foreign owner must stay private.
    const {recoverGroup}=native("../electron/sync/expiry-plan.cjs");
    const {databaseIssues}=native("../electron/sync/database-issues.cjs");
    for(const till of tills){
      bind(till,"drawer_events",["shifts"]);
      const drawer="drawer_events";
      const position=async()=>Number((await till.checkpoints.get(branchId,drawer,"push")).change_tracking_version);
      await till.checkpoints.save(branchId,drawer,"push",{change_tracking_version:1});
      await till.manager.pool.request().batch("ALTER TABLE dbo.drawer_events DISABLE CHANGE_TRACKING; ALTER TABLE dbo.drawer_events ENABLE CHANGE_TRACKING;");
      const expired=["shifts",drawer].map(name=>till.lifecycle.registry.tables.find(t=>t.cloudTable===name));
      const original=till.lifecycle.recoverChangeTrackingGap.bind(till.lifecycle);
      till.lifecycle.recoverChangeTrackingGap=async(...args)=>{
        if(args[2]==="shifts")throw Object.assign(Error("Protected shift"),{table:"shifts",code:"ESYNC_GAP_REVIEW"});
        return original(...args);
      };
      const sweep=()=>assert.rejects(recoverGroup(till.lifecycle,branchId,90,expired,()=>{},()=>{}),{table:"shifts",code:"ESYNC_GAP_REVIEW"});
      const row={id:randomUUID(),store_id:branchId,created_at:"2026-11-04T10:00:00Z"};
      till.cloud.bootstrapPage=async()=>({rows:[row],cursor:null});
      await sweep();
      assert.equal(await position(),1);
      assert.equal((await sql(till,"SELECT id FROM dbo.drawer_events")).length,0);
      till.cloud.bootstrapPage=async()=>({rows:[],cursor:null,continuation:true});
      await sweep();
      assert.equal(await position(),1);
      till.cloud.bootstrapPage=async()=>{ throw Object.assign(Error("Offline"),{code:"ECONNRESET"}); };
      await assert.rejects(recoverGroup(till.lifecycle,branchId,90,expired,()=>{},()=>{}),{code:"ECONNRESET"});
      assert.equal(await position(),1);
      till.cloud.bootstrapPage=async()=>({rows:[],cursor:null});
      await sweep();
      assert.ok(await position()>1,"An independently proven empty drawer must not wait for a shift");
      assert.equal(till.syncCoordinator.snapshot().recoveryRun.verified,1);
      await till.checkpoints.save(branchId,drawer,"push",{change_tracking_version:1});
      await till.insert(drawer,row);
      await sweep();
      assert.equal(await position(),1);
      assert.equal((await sql(till,"SELECT id FROM dbo.drawer_events")).length,1);
      till.cloud.bootstrapPage=async()=>({rows:[{...row}],cursor:null});
      assert.equal((await original(branchId,90,drawer,()=>{},()=>{})).verified,true);
      assert.equal((await sql(till,"SELECT id FROM dbo.drawer_events")).length,1);
    }
    console.log("Empty drawer recovery, protected nonempty drawer and closed shift rollback verified on both tills.");
    for(const till of tills){
      const kind=till===a?"unassigned":"failed", entity=till===a?audit:"audit_logs";
      bind(till,entity);
      resetTraffic(till);
      await till.checkpoints.save(branchId,entity,"push",{change_tracking_version:1});
      const manager=till.manager;
      await manager.pool.request().input("branch",branchId).input("name",entity).input("kind",kind).query(`
        DECLARE @i int=1;
        WHILE @i<=103 BEGIN
          INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id,last_error)
          VALUES(@name,N'private',N'insert',CASE WHEN @i=103 THEN N'other' ELSE @branch END,1,
            CASE WHEN (@i=102 AND @kind=N'unassigned') OR @i=103 THEN NULL ELSE NEWID() END,
            CASE WHEN @i=102 AND @kind=N'failed' THEN N'sensitive' END);
          SET @i+=1;
        END;`);
      await assert.rejects(recoverGroup(till.lifecycle,branchId,90,[till.table],()=>{},()=>{}),{code:"ELOCAL_UPLOAD_PENDING"});
      const state=till.syncCoordinator.snapshot(),hold=state.mirrorRecovery;
      assert.deepEqual(hold.uploads,{review:till===a,failed:till===b,count:100,more:true});
      assert.match(state.recoveryRun.holds[0].reason,till===a?/operation ID/:/failed/);
      assert.doesNotMatch(hold.message,/retry automatically|sensitive/);
      const issues=await databaseIssues({branchId,manager:{pool:manager.pool,isConnected:()=>true},
        diagnostics:{databaseErrors:()=>[]},jobs:{failures:()=>[]},reader:{failedAggregates:()=>[]},
        current:()=>true,mirror:()=>hold});
      assert.equal(issues.waiting.entries.length,100);
      assert.equal(issues.waiting.entries[0].kind,kind);
      assert.doesNotMatch(JSON.stringify(issues.waiting),/private|sensitive/);
      assert.equal(Number((await till.checkpoints.get(branchId,entity,"push")).change_tracking_version),1);
      assert.equal(till.traffic.snapshots,0);
    }
    console.log("Both tills detected the 102nd pending entry, prioritized the problem and withheld foreign entries and raw errors.");
  }finally{
    await Promise.all(tills.map(till=>till.close()));
    await db.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
