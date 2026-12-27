// Build a standalone, disconnected screen with the real Database errors and
// closing components. Every bridge call uses disposable in-memory examples.
import {build} from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import {chromium} from "@playwright/test";
import {popupRuntimeAliases} from "./popup-runtime-aliases.mjs";
import {mkdir,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";

assert.deepEqual(process.argv.slice(2),["--run"]);
const root=process.cwd(), dir=resolve(root,"work/database-demo");
await mkdir(dir,{recursive:true});
await writeFile(resolve(dir,"index.html"),'<!doctype html><html><head><title>Database errors · Demo</title><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="./screen.tsx"></script></body></html>');
await writeFile(resolve(dir,"simulation.ts"),`
export const useAuth=()=>({isAdmin:true,user:{staffId:"demo"},authUserId:"demo-admin"});
export const OPEN_LOCAL_DATABASE_SETTINGS_EVENT="test-only";
export const mirrorTerminalConfigToDesktop=async()=>{};
export const Table=()=>null;
`);
await writeFile(resolve(dir,"screen.tsx"),`
import React from "react";
import {createRoot} from "react-dom/client";
import {createRouter,RouterProvider,createRootRoute,createMemoryHistory} from "@tanstack/react-router";
import {LocalDatabaseOperations} from "@/platforms/windows/components/LocalDatabaseOperations";
import "@/styles.css";

const branchId="qa-demo",today="2026-12-27T12:09:06Z";
const items=[1,2,3,4].map(n=>({shiftId:String(n).repeat(8)+"-1111-4111-8111-111111111111",status:"CLOSED",openedAt:"2026-12-"+(27-n)+"T08:15:00+08:00",closedAt:"2026-12-"+(27-n)+"T20:45:00+08:00"}));
const status={
  running:false,failed:0,conflicts:4,pending:4,paused:false,lastComparedAt:today,
  lastError:"Change Tracking history for drawer_events has expired; a scoped bootstrap is required.",
  mirrorRecovery:{branchId,state:"waiting",table:"audit_logs",code:"ELOCAL_UPLOAD_PENDING",
    message:"Audit log is waiting for upload confirmation.",uploads:{count:4,more:false,review:false,failed:false}},
  recoveryRun:{branchId,running:false,phase:"held",verified:3,total:5,holds:[
    {table:"shifts",code:"ELOCAL_PENDING_UNVERIFIED",reason:"Verify the closing before continuing.",waiting:["drawer_events"]}]},
  tables:[["shifts","4","4"],["shift_variance_alerts","2","1"],["audit_logs","20","16"]].map(([table,local,cloud])=>({table,local,cloud,status:"DIFFERENT"})),
};
const failures={
  waiting:{table:"audit_logs",branchId,entries:[1,2,3,4].map(n=>({reference:String(1250+n),kind:"queued",created_at:today}))},
  conflictRows:items.map(row=>({entity_type:"shifts",entity_id:row.shiftId,created_at:today,local_version:"3",remote_version:"2"})),
  databaseErrors:[
    {code:"ELOCAL_UPLOAD_PENDING",category:"Synchronization",stage:"Bootstrap",message:"Audit logs · Waiting for upload confirmation.",occurred_at:today,occurrences:3},
    {code:"ESYNC_GAP_REVIEW",category:"Synchronization",stage:"Bootstrap",message:"Audit logs · Local and central records differ after recovery.",occurred_at:"2026-12-27T11:27:34Z"},
    {category:"Application",stage:"Runtime",message:"Local SQL Server shift commit failed.",occurred_at:"2026-12-27T11:15:41Z"},
  ],
};
window.saves=[];
window.pos={
 database:{getState:async()=>({enabled:true,connected:true,tradingReady:true,state:"enabled_ready",profile:{database:"Demo only"}}),health:async()=>({ok:true,latencyMs:20}),schemaStatus:async()=>({ok:true,ready:true})},
 sync:{getStatus:async()=>status,getFailures:async()=>failures,
   runNow:async()=>({ok:false,error:"Demo only"}),reconcile:async()=>({ok:false,error:"Demo only"}),
   legacyRecovery:{
    list:async()=>({ok:true,available:true,items}),
    preview:async id=>{
      const item=items.find(row=>row.shiftId===id),n=Number(id[0]);
      if(n===3)return {ok:false,error:"This shift or one of its records could not be verified for this till."};
      const local={...item,countedCash:"248.00",countedCard:"125.00",countedDigital:"0.00",expectedCash:"248.00",expectedCard:"125.00",expectedDigital:"0.00"};
      return {ok:true,shiftId:id,captureKey:"a".repeat(64),classification:n===1?"legacy-local-closing-needs-review":n===2?"competing-closings-needs-review":"exact",
        canApprove:n===1,canAcceptCloud:n===2,local,cloud:n===1?{...local,status:"OPEN",closedAt:null,countedCash:null,countedCard:null,countedDigital:null}:n===2?{...local,countedCash:"250.00"}:local};
    },
    saveReviews:async input=>{window.saves.push(input);return {ok:true,checkpointAdvanced:false,downloadRecoveryComplete:false,results:input.decisions.map(d=>({...d,state:d.choice==="pc"?"PENDING":"ADOPTED"}))};},
    records:async({recordTable:table,cursor})=>cursor?{ok:true,table,phase:"pc",checked:2,next:null,items:[{reference:"sample-2",at:today,side:"pc",differences:[]}]}:
      {ok:true,table,phase:"cloud",checked:1,next:"keys",items:[{reference:"sample-1",at:today,side:"both",differences:[{field:"variance_total",pc:"2.00",cloud:"1.50"}]}]},
   }
 }};
const rootRoute=createRootRoute({component:()=><main className="mx-auto max-w-4xl p-4"><h1 className="mb-3 font-semibold">Settings · Database connection</h1>
<LocalDatabaseOperations branchId={branchId} reviewOperator="demo-admin"/></main>});
const router=createRouter({routeTree:rootRoute,history:createMemoryHistory({initialEntries:["/"]})});
createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);
const tip=document.createElement("div");
tip.textContent="DEMO DATA · No live changes";
tip.style.cssText="position:fixed;bottom:0;inset-inline:0;z-index:2147483646;background:#153764;color:white;text-align:center;font:600 11px/19px system-ui;pointer-events:none";
document.body.appendChild(tip);
`);
const stub=resolve(dir,"simulation.ts");
const result=await build({configFile:false,root:dir,envDir:false,publicDir:false,logLevel:"warn",
  plugins:[react(),tailwind()],resolve:{alias:[
    {find:/^@\/lib\/pos-auth$/,replacement:stub},
    {find:/^@\/components\/ui\/table$/,replacement:stub},
    {find:/^@\/core\/activation\/terminal-tokens$/,replacement:stub},
    {find:/^\.\/LocalDatabaseWizard$/,replacement:stub},
    ...popupRuntimeAliases(),{find:"@",replacement:resolve(root,"src")}]},
  build:{write:false,assetsInlineLimit:1000000,rolldownOptions:{output:{codeSplitting:false}}}});
const assets=result.output;
let html=String(assets.find(f=>f.fileName==="index.html").source);
for(const f of assets){
  if(f.type==="chunk")html=html.replace(/<script type="module"[^>]*><\/script>/,()=>"<script type='module'>"+f.code.replaceAll("</script","<\\/script")+"</script>");
  if(f.fileName.endsWith(".css"))html=html.replace(/<link rel="stylesheet"[^>]*>/,()=>"<style>"+f.source+"</style>");
}
html=html.replace("<head>",()=>"<head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'\">");
await writeFile(resolve(dir,"preview.html"),html);
const url=pathToFileURL(resolve(dir,"preview.html")).href;
let browser;
try{
  browser=await chromium.launch({channel:"chrome",headless:true});
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror",e=>console.error(String(e)));
  page.on("console",m=>{if(m.type()==="error")console.error(m.text().slice(0,250));});
  const button=(name)=>page.getByRole("button",{name});
  const radio=(name)=>page.getByRole("radio",{name});
  for(const width of [1280,768,360,320]){
    await page.setViewportSize({width,height:900});
    await page.goto(url);
    const panel=page.getByRole("dialog",{name:"Database errors"});
    await panel.waitFor();
    await page.getByText(/You don’t need to approve/).waitFor();
    assert.equal(await page.getByRole("dialog").count(),1);
    const pc=radio(/This PC · 11111111/), cloud=radio(/Cloud · 22222222/);
    await pc.waitFor();
    assert.equal(await page.getByRole("radio").count(),4);
    assert.equal(await page.getByRole("radio",{checked:true}).count(),0);
    assert(await radio(/Cloud · 11111111/).isDisabled());
    assert(await radio(/This PC · 22222222/).isDisabled());
    assert(await button("Compare again").isVisible());
    await page.waitForTimeout(320);
    await page.screenshot({path:resolve(dir,"errors-"+width+".png")});
    await pc.check();await cloud.check();
    await button(/Clear selection · 11111111/).click();
    assert(!(await pc.isChecked()) && await cloud.isChecked());
    await pc.check();
    await button(/Compare CLOSED · 22222222/).click();
    await page.getByText("250.00",{exact:true}).waitFor();
    await button("Show all fields").click();
    await page.getByText("Counted card",{exact:true}).waitFor();
    await button("Only differences").click();
    await page.screenshot({path:resolve(dir,"choices-"+width+".png")});
    const wide=await panel.evaluate(el=>[el,...el.querySelectorAll("table, div, th, td")].filter(t=>t.clientWidth>0&&t.scrollWidth>t.clientWidth+1)
      .map(t=>[t.tagName,t.className.slice(0,80),t.scrollWidth,t.clientWidth]));
    assert.deepEqual(wide,[]);
    await button(/Compare CLOSED · 22222222/).click();
    await page.getByText(/Saved uploads ·/).click();
    await page.getByText(/Change #1251/).waitFor();
    await page.getByText(/Saved uploads ·/).click();
    await page.getByText(/Compare saved records ·/).click();
    await button("Inspect Shift variance alerts").click();
    await button("Compare records").click();
    await button(/Compare record sample-1/).click();
    await page.getByText("1.50",{exact:true}).waitFor();
    await page.getByText(/Shift save failed on this PC/).click();
    await page.getByText("Local SQL Server shift commit failed.",{exact:true}).waitFor();
    await page.getByText(/Recorded conflict details/).click();
    await page.getByText(/These are the recorded versions/).waitFor();
    assert(await button("Save 2 choices").isDisabled());
    assert.equal(await page.evaluate(()=>window.saves.length),0);
    await page.getByLabel("Administrator review reason").fill("Synthetic review only");
    await button("Save 2 choices").click();
    await page.getByText(/Decisions saved on this PC/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.saves[0].decisions.map(d=>d.choice)),["pc","cloud"]);
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"detached"});
    await button(/Database errors/).click();
    await button("Compare shifts").click();
    await pc.waitFor();
    assert.equal(await page.getByRole("radio",{checked:true}).count(),0);
    await button("Leave pending").click();
    assert.equal(await page.evaluate(()=>window.saves.length),1);
    console.log("PASS",width,"inline table, selection, clear, expansion, access, automatic status, recorded errors and mock save");
  }
}finally{await browser?.close();}
