const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createUpdateInstall } = require('../electron/update-install.cjs');
function setup({sync=true,installed=true}={}) {
 const calls=[];
 const run=createUpdateInstall({updater:{status:()=>({status:'ready'}),downloadUpdate:async()=>{calls.push('download');return {status:'ready'};},install:async()=>{calls.push('install');return {ok:installed};}},prepare:async(...options)=>{assert.deepEqual(options,[true,false,true]);calls.push('sync');return {ok:sync,error:'Cloud is offline'};},allowQuit:()=>calls.push('allow'),recover:()=>calls.push('recover')});
 return {run,calls};
}
test('combined legacy action downloads before checking local save safety and installing',async()=>{const {run,calls}=setup();assert.equal((await run(true)).ok,true);assert.deepEqual(calls,['download','sync','allow','install']);});
test('a local save refusal keeps the verified installer staged',async()=>{const {run,calls}=setup({sync:false});assert.equal((await run(false)).ok,false);assert.deepEqual(calls,['sync','recover']);});
test('installer failure reopens writes and retry performs synchronization again',async()=>{const {run,calls}=setup({installed:false});await run(false);await run(false);assert.equal(calls.filter(c=>c==='recover').length,2);assert.equal(calls.filter(c=>c==='sync').length,2);});
test('simultaneous clicks share a single installation',async()=>{const {run,calls}=setup();await Promise.all([run(true),run(false)]);assert.equal(calls.filter(c=>c==='install').length,1);});
test('busy payment or printer rejects before synchronization or installation',async()=>{
 const calls=[];const run=createUpdateInstall({updater:{status:()=>({status:'ready'})},isBusy:()=>true,prepare:async()=>calls.push('sync'),allowQuit:()=>calls.push('quit'),recover:()=>calls.push('recover')});
 assert.deepEqual(await run(false),{ok:false,code:'EPOS_BUSY',error:'Please finish the current transaction before updating.'});assert.deepEqual(calls,[]);
});
test('renderer safety refusal leaves installation staged and permits a later safe retry',async()=>{
 let busy=true;let installs=0;
 const run=createUpdateInstall({updater:{status:()=>({status:'ready'}),install:()=>{installs++;return {ok:true};}},prepare:async forUpdate=>({ok:forUpdate&&!busy,error:'Please finish the current transaction before updating.'}),allowQuit(){},recover(){}});
 assert.equal((await run(false)).ok,false);assert.equal(installs,0);busy=false;assert.equal((await run(false)).ok,true);assert.equal(installs,1);
});

const {SyncCoordinator}=require("../electron/sync/coordinator.cjs");
const {WriteBarrier}=require("../electron/sync/write-barrier.cjs");
const main=require("node:fs").readFileSync(require.resolve("../electron/main.cjs"),"utf8");
function section(start,end){
  const at=main.indexOf(start),until=main.indexOf(end,at+start.length);
  assert(at>=0 && until>at,start);
  return main.slice(at,until);
}
function updateWindow({paused=false,missing=false,restore=false,timeout=500,ok=true}={}){
  const events=[],handlers=new Map(),profile={host:"fixture",database:"test",authMode:"windows"};
  const pool={request:()=>({input(){return this;},async query(text){
    assert.match(text,/sync_change_journal/);events.push("read");
    return {recordset:[{matches_profile:missing?0:1}]};
  }})};
  const sync=new SyncCoordinator({});
  sync.paused=paused;
  const barrier=new WriteBarrier();
  const state={enabled:true,configured:true,connected:true,tradingReady:true,localRecoveryPending:restore,state:"enabled_ready"};
  const webContents={mainFrame:{}};
  const context={
    setTimeout,clearTimeout,require:require("node:module").createRequire(require.resolve("../electron/main.cjs")),
    mainWindow:{webContents,isDestroyed:()=>false,setEnabled:()=>{}},
    ipcMain:{handle:(name,handler)=>handlers.set(name,handler)},guard:{guarded:fn=>fn(),options:()=>({})},
    closePreparation:null,shutdownFlushStarted:false,shutdownFlushComplete:false,allowMainWindowClose:false,
    startupDatabaseRestore:null,quitting:false,terminalIdentityPausedSync:false,installUpdateAfterSync:null,
    jobManager:{running:false},localDataPreparePromise:null,SHUTDOWN_SYNC_TIMEOUT_MS:timeout,
    syncCoordinator:sync,closeWriteBarrier:barrier,databaseService:{snapshot:()=>state},
    databaseManager:{pool,profile,isConnected:()=>true},databaseConfig:{profile:()=>profile},
    diagnostics:{logConnection:()=>{}},flushRendererBeforeClose:async()=>events.push("saved"),
    reportCloseProgress:()=>{},historyCadence:{requestCore:()=>{}},AUTO_SYNC_OK_MS:1000,
    automaticSyncScheduler:{stop:()=>events.push("stop"),schedule:()=>events.push("schedule")},
    updater:{status:()=>({status:"ready"}),onInstallFailure:fn=>{context.fail=fn;},
      install:()=>{events.push("install");return {ok};}},
  };
  require("node:vm").runInNewContext([
    section("function settleWithin(","async function flushSyncBeforeShutdown"),
    section("function scheduleAutomaticSync(","async function runAutomaticSync("),
    section("function stopAutomaticSync(","const SHUTDOWN_RESOURCE_TIMEOUT_MS"),
    section("async function verifyLocalStorageForExit(","app.on(\"second-instance\""),
    section("  const recoverUpdate = ","  ipcMain.handle(\"app:version\""),
    section("  ipcMain.handle(\"sync:run-now\"","  ipcMain.handle(\"sync:finalize-shift-close\""),
    section("  ipcMain.handle(\"sync:auto\"","  ipcMain.handle(\"approval:refresh-activity\""),
  ].join("\n"),context);
  return {events,sync,barrier,context,handlers,state,run:()=>handlers.get("update:install")({sender:webContents,senderFrame:webContents.mainFrame})};
}

test("actual install IPC waits for active work, keeps sync excluded after verification and resumes on installer failure",async()=>{
  const f=updateWindow();
  const active=Promise.withResolvers();
  const prior=f.sync.withExclusive(async()=>{await active.promise;f.events.push("committed");});
  const installing=f.run();
  await new Promise(resolve=>setImmediate(resolve));
  assert(!f.events.includes("install"));
  active.resolve();await prior;
  assert.equal((await installing).ok,true);
  assert(f.events.indexOf("read")>f.events.indexOf("committed"));
  assert(f.events.indexOf("install")>f.events.indexOf("read"));
  assert.equal(f.barrier.sealed,true);
  const late=f.sync.withExclusive(()=>f.events.push("late"));
  f.sync.status.pending=18;
  f.context.scheduleAutomaticSync(250);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.events.includes("late"),false);
  assert.equal(f.events.includes("schedule"),false);
  for(const name of ["sync:auto","sync:run-now"])
    assert.equal((await f.handlers.get(name)(null,{})).code,"EUPDATE_INSTALLING");
  assert.equal((await f.handlers.get("sync:auto")()).pending,18);
  assert.equal((await f.barrier.run(()=>f.events.push("write"))).code,"EAPP_CLOSING");
  f.context.fail();
  await late;
  assert.equal(f.barrier.sealed,false);
  assert.equal(f.events.filter(event=>event==="schedule").length,1);
});

test("failed install and changed SQL profile reopen the gate without changing an operator pause",async()=>{
  for(const options of [{ok:false},{missing:true},{restore:true}]){
    const f=updateWindow({...options,paused:true});
    assert.equal((await f.run()).ok,false);
    assert.equal(f.barrier.sealed,false);
    assert.equal(f.sync.paused,true);
    assert.equal(f.events.includes("schedule"),false);
    if(options.ok!==false)assert.equal(f.events.includes("install"),false);
    await f.sync.withExclusive(()=>f.events.push("released"));
  }
});

test("an update timeout cannot later verify or install against a new session",async()=>{
  const f=updateWindow({timeout:15}),active=Promise.withResolvers();
  const prior=f.sync.withExclusive(()=>active.promise);
  assert.equal((await f.run()).ok,false);
  assert.equal(f.barrier.sealed,false);
  active.resolve();await prior;
  await f.sync.withExclusive(()=>{});
  assert.equal(f.events.includes("read"),false);
  assert.equal(f.events.includes("install"),false);
  assert.equal(f.events.filter(e=>e==="schedule").length,1);
});

test("rechecks the database after the active cycle and cancels on pool replacement",async()=>{
  const f=updateWindow(),active=Promise.withResolvers();
  const prior=f.sync.withExclusive(()=>active.promise);
  const install=f.run();
  await new Promise(resolve=>setImmediate(resolve));
  f.context.databaseManager.pool={};
  active.resolve();
  await prior;
  assert.equal((await install).ok,false);
  assert.equal(f.events.includes("read"),false);
  assert.equal(f.events.includes("install"),false);
  assert.equal(f.sync.installingUpdate,false);
  assert.equal(f.events.filter(e=>e==="schedule").length,1);
});

test("a sale in progress leaves the installer staged and a retry succeeds offline",async()=>{
  const f=updateWindow(),active=Promise.withResolvers();
  const sale=f.barrier.run(()=>active.promise);
  assert.equal((await f.run()).code,"EPOS_BUSY");
  assert.deepEqual(f.events,[]);
  active.resolve();await sale;
  f.sync.status.pending=7;
  assert.equal((await f.run()).ok,true);
  assert.equal(f.sync.status.pending,7);
  assert.equal(f.sync.installingUpdate,true);
  f.context.fail();
});
