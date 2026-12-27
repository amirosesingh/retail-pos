// Isolated review component. No profile, network data or recovery operations.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { chromium } from "@playwright/test";
assert.deepEqual(process.argv.slice(2),["--run"]);
const root=process.cwd(), fixture=resolve(root,"work/comparison-browser");
await mkdir(fixture,{recursive:true});
await writeFile(resolve(fixture,"index.html"),'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><script type="module" src="/fixture.tsx"></script>');
await writeFile(resolve(fixture,"fixture.tsx"),`
import React from "react";
import {createRoot} from "react-dom/client";
import {Link,createRouter,RouterProvider,createRootRoute,createRoute} from "@tanstack/react-router";
import {RecordComparison} from "@/platforms/windows/components/RecordComparison";
import "@/styles.css";
window.reads=0;
const read=async({recordTable:table,cursor})=>{
  window.reads++;
  if(table==="pin_attempts")return {ok:true,restricted:true};
  if(table==="products")return {ok:false};
  if(table==="audit_logs")return {ok:true,table,checked:cursor?0:100,phase:cursor?"pc":"cloud",
    next:cursor?null:"batch",items:cursor?[]:Array.from({length:100},(_,i)=>({reference:"audit-"+i,side:"cloud",differences:[]}))};
  const items=Array.from({length:12},(_,i)=>({reference:'demo-'+i,at:'2026-12-27T11:23:00Z',side:'both',
    differences:[{field:'variance_total',pc:'1.30',cloud:'9.75'},{field:'message'}]}));
  if(cursor)return {ok:true,items:[{reference:'unpaired',side:'pc',differences:[]}],table,checked:13,phase:"pc",next:null};
  return {ok:true,items,table,checked:12,phase:"cloud",next:"pc-keys"};
};
const entries=[{table:'shift_variance_alerts',local:'13',cloud:'12'},{table:'pin_attempts',local:'10',cloud:'8'},
  {table:'audit_logs',local:'0',cloud:'100'},
  {table:'products',local:'2147',cloud:'2166'},{table:'drawer_events',reason:'Waiting for Shifts'}];
const rootRoute=createRootRoute();
const home=createRoute({getParentRoute:()=>rootRoute,path:'/',component:()=>
  <main className="mx-auto max-w-2xl p-4"><div className="rounded-xl border p-3">
    <RecordComparison entries={entries} recovering="drawer_events" read={location.search.includes('cashier')?undefined:read}/></div></main>});
const shifts=createRoute({getParentRoute:()=>rootRoute,path:'/shifts',component:()=> <p>Shifts page</p>});
const router=createRouter({routeTree:rootRoute.addChildren([home,shifts])});
createRoot(document.querySelector('#app')).render(<RouterProvider router={router}/>);
`);
let server,browser;
try{
  server=await createServer({configFile:false,root:fixture,envDir:false,plugins:[tailwind(),react()],
    cacheDir:resolve(fixture,"cache"),resolve:{alias:{"@":resolve(root,"src")}},
    server:{host:"127.0.0.1",port:0,fs:{allow:[root]}}});
  await server.listen();
  const url=server.resolvedUrls.local[0];
  browser=await chromium.launch({channel:"chrome",headless:true});
  const page=await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.route("**/*",route=>route.request().url().startsWith(url)?route.continue():route.abort());
  const errors=[];
  page.on("pageerror",err=>{errors.push(err.message);console.error(err.message);});
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  for(const width of [320,360,768,1280]){
    await page.setViewportSize({width,height:820});
    await page.goto(url);
    await click("Inspect Shift variance alerts");
    assert.equal(await page.evaluate(()=>window.reads),0);
    await click("Compare records");
    await page.getByRole("button",{name:"Compare record demo-0",exact:true}).press("Enter");
    await page.getByText("9.75",{exact:true}).waitFor();
    await page.getByText("Different · protected").waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:resolve(fixture,"review-"+width+".png")});
    await click("Include unmatched · 13");
    await click("Next");
    await click("Compare record unpaired");
    await page.getByText(/No match in the other snapshot/).waitFor();
    await click("Inspect Pin attempts");await click("Compare records");
    await page.getByText(/separate access/).waitFor();
    await click("Inspect Products");await click("Compare records");
    await page.getByRole("alert").waitFor();
    await click("Inspect Drawer events");
    assert(await page.getByRole("button",{name:"Compare records"}).isDisabled());
    await click("Inspect Audit log");await click("Compare records");
    await page.getByText(/next batch replaces/).waitFor();
    await click("Check next batch");
    await page.getByText(/Earlier batches had 100/).waitFor();
    assert.equal(await page.getByText("Include unmatched · 100").count(),0);
    await click("Inspect Shift variance alerts");
    await page.getByRole("link",{name:"Open Shifts"}).click();
    await page.getByText("Shifts page").waitFor();
    await page.goto(url+"?cashier");
    await page.getByText("Shift variance alerts").waitFor();
    assert.equal(await page.getByRole("button").count(),0);
    console.log("PASS",width,"inspection, expansion, permissions, unmatched, protected, failure and Shifts navigation");
  }
  assert.deepEqual(errors,[]);
}finally{await browser?.close();await server?.close();}
