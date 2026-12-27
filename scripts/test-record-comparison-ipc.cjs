"use strict";
// Run with Electron. No POS session, operator profile, database or network is used.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {randomUUID} = require("node:crypto");
const {app, BrowserWindow, ipcMain} = require("electron");
const {installLegacyShiftRecoveryIpc} = require("../electron/sync/legacy-shift-recovery-ipc.cjs");
assert.equal(process.argv.at(-1),"--run");
const root=fs.mkdtempSync(path.join(os.tmpdir(),"pos-review-ipc-"));
app.setPath("userData",root);
app.setPath("sessionData",root);
app.disableHardwareAcceleration();
async function main(){
  await app.whenReady();
  const win=new BrowserWindow({show:false,webPreferences:{
    sandbox:true,contextIsolation:true,nodeIntegration:false,
    partition:"comparison-"+randomUUID(),preload:path.resolve(__dirname,"../electron/preload.cjs"),
  }});
  const body=win.webContents;
  body.session.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]},(_,done)=>done({cancel:true}));
  const context={branchId:"qa",terminalId:"qa-till"};
  let role="admin",management=false,requests=0;
  const row={id:randomUUID(),store_id:"qa",variance_total:5,message:"private-pc"};
  const service={
    registry:require("../electron/db/schema-registry.cjs").loadRegistry(),
    capture:()=>({context,approval:{branchId:"qa"}}),
    assertCurrent:()=>assert.equal(role,"admin"),
    atomic:async(_,work)=>work(null,context),
    query:async(_,query,params)=>{
      assert.match(query,/^SELECT /);
      assert.equal(params.branch,"qa");
      return {recordset:[row]};
    },
    cloud:{captureSyncScope:()=>()=>{},bootstrapPage:async({table,branchId})=>{
      requests++;
      assert.equal(branchId,"qa");
      assert.equal(table,"shift_variance_alerts");
      return {rows:[{...row,variance_total:7,message:"private-cloud"}]};
    }},
  };
  installLegacyShiftRecoveryIpc({
    ipcMain,service,isPosSender:event=>event.sender===body&&event.senderFrame===body.mainFrame,
    session:{identity:()=>({source:"pos",level:role}),touch:()=>{}},
    canCompareRecords:()=>!management,
  });
  await win.loadURL("data:text/html,<title>Disposable comparison test</title>");
  const read=(cursor=null,recordTable="shift_variance_alerts")=>body.executeJavaScript(
    "window.pos.sync.legacyRecovery.records("+JSON.stringify({recordTable,cursor})+")");
  const first=await read();
  assert(first.ok&&first.next);
  assert.equal(first.items.length,1);
  assert(first.items[0].differences.some(d=>d.field==="variance_total"&&d.pc==="5"&&d.cloud==="7"));
  assert(!JSON.stringify(first).includes("private-"));
  const last=await read(first.next);
  assert(last.ok&&!last.next&&!last.items.length);
  assert.equal((await read(first.next)).ok,false);
  assert.equal((await read(null,"terminal_tokens")).restricted,true);
  management=true;
  assert.equal((await read()).ok,false);
  management=false;role="cashier";
  assert.equal((await read()).code,"PERMISSION_DENIED");
  assert.equal(requests,1);
  console.log("PASS Electron preload, real IPC, difference, redaction, replay, protected, management and cashier checks");
  win.destroy();
}
main().then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1);});
