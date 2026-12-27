"use strict";
// Opt-in, uniquely owned LocalDB only. No operator settings, hosted service or credentials.
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {createOwnedUpgradeFixture}=require("./lib/owned-upgrade-fixture.cjs");
const {loadRegistry}=require("../electron/db/schema-registry.cjs");
const {CloudClient}=require("../electron/sync/cloud-client.cjs");
const {ChangeReader}=require("../electron/sync/change-reader.cjs");
const {CheckpointRepository}=require("../electron/sync/checkpoints.cjs");
const {SyncCoordinator}=require("../electron/sync/coordinator.cjs");
const {PushWorker}=require("../electron/sync/push-worker.cjs");
const {PullWorker}=require("../electron/sync/pull-worker.cjs");
const {LocalDataLifecycle}=require("../electron/jobs/lifecycle.cjs");
const expiry=require("../electron/sync/expiry-plan.cjs");
const {comparisonWhere}=require("../electron/db/branch-scope.cjs");
const {toCloudRow}=require("../electron/sync/row-codec.cjs");
const {activeDays}=require("../electron/sync/record-days.cjs");
const {readDays}=require("../electron/sync/daily-progress.cjs");

async function run(){
  assert.deepEqual(process.argv.slice(2),["--run"]);
  const fixture=await createOwnedUpgradeFixture();
  try{
    await fixture.installCore();
    const {pool,manager:connectionManager}=fixture;
    const branchId="branch-test",registration=randomUUID();
    const registry=loadRegistry();
    const tables=registry.tables.map(t=>t.sqlServerTable);
    assert.equal(tables.length,70);
    const reader=new ChangeReader(connectionManager,registry);
    const checkpoints=new CheckpointRepository(connectionManager);
    const cloud=new CloudClient({connectionManager,configStore:{get:()=>"https://fixture.invalid"},
      terminalStore:{read:()=>({tokenId:registration,locationId:branchId,deviceType:"pc",deviceUse:"operations"})}});
    const options={registry,connectionManager,reader,cloud,checkpoints};
    const syncCoordinator=new SyncCoordinator({pushWorker:new PushWorker(options),pullWorker:new PullWorker(options)});
    const lifecycle=new LocalDataLifecycle({...options,syncCoordinator});
    const expire=async names=>{
      const ddl=names.map(name=>{
        assert(tables.includes(name)&&/^[a-z_]+$/.test(name));
        return "ALTER TABLE dbo.["+name+"] DISABLE CHANGE_TRACKING; ALTER TABLE dbo.["+name+"] ENABLE CHANGE_TRACKING;";
      });
      for(const name of names)await checkpoints.save(branchId,name,"push",{change_tracking_version:1});
      await pool.request().batch(ddl.join("\n"));
    };
    const reads=[],snapshot={};
    cloud.bootstrapPage=async({table,branchId:requested,historyDays})=>{
      assert.equal(requested,branchId);
      reads.push(table);
      if(["sales","sale_items","payment_transactions","item_activity_logs","audit_logs"].includes(table))assert.equal(historyDays,7300);
      return {cursor:null,rows:JSON.parse(JSON.stringify(snapshot[table]??[]))};
    };
    cloud.pushBatch=cloud.pushAggregate=async()=>assert.fail("Recovered rows must not upload");
    // The fresh installer may have no tracked commits. Create two separate
    // fixture transactions so the saved version can genuinely expire.
    for(const code of ["T1","T2"])await pool.request().input("code",code)
      .query("WITH CHANGE_TRACKING_CONTEXT(0x434C4F5544) INSERT dbo.uom_units(code,name) VALUES(@code,@code);");
    // Mirror exactly the installer's standard rows, including its default
    // store group. Further changes below belong to this fixture only.
    for(const table of registry.tables.filter(expiry.eligible)){
      const scope=comparisonWhere(registry,table,{historyDays:7300});
      const rows=await pool.request().input("branch",branchId).input("terminal",registration)
        .query("SELECT source.* FROM dbo.["+table.sqlServerTable+"] source WHERE "+scope);
      snapshot[table.cloudTable]=Object.freeze(Array.from(rows.recordset,row=>toCloudRow(table,row)));
    }
    assert.equal(snapshot.uom_units.length,2);
    await expire(tables);
    const plan=await expiry.expiredTables(lifecycle,branchId,()=>{});
    assert.equal(plan.length,56);
    const special=registry.tables.filter(t=>!expiry.eligible(t));
    assert.equal(special.length,14);
    const original=async name=>Number((await checkpoints.get(branchId,name,"push")).change_tracking_version);
    const push=()=>lifecycle.pushWithGapRecovery(branchId,90);
    // Leave the installed worker's full registry intact. Membership's legacy
    // handler reads its own empty fixture pages, outside the new sweep.
    assert(snapshot.store_groups.length>0);
    const retained=snapshot.store_groups;
    snapshot.store_groups=[];
    await assert.rejects(push(),{code:"ESYNC_GAP_REVIEW",table:"store_groups"});
    assert.equal(await original("stores"),1);
    assert.equal(await original("products"),1);
    assert.equal(await original("sale_items"),1);
    assert(await original("uom_units")>1);
    assert(!reads.includes("products"));
    console.log("PASS a retained group is preserved, dependent inventory waits and independent units recover");
    snapshot.store_groups=retained;
    const pending=await expiry.expiredTables(lifecycle,branchId,()=>{});
    const recovered=await push();
    const separate=registry.tables.filter(t=>expiry.route(t)==="membership");
    assert.deepEqual(new Set(recovered.recovered),new Set([...pending,...separate].map(t=>t.sqlServerTable)));
    assert.equal((await expiry.expiredTables(lifecycle,branchId,()=>{})).length,0);
    for(const table of special){
      if(expiry.route(table)==="membership"){
        assert(await original(table.sqlServerTable)>1);
        assert(reads.includes(table.cloudTable));
        continue;
      }
      assert.equal(await original(table.sqlServerTable),1);
      assert(!reads.includes(table.cloudTable));
    }
    reads.length=0;
    assert.deepEqual((await push()).recovered,[]);
    assert.deepEqual(reads,[]);
    assert.equal(recovered.result.historyUploadHeld.table,"change_history");
    console.log("PASS 56 expired positions recovered, 3 separate Membership readers, 10 pull-only and protected history preserved, no idle rescan");
    // Historical, zero-value fixture documents exercise actual SQL field types,
    // parent bindings, non-id keys and the native writer without charging money.
    const when="2021-07-14T06:00:00.000Z",sale=randomUUID(),product=randomUUID(),movement=randomUUID();
    const local={store_id:branchId,created_at:when,row_version:1};
    const named={
      stores:[{id:branchId,code:"FIX",name:"Fixture",group_id:retained[0].id,location_type:"branch",created_at:when,
        updated_at:when,row_version:1,is_central:false,is_active:true,is_primary_sub:false,private_catalogue:false}],
      products:[{id:product,barcode:"TEST-001",name:"Fixture",cost_price:0,selling_price:0,stock_quantity:1,point_multiplier:1,
        created_at:when,updated_at:when,reorder_level:0,tax_rate:0,ecom_visible:false,stock_by_store:{[branchId]:1},packs:[],
        barcode_aliases:[],is_archived:false,barcode_variants:[],row_version:1,owner_store_id:branchId,catalogue_store_ids:[branchId]}],
      sales:[{...local,id:sale,bill_number:"FIX-001",subtotal_amount:0,total_amount:0,discount_amount:0,tax_amount:0,
        payment_type:"cash",points_earned:0,points_redeemed:0,is_exchange:false,is_refunded:false,paid_amount:0,
        change_amount:0,exchange_credit:0,coupon_discount:0,payments:[],rounding_adjustment:0}],
      sale_items:[{id:randomUUID(),sale_id:sale,product_id:product,product_name:"Fixture",unit_price:0,quantity:1,
        discount_percent:0,discount_amount:0,is_return:false,created_at:when,tax_rate:0,is_foc:true,coupon_discount:0,
        unit_cost:0,row_version:1,refunded_qty:0,branch_id:null}],
      payment_transactions:[{...local,id:randomUUID(),source_type:"sale",sale_id:sale,amount:0,method:"cash",kind:"payment",
        note:"Fixture",paid_at:when,updated_at:when,status:"completed",metadata:{}}],
      stock_adjustments:[{...local,id:movement,product_id:product,reason:"opening",note:"Fixture",
        previous_stock:0,updated_stock:1,delta:1,cost_impact:0}],
      stock_delta_applied:[{movement_id:movement,store_id:branchId,product_id:product,delta:1,applied_at:when}],
    };
    Object.assign(snapshot,named);
    const seen=[];
    syncCoordinator.publish=()=>seen.push(...activeDays(syncCoordinator,branchId,"Asia/Brunei"));
    await expire(Object.keys(named));
    reads.length=0;
    const result=await push();
    assert(seen.some(row=>row.table==="sales" && row.day==="2021-07-14" && row.direction==="recover"));
    assert.deepEqual(activeDays(syncCoordinator,branchId,"Asia/Brunei"),[]);
    assert.equal(result.recovered.length,Object.keys(named).length);
    for(const name of Object.keys(named)){
      const rows=await pool.request().query("SELECT COUNT(*) total FROM dbo.["+name+"]");
      assert.equal(rows.recordset[0].total,1,name);
    }
    assert(reads.indexOf("sales")<reads.indexOf("sale_items"));
    assert(reads.indexOf("products")<reads.indexOf("stock_adjustments"));
    assert.deepEqual((await push()).recovered,[]);
    console.log("PASS retained historical sale, line, payment and stock with non-id key recovered once");
    // A private catalogue had stock in the hosted copy but no longer
    // has local ownership proof. Neither stock nor visibility may be guessed.
    await pool.request().batch(`
      WITH CHANGE_TRACKING_CONTEXT(0x434C4F5544) UPDATE dbo.stores SET private_catalogue=1;
      WITH CHANGE_TRACKING_CONTEXT(0x434C4F5544) UPDATE dbo.products SET owner_store_id=NULL,
        stock_by_store=N'{}',catalogue_store_ids=N'[]',stock_quantity=0;`);
    const linked=["sales","sale_items","payment_transactions","held_orders","stock_adjustments","stock_delta_applied"];
    await expire(["products","authorization_log",...linked]);
    snapshot.products=[...named.products,...Array.from({length:99},(_,i)=>({
      ...named.products[0],id:randomUUID(),barcode:"NEW"+i
    }))];
    await assert.rejects(push(),{code:"ESYNC_GAP_REVIEW",table:"products",message:/visibility differs for 1 saved/});
    assert.equal(await original("products"),1);
    assert(await original("authorization_log")>1);
    assert.deepEqual((await pool.request().query("SELECT stock_quantity,stock_by_store FROM dbo.products")).recordset.map(r=>[r.stock_quantity,r.stock_by_store]),[[0,"{}"]]);
    const held=syncCoordinator.snapshot().recoveryRun;
    assert.equal(held.phase,"held");
    assert.deepEqual(held.holds.map(item=>item.table),["products"]);
    assert.equal(held.verified,1);
    assert.equal(held.total,8);
    assert.deepEqual(held.holds[0].waiting,[...linked].sort());
    for(const name of linked)assert.equal(await original(name),1);
    // Model a later verified change to local eligibility in the disposable
    // fixture. A subsequent retry must inspect the scope again.
    await pool.request().input("store",branchId).input("stock",JSON.stringify({[branchId]:1}))
      .input("visible",JSON.stringify([branchId])).query(`WITH CHANGE_TRACKING_CONTEXT(0x434C4F5544)
      UPDATE dbo.products SET owner_store_id=@store,stock_by_store=@stock,catalogue_store_ids=@visible,stock_quantity=1;`);
    const productTable=registry.tables.find(t=>t.cloudTable==="products");
    const restored=toCloudRow(productTable,(await pool.request().query("SELECT * FROM dbo.products")).recordset[0]);
    assert.equal(restored.id,product);
    assert.equal(restored.owner_store_id,branchId);
    assert.deepEqual(restored.stock_by_store,{[branchId]:1});
    const {canonicalRow}=require("../electron/sync/verifier.cjs");
    const left=JSON.parse(canonicalRow(productTable,restored)),right=JSON.parse(canonicalRow(productTable,named.products[0]));
    // SQL Server's fixture update trigger also changes revision metadata.
    const changed=Object.keys(left).filter(k=>JSON.stringify(left[k])!==JSON.stringify(right[k]));
    assert(changed.every(k=>["updated_at","row_version"].includes(k)));
    snapshot.products=[{...named.products[0],updated_at:left.updated_at,row_version:restored.row_version}];
    assert.deepEqual((await push()).recovered.sort(),["products",...linked].sort());
    assert.deepEqual(syncCoordinator.snapshot().recoveryRun.holds,[]);
    assert.equal(syncCoordinator.snapshot().recoveryRun.phase,"complete");
    console.log("PASS a retained catalogue hold rolls back its entire page and allows approval history to recover");
    await expire(["sale_items"]);
    const extra={...named.sale_items[0],id:randomUUID(),sale_id:randomUUID()};
    snapshot.sale_items=[...named.sale_items,extra];
    await assert.rejects(push(),{code:"ESYNC_DOWNLOAD_PARENT_MISSING"});
    assert.equal(await original("sale_items"),1);
    extra.sale_id=sale;
    extra.branch_id="other";
    await assert.rejects(push(),{code:"SYNC_BRANCH_FORBIDDEN"});
    assert.equal(await original("sale_items"),1);
    assert.equal((await pool.request().query("SELECT COUNT(*) n FROM dbo.sale_items")).recordset[0].n,1);
    snapshot.sale_items=named.sale_items;
    assert.deepEqual((await push()).recovered,["sale_items"]);
    console.log("PASS missing and foreign receipt parents roll back and retry in the same scope");
    const receipt=["sales","sale_items","payment_transactions","stock_delta_applied"];
    await expire(receipt);
    snapshot.payment_transactions=[{...named.payment_transactions[0],amount:2}];
    await assert.rejects(push(),{code:"ESYNC_GAP_REVIEW",table:"payment_transactions"});
    for(const table of receipt)assert.equal(await original(table),1,table);
    assert.equal(Number((await pool.request().query("SELECT amount FROM dbo.payment_transactions")).recordset[0].amount),0);
    snapshot.payment_transactions=named.payment_transactions;
    const advance=checkpoints.advanceRecovery.bind(checkpoints);
    checkpoints.advanceRecovery=async(...args)=>{
      await advance(...args);
      if(args[1]==="sale_items")throw Error("Interrupted checkpoint commit");
    };
    await assert.rejects(push(),/Interrupted checkpoint commit/);
    for(const table of receipt)assert.equal(await original(table),1,table);
    checkpoints.advanceRecovery=advance;
    assert.deepEqual(new Set((await push()).recovered),new Set(receipt));
    console.log("PASS payment mismatch and interruption preserve all related positions until verified retry");
    // Reproduce stale same-key rows after an offline interval. The fresh
    // download alone cannot distinguish an older request from a competing one.
    const populated=(name,row)=>Object.fromEntries(registry.tables.find(t=>t.cloudTable===name)
      .columns.map(c=>[c.cloudColumn,row[c.cloudColumn]??null]));
    const requestId=randomUUID(),activityId=randomUUID();
    const monitored=["branch_telemetry","activity_events","authorization_requests"];
    snapshot.authorization_requests=[populated("authorization_requests",{id:requestId,store_id:branchId,
      terminal_id:registration,requested_by:"fixture",requested_by_name:"QA",action_key:"pos.discount",
      reason:"Fixture",status:"pending",requested_amount:0.1+0.2,approved_amount:7.1+0.2,payload:{},expires_at:"2021-07-15T06:00:00.000Z",value_unit:"percent",
      created_at:when,updated_at:when,approval_route:[],approved_payload:{},bill_snapshot:{},snapshot_hash:"a".repeat(64)})];
    snapshot.branch_telemetry=[populated("branch_telemetry",{store_id:branchId,terminal_id:registration,
      db_mode:"local",connection_status:"online",storage_engine:"sql",pending_count:0,conflict_count:0,
      failed_count:0,last_seen_at:when,updated_at:when,created_at:when})];
    snapshot.activity_events=[populated("activity_events",{id:activityId,store_id:branchId,event_type:"fixture",
      severity:"info",title:"QA",amount:0.1+0.2,message:"fixture",client_event_id:randomUUID(),meta:{},whatsapp_status:"queued",
      cleared_by:[],created_at:when})];
    await expire(monitored);
    await push();
    const later="2021-07-14T06:05:00.000Z";
    Object.assign(snapshot.authorization_requests[0],{status:"cancelled",decision_note:"Withdrawn",updated_at:later});
    Object.assign(snapshot.branch_telemetry[0],{last_seen_at:later,updated_at:later,pending_count:3});
    Object.assign(snapshot.activity_events[0],{whatsapp_status:"sent",cleared_by:["fixture"]});
    await expire(monitored);
    assert.deepEqual(new Set((await push()).recovered),new Set(monitored));
    assert.deepEqual((await push()).recovered,[]);
    assert.equal((await pool.request().query("SELECT status FROM dbo.authorization_requests")).recordset[0].status,"cancelled");
    assert.equal((await pool.request().query("SELECT pending_count FROM dbo.branch_telemetry")).recordset[0].pending_count,3);
    assert.equal((await pool.request().query("SELECT whatsapp_status FROM dbo.activity_events")).recordset[0].whatsapp_status,"sent");
    console.log("PASS expired request cancellation, heartbeat and notification delivery resume once without an echo");
    await expire(["authorization_requests"]);
    snapshot.authorization_requests[0].status="approved";
    await assert.rejects(push(),{code:"ESYNC_GAP_REVIEW",table:"authorization_requests"});
    assert.equal(await original("authorization_requests"),1);
    assert.equal((await pool.request().query("SELECT status FROM dbo.authorization_requests")).recordset[0].status,"cancelled");
    snapshot.authorization_requests[0].status="cancelled";
    await push();
    console.log("PASS conflicting approval retains the PC decision and expired position until a verified retry");
    // A post-baseline local write need not have reached the journal yet.
    // A newer-looking cloud timestamp cannot authorize losing that edit.
    await expire(["branch_telemetry"]);
    const readPage=cloud.bootstrapPage;
    let raced=false;
    cloud.bootstrapPage=async request=>{
      if(request.table==="branch_telemetry"&&!raced){
        raced=true;
        await pool.request().query("UPDATE dbo.branch_telemetry SET pending_count=4");
      }
      return readPage(request);
    };
    const heartbeat=snapshot.branch_telemetry[0];
    snapshot.branch_telemetry=[{...heartbeat,updated_at:"2021-07-14T06:08:00.000Z",last_seen_at:"2021-07-14T06:08:00.000Z",pending_count:7}];
    await assert.rejects(push(),{code:"ESYNC_GAP_REVIEW",table:"branch_telemetry"});
    assert(raced);
    assert.equal(await original("branch_telemetry"),1);
    assert.equal((await pool.request().query("SELECT pending_count FROM dbo.branch_telemetry")).recordset[0].pending_count,4);
    snapshot.branch_telemetry=[{...heartbeat,pending_count:4}];
    cloud.bootstrapPage=readPage;
    await push();
    console.log("PASS a local edit during recovery wins protection over later telemetry");
    // This product is visible solely by the verified receiving projection.
    await pool.request().query(`WITH CHANGE_TRACKING_CONTEXT(0x434C4F5544) UPDATE dbo.products
      SET stock_by_store=N'{}',stock_quantity=0,owner_store_id=NULL;
      WITH CHANGE_TRACKING_CONTEXT(0x434C4F5544) UPDATE dbo.products SET catalogue_store_ids=N'[]';`);
    const unassigned=toCloudRow(productTable,(await pool.request().query("SELECT * FROM dbo.products")).recordset[0]);
    snapshot.products=[{...unassigned,catalogue_store_ids:[branchId]}];
    await expire(["products"]);
    await push();
    const after=toCloudRow(productTable,(await pool.request().query("SELECT * FROM dbo.products")).recordset[0]);
    assert.deepEqual(after,snapshot.products[0]);
    assert.deepEqual((await push()).recovered,[]);
    console.log("PASS missing branch catalogue proof restored without changing product facts, price or stock");
    await expire(["sales"]);
    await pool.request().input("branch",branchId).input("key",JSON.stringify({id:named.payment_transactions[0].id}))
      .query("INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version) VALUES('payment_transactions',@key,'insert',@branch,1)");
    reads.length=0;
    await assert.rejects(lifecycle.recoverChangeTrackingGap(branchId,90,"sales"),{code:"ELOCAL_UPLOAD_PENDING"});
    assert(!reads.length);
    assert.equal(await original("sales"),1);
    assert.equal((await pool.request().query("SELECT COUNT(*) n FROM dbo.sync_change_journal WHERE acknowledged_at IS NULL AND entity_type='payment_transactions'")).recordset[0].n,1);
    const progress=await readDays(pool.request(),branchId,null,registry,"Asia/Brunei",registration);
    assert.deepEqual(progress.rows,[{day:"2021-07-14",pending:1,failed:0,
      items:[{table:"payment_transactions",pending:1,failed:0}]}]);
    console.log("PASS the active page clears on commit and a newly queued old payment uses its original date");
    console.log("PASS a pending payment protects the receipt before any recovery download");
  }finally{await fixture.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
