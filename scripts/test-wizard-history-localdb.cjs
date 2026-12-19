"use strict";
// Opt-in fixture. The only permitted server is the private pipe of our new instance.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const sql = require("mssql/msnodesqlv8");
const { ensureDatabase, applyMigrations, migrationBundleSql, migrationFiles } = require("../electron/db/migrations.cjs");
const { validateDatabase } = require("../electron/db/health.cjs");
const { runRetention } = require("../electron/jobs/retention.cjs");
const { loadRegistry } = require("../electron/db/schema-registry.cjs");
const { ChangeReader } = require("../electron/sync/change-reader.cjs");
const { CheckpointRepository } = require("../electron/sync/checkpoints.cjs");
const { PushWorker } = require("../electron/sync/push-worker.cjs");

async function verifyIdleCatalogue(pool) {
  const registry = loadRegistry();
  const manager = { pool, sql: () => sql };
  const reader = new ChangeReader(manager, registry);
  const checkpoints = new CheckpointRepository(manager);
  const branchId = "sandbox";
  const eligible = registry.tables.filter(t => t.direction !== "pull" && t.columns.some(c => c.primaryKey));
  const change = reader.changedIds.bind(reader);
  const scanned = [];
  reader.changedIds = (table,...rest) => { scanned.push(table.sqlServerTable); return change(table,...rest); };
  const cloud = { terminalId: () => "isolated", pushBatch: async () => assert.fail("Unexpected upload"),
    pushAggregate: async () => assert.fail("Unexpected journal upload") };
  const worker = new PushWorker({registry, connectionManager:manager, reader, checkpoints, cloud});
  await pool.request().batch(`
    INSERT dbo.products(barcode,name)
      SELECT TOP(25000) CONCAT('TEST-',ROW_NUMBER() OVER(ORDER BY (SELECT NULL))),N'Test product'
      FROM sys.all_objects a CROSS JOIN sys.all_objects b;
    INSERT dbo.sync_checkpoints(organization_id,branch_id,entity_type,direction,change_tracking_version)
      SELECT 'default','sandbox',t.name,'push',CHANGE_TRACKING_CURRENT_VERSION()
      FROM sys.change_tracking_tables ct JOIN sys.tables t ON t.object_id=ct.object_id;`);
  const positions = async () => (await checkpoints.list(branchId, "push")).map(r => [r.entity_type,String(r.change_tracking_version)]).sort();
  const original = await positions();
  const started = performance.now();
  for (let n=0;n<3;n++) {
    const result = await worker.run({branchId});
    assert.equal(result.pushed,0);
    assert.deepEqual(result.deferredTables,[]);
  }
  const elapsed = Math.round(performance.now()-started);
  assert.deepEqual(scanned,[]);
  assert.deepEqual(await positions(),original);
  const catalog = registry.tables.find(t=>t.cloudTable==="products");
  const saved = new Map((await checkpoints.list(branchId,"push")).map(r=>[r.entity_type,r]));
  assert.equal(await reader.mirrorsIdle(eligible,saved),true);
  await pool.request().batch("UPDATE dbo.products SET name=N'Edited locally' WHERE barcode=N'TEST-17'");
  assert.equal(await reader.mirrorsIdle(eligible,saved),false);
  assert.equal((await change(catalog,saved.get("products").change_tracking_version)).length,1);
  assert.deepEqual(await positions(),original);
  console.log("PASS 25,000 products,",eligible.length,"eligible tables, three idle push passes in",elapsed,
    "ms, no individual scans or cursor writes, one local edit detected.");
}

async function main() {
  assert.deepEqual(process.argv.slice(2),["--run"]);
  assert.equal(process.platform,"win32");
  const suffix = randomUUID().replaceAll("-","");
  const instance = "WizardTest_"+suffix, database = "Setup_"+suffix;
  const command = (...args) => {
    const out = execFileSync("C:/Program Files/Microsoft SQL Server/170/Tools/Binn/SqlLocalDB.exe",args,
      {windowsHide:true,timeout:30000,stdio:"pipe"});
    return out.toString(out.includes(0)?"utf16le":"utf8");
  };
  let owned = false, server, master;
  const profile = {database,requestTimeoutMs:120000};
  const connect = name => {
    assert(owned && server && (name===database || name==="master"));
    return new sql.ConnectionPool({connectionString:`Driver={ODBC Driver 18 for SQL Server};Server=${server};Database=${name};Trusted_Connection=Yes;Encrypt=No;TrustServerCertificate=Yes;`,
      requestTimeout:120000,connectionTimeout:10000,pool:{min:0,max:2}}).connect();
  };
  const cm = {sql:()=>sql, async temporary(_profile,name,work) {
    const pool = await connect(name);
    try { return await work(pool); } finally { await pool.close(); }
  }};
  const check = async () => {
    const report = await validateDatabase(cm,profile);
    assert.equal(report.ready,true,JSON.stringify([report.code,report.error,report.missingTables,report.missingMigrationVersions,report.differences?.slice(0,2)]));
    assert.equal(report.writeTest,true);
    return report.requiredTables;
  };
  const run = text => cm.temporary(profile,database,pool=>pool.request().batch(text));
  const inspect = async ()=>(await run("SELECT * FROM dbo.sales ORDER BY id; SELECT * FROM dbo.audit_logs ORDER BY id; SELECT version,name FROM dbo.pos_schema_migrations ORDER BY version;")).recordsets.map(rows=>Array.from(rows));
  try {
    command("create",instance,"-s");owned=true;
    for(let i=0;i<20&&!server;i++) {
      server=command("info",instance).match(/np:\\\\\.\\pipe\\LOCALDB#[A-Fa-f0-9]+\\tsql\\query/)?.[0];
      if(!server) await new Promise(resolve=>setTimeout(resolve,150));
    }
    assert(server);
    master=await connect("master");
    const created = await ensureDatabase(cm,profile);
    assert.equal(created.created,true,JSON.stringify(created));
    const result = await applyMigrations(cm,profile);
    assert.equal(result.ok,true,JSON.stringify(result));
    // The consolidated schema already records 001, before the numbered upgrades run.
    assert.deepEqual(result.applied,migrationFiles().slice(1).map(file=>file.name));
    const installed = await run("SELECT version FROM dbo.pos_schema_migrations ORDER BY version");
    assert.deepEqual(installed.recordset.map(row=>Number(row.version)),migrationFiles().map(file=>parseInt(file.name,10)));
    console.log("PASS fresh install",await check(),"required tables",result.applied.length,"upgrades");
    await run("INSERT dbo.sales(bill_number,total_amount,created_at) VALUES(N'OLD-001',47.25,'2000-01-01T08:12:00+08:00'); INSERT dbo.audit_logs(action_category,action_name,created_at) VALUES(N'fixture',N'old record','2000-01-01T08:12:00+08:00');");
    const before=await inspect();
    assert.equal(before[0].length,1);assert.equal(before[1].length,1);
    assert.equal((await ensureDatabase(cm,profile)).created,false);
    const again=await applyMigrations(cm,profile);
    assert.equal(again.ok,true,JSON.stringify(again));assert.deepEqual(again.applied,[]);
    assert.deepEqual(await inspect(),before);await check();
    console.log("PASS direct rerun preserves all sample records and migration versions");
    await run(migrationBundleSql("fixture"));
    assert.deepEqual(await inspect(),before);await check();
    console.log("PASS downloaded SQL preserves records and validates on the same database");
    for(const days of [30,90,730,7300])assert.equal((await runRetention({connectionManager:cm,days})).deleted,0);
    assert.deepEqual(await inspect(),before);
    console.log("PASS no age deletion for old saved settings");
    await cm.temporary(profile,database,verifyIdleCatalogue);
    assert.deepEqual(await inspect(),before);
  } finally {
    try {
      if(master) {
        assert(owned&&/^Setup_[a-f0-9]{32}$/.test(database));
        await master.request().batch(`IF DB_ID(N'${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END;`);
      }
    } finally {
      if(master)await master.close();
      if(owned){assert(/^WizardTest_[a-f0-9]{32}$/.test(instance));command("stop",instance,"-k");command("delete",instance);}
    }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
