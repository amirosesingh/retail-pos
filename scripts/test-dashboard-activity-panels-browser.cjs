"use strict";
// Mounted production routes/components and real tables/receipt dialogs with
// controlled report/provider snapshots. No live profile, data or remote traffic.
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const { pathToFileURL } = require("node:url"), { chromium } = require("@playwright/test");
assert.deepEqual(process.argv.slice(2), ["--run"]);
(async () => {
  const root = process.cwd(), dir = path.join(root, ".tmp", "dashboard-activity-ui"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/.tmp/dashboard-activity-ui/main.tsx"></script></body></html>');
  fs.writeFileSync(path.join(dir, "mock.tsx"), `
import React,{useSyncExternalStore}from'react';
const get=()=>window.fixture.state,subscribe=fn=>{window.fixture.listeners.add(fn);return()=>window.fixture.listeners.delete(fn)};
const useSnapshot=()=>useSyncExternalStore(subscribe,get,get);
const stores=[{id:'A',code:'A',name:'Shop A',groupId:'one',active:true},{id:'B',code:'B',name:'Shop B',groupId:'two',active:true}];
const settings={receipt:{},tax:{},integrations:{},visibility:{hidden:{}}};
export const money=value=>Number(value).toFixed(2);export const stockAt=()=>0;
export const usePos=()=>{const s=useSnapshot();return{ready:s.ready,loadPhase:s.ready?'ready':'loading',currentStore:stores.find(x=>x.id===s.branch),stores,allStores:stores,state:{stores,products:s.products??[],members:[],sales:s.sales,transfers:[],shifts:[],settings}}};export const usePosOptional=usePos;
export const useAuth=()=>{const s=useSnapshot();return{ready:s.authReady,isAdmin:!!s.admin,user:s.signedIn?{staffId:s.actor,name:'Fixture',role:'cashier',permissions:{can_view_sales_reports:true}}:null,terminalStoreId:s.terminal,canSwitchStores:!s.terminal,can:flag=>s.denyInventory&&flag==="can_view_inventory"?false:!!s.admin||['can_view_sales_reports','can_view_inventory'].includes(flag)}};export const useAuthOptional=useAuth;
export const useReportSales=(_seed,ids)=>{const s=useSnapshot();return{sales:s.sales.filter(x=>ids.includes(x.storeId)),loading:s.loading,refreshing:s.refreshing,error:s.error}};
export const useAllShopsLifetime=()=>({totals:{},loading:false});
export const useDrawerEvents=()=>useSnapshot().drawer;
export const useSponsorshipTotals=()=>({rows:[],loading:false,error:false});
export const useQuery=()=>{const s=useSnapshot();return{data:s.board,isLoading:s.loading,isFetching:s.loading||s.refreshing,isError:!!s.error,error:s.error?new Error(s.error):null,refetch:()=>{window.fixture.retries++}}};
export const AppShell=({children})=><div data-fixture-shell>{children}</div>;
export const useVisibility=()=>({visible:()=>true,visibleRoute:()=>!get().hideReceipts});
export const terminalRuntimePlatform=()=> 'web';export const localDb=()=>null;export const effectiveDatabaseMode=()=> 'online';
export const sessionEpoch=()=>get().epoch;export const supabaseConfig=()=>({url:'https://'+get().profile+'.example.invalid'});
export const supabaseExternal={from:()=>{throw new Error('Unexpected database read in fixture')}};
const profile={tableViews:{}};export const usePersonalAppearance=()=>({profile,editable:true,update:()=>{window.fixture.preferenceWrites++}});
export const useUserPermissions=()=>({requirePermission:async()=>false});export const logger={log:()=>{}};export const notifyError=()=>{};
`);
  fs.writeFileSync(path.join(dir, "main.tsx"), `
import React from'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';import{Route as Dashboard}from'@/routes/dashboard';import{Route as Board}from'@/routes/analytics';import{setPosTimeZone}from'@/lib/time-zone';import'@/styles.css';import{Route as All}from'@/routes/all-shops';import'@/platforms/web/components/pos/home-overview.css';
setPosTimeZone('UTC');const today=new Date().toISOString().slice(0,10),at=today+'T04:00:00Z';
const bill=id=>({id:'sale'+id,receiptNo:'TEST-'+id,shiftId:'shift'+id,storeId:id,storeName:'Shop '+id,createdAt:at,cashier:'Cashier '+id,method:'split',memberId:null,pointsEarned:0,subtotal:20,discount:0,total:20,tax:0,roundingAdjustment:0,paid:20,change:0,lines:[{productId:'p',name:'Fixture item',qty:1,price:20,cost:5}],payments:[{id:'p1'+id,method:'cash',amount:10},{id:'p2'+id,method:'card',amount:10}],refunded:false});
const drawer=id=>({id:'drawer'+id,at,storeId:id,staffName:'Cashier '+id,role:'cashier',reason:'Count drawer '+id,note:'Synthetic event',approvedBy:'Fixture supervisor'});
const emptyBoard={storeDays:[],itemDays:[],bills:[],storeNames:{A:'Shop A',B:'Shop B'},liveStoreIds:['A','B']};
const activeBoard={...emptyBoard,storeDays:[{store_id:'A',sale_day:today,sale_month:today.slice(0,7),bills:1,revenue:20,cost:5,profit:15,discount:0,foc_value:0,units:1}],
itemDays:[{store_id:'A',sale_day:today,product_id:'p',product_name:'Fixture item',product_category:'Shoes',units:1,revenue:20,cost:5,profit:15}],bills:[{store_id:'A',created_at:at,total:20,discount_amount:0,coupon_discount:0}],hourlyRows:[{store_id:"A",hour:4,bills:1,revenue:20,cost:5,profit:15}]};
window.fixture={setPosTimeZone,listeners:new Set(),retries:0,preferenceWrites:0,documentToken:crypto.randomUUID(),bill,drawer,emptyBoard,activeBoard,
state:{branch:'A',ready:false,loading:true,refreshing:false,error:'',actor:'one',epoch:1,profile:'one',authReady:true,signedIn:true,terminal:null,sales:[bill('A'),bill('B')],drawer:[drawer('A'),drawer('B')],board:activeBoard},
patch(value){flushSync(()=>{this.state={...this.state,...value};for(const fn of this.listeners)fn()})}};
const kind=new URLSearchParams(location.search).get('page');
import{createRouter,createMemoryHistory,createRootRoute,createRoute,RouterProvider}from'@tanstack/react-router';
const rootRoute=createRootRoute();
const routes=[['dashboard',Dashboard],['all-shops',All],['analytics',Board]].map(([path,route])=>createRoute({getParentRoute:()=>rootRoute,path,
  preloadStaleTime:0,loader:{staleReloadMode:"blocking",handler:({preload})=>preload?undefined:window.fixture.beforePage?.(path)},component:route.options.component}));
const router=createRouter({routeTree:rootRoute.addChildren(routes),history:createMemoryHistory({initialEntries:[kind==='all'?'/all-shops':kind==='board'?'/analytics':'/dashboard']})});
createRoot(document.getElementById('root')).render(<RouterProvider router={router}/>);
`);
  const names = ["@/lib/use-all-shops-lifetime", "@/lib/pos-store", "@/lib/pos-auth", "@/lib/use-report-sales", "@/lib/drawer-events", "@/lib/use-sponsorship-totals", "@tanstack/react-query", "@/platforms/web/components/pos/AppShell", "./AppShell",
    "@/lib/ui-visibility", "@/core/activation/terminal-platform", "@/core/local-db/local-db", "@/core/local-db/db-mode", "./session-epoch", "./external-supabase-config", "@/integrations/supabase/external-client",
    "@/lib/personal-appearance", "@/lib/pos-permissions", "@/lib/audit-log", "@/lib/notify"];
  const { createServer } = await import("vite"), react = (await import("@vitejs/plugin-react")).default, tailwind = (await import("@tailwindcss/vite")).default;
  const { popupRuntimeAliases } = await import(pathToFileURL(path.join(root, "scripts/popup-runtime-aliases.mjs")).href);
  let server, browser; const errors = [], remote = [];
  try {
    server = await createServer({ configFile: false, envDir: false, root, cacheDir: path.join(dir, ".vite"), plugins: [react(), tailwind()], resolve: { alias: [...names.map(find => ({ find, replacement: path.join(dir, "mock.tsx") })), ...popupRuntimeAliases(), { find: "@", replacement: path.join(root, "src") }] }, server: { host: "127.0.0.1", port: 0, fs: { allow: [root, fs.realpathSync(path.join(root, "node_modules"))] } }, logLevel: "error" });
    await server.listen(); const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--disable-gpu"] });
    const open = async (kind, width) => {
      const page = await browser.newPage({ timezoneId:"Asia/Brunei", viewport: { width, height: 900 }, hasTouch: width < 1000, reducedMotion: "reduce" });
      page.on("pageerror", error => {console.error(error.message);errors.push(error.message)});
      await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : (remote.push(route.request().url()), route.abort()));
      await page.goto(`${origin}/.tmp/dashboard-activity-ui/index.html?page=${kind}`);
      await page.waitForFunction(() => Boolean(window.fixture)); return page;
    };
    const patch = (page, value) => page.evaluate(value => window.fixture.patch(value), value);
    const titles = ["Cashier review · today", "Cash drawer opens without a sale", "Split payments today"];
    const absent = async page => { for (const name of titles) assert.equal(await page.getByRole("heading", { name, exact: true }).count(), 0, `unexpected ${name}`); };
    for (const width of [1440, 390]) {
      const page = await open("dashboard", width); await page.getByRole("heading", { name: "Live dashboard · Shop A", exact: true }).waitFor();
      await absent(page); await page.evaluate(() => { window.fixture.shell = document.querySelector("[data-fixture-shell]"); window.fixture.token = window.fixture.documentToken; });
      await patch(page, { ready: true, loading: false, sales: [], drawer: [] }); await absent(page);
      assert.equal(await page.getByText(/No trading totals/).count(),0);
      assert.equal(await page.getByRole("region",{name:"Revenue summary",exact:true}).count(),0);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.evaluate(() => window.fixture.patch({ sales: [window.fixture.bill('A'), window.fixture.bill('B')], drawer: [window.fixture.drawer('A'), window.fixture.drawer('B')] }));
      const firstCard=page.getByRole("region",{name:"Revenue summary",exact:true}).locator("[data-trading-card]").first();
      await firstCard.waitFor();
      assert.equal(await firstCard.evaluate(el=>getComputedStyle(el).animationName),"home-sale-enter");
      await page.emulateMedia({reducedMotion:"reduce"});
      assert.equal(await firstCard.evaluate(el=>getComputedStyle(el).animationName),"none");
      await page.emulateMedia({reducedMotion:"no-preference"});
      for(const name of titles)assert.equal(await page.getByRole("heading",{name,exact:true}).count(),0,"closed activity hides every table");
      const revealActivity = async () => {
        const activity=page.getByText("Today’s activity",{exact:true});
        await activity.waitFor();
        if (!await activity.evaluate(node=>node.parentElement.open)) await activity.click();
      };
      await revealActivity();
      for (const name of titles) await page.getByRole("heading", { name, exact: true }).waitFor();
      const reveal = await page.getByRole("heading", { name: titles[0], exact: true }).locator("xpath=ancestor::section[1]").evaluate(node => getComputedStyle(node).animationName);
      assert.notEqual(reveal, "none", "positive activity should use the existing reveal animation");
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(await page.getByText("Count drawer B", { exact: true }).count(), 0);
      const search = page.getByLabel("Search bill number for Cashier A", { exact: true }); await search.fill("missing");
      await page.getByText("No bills match this number.", { exact: true }).waitFor(); await search.fill("");
      await page.getByRole("button", { name: "Open bill TEST-A", exact: true }).click(); await page.getByRole("dialog", { name: "Bill TEST-A", exact: true }).waitFor();
      await page.keyboard.press("Escape"); await page.getByRole("dialog", { name: "Bill TEST-A", exact: true }).waitFor({ state: "hidden" });
      const drawerPanel = page.getByRole("heading", { name: titles[1], exact: true }).locator("xpath=ancestor::section[1]");
      await drawerPanel.getByRole("button", { name: "Columns", exact: true }).click(); await page.getByRole("dialog", { name: "Visible columns" }).waitFor(); await page.keyboard.press("Escape");
      await page.screenshot({ path: path.join(dir, `dashboard-activity-${width}.png`), fullPage: true });
      assert.equal(await page.evaluate(() => window.fixture.preferenceWrites), 0, "visibility must not change saved table preferences");
      await patch(page, { ready: false, loading: true, sales: [], drawer: [] }); for (const name of titles) assert.equal(await page.getByRole("heading", { name, exact: true }).count(), 1);
      await drawerPanel.getByRole("button", { name: "Columns", exact: true }).click(); await page.getByRole("dialog", { name: "Visible columns" }).waitFor();
      await patch(page, { ready: true, loading: false, error: "Scoped report read refused" });
      assert.equal(await page.getByRole("dialog", { name: "Visible columns" }).count(), 0, "departing empty panel left a portalled column dialog behind");
      await page.getByRole("alert").filter({ hasText: "Scoped report read refused" }).waitFor();
      await page.getByText("Showing last confirmed activity; the sales refresh did not complete.", { exact: true }).waitFor();
      assert.equal(await page.getByRole("heading", { name: titles[0], exact: true }).count(), 1); assert.equal(await page.getByRole("heading", { name: titles[2], exact: true }).count(), 1);
      assert.equal(await page.getByRole("heading", { name: titles[1], exact: true }).count(), 0);
      await patch(page, { error: "", sales: [], drawer: [] }); await absent(page);
      await page.evaluate(() => window.fixture.patch({ sales: [window.fixture.bill('A')], drawer: [window.fixture.drawer('A')] }));
      await revealActivity();
      await page.getByRole("button", { name: "Open bill TEST-A", exact: true }).click();
      await page.getByRole("dialog", { name: "Bill TEST-A", exact: true }).waitFor();
      await page.evaluate(() => window.fixture.patch({ branch: 'B', ready: false, loading: true, sales: [window.fixture.bill('A'),window.fixture.bill('B')], drawer: [window.fixture.drawer('A'),window.fixture.drawer('B')] }));
      await absent(page); assert.equal(await page.getByRole("dialog").count(), 0, "old receipt popup survived scope departure");
      await patch(page, { ready: true, loading: false }); await revealActivity(); for (const name of titles) await page.getByRole("heading", { name, exact: true }).waitFor();
      assert.equal(await page.getByText("Count drawer A", { exact: true }).count(), 0); assert.equal(await page.getByRole("button", { name: "Open bill TEST-A", exact: true }).count(), 0);
      await page.evaluate(() => window.fixture.patch({ actor:'two',epoch:2,ready:false,loading:true })); await absent(page);
      await page.evaluate(() => window.fixture.patch({ ready:true,loading:false,terminal:'A',branch:'B',sales:[window.fixture.bill('B')],drawer:[window.fixture.drawer('B')] })); await absent(page);
      assert(await page.evaluate(() => window.fixture.shell === document.querySelector('[data-fixture-shell]') && window.fixture.token === window.fixture.documentToken && performance.getEntriesByType('navigation').length === 1));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: path.join(dir, `dashboard-empty-${width}.png`), fullPage: true }); await page.close();

      const board = await open("board", width); await board.getByRole("heading", { name: "Live Business Board", exact: true }).waitFor();
      const categoryTitles = ["Top categories — all shops combined", "Top categories per shop"];
      const emptyCategories = async () => { for (const name of categoryTitles) assert.equal(await board.getByRole("heading", { name, exact: true }).count(), 0); };
      await emptyCategories(); await board.evaluate(() => window.fixture.patch({ ready: true, loading: false, board: window.fixture.emptyBoard })); await emptyCategories();
      await board.evaluate(() => window.fixture.patch({ board: window.fixture.activeBoard })); await board.getByText("Category performance",{exact:true}).click(); for (const name of categoryTitles) await board.getByRole("heading", { name, exact: true }).waitFor();
      assert.equal(await board.getByText("No category sales", { exact: true }).count(), 0);
      await board.getByRole("button", { name: /Shoes.*item/ }).first().click(); await board.getByRole("heading", { name: "Items in Shoes", exact: true }).waitFor();
      await board.screenshot({ path: path.join(dir, `board-category-activity-${width}.png`), fullPage: true });
      await patch(board, { error: "Board report refused" }); await board.getByText(/Board report refused/).first().waitFor();
      for (const name of categoryTitles) assert.equal(await board.getByRole("heading", { name, exact: true }).count(), 1);
      await board.getByRole("button", { name: "Retry", exact: true }).click(); assert.equal(await board.evaluate(() => window.fixture.retries), 1);
      await board.evaluate(() => window.fixture.patch({ error: '',board: window.fixture.emptyBoard })); await emptyCategories(); assert.equal(await board.getByRole("heading", { name: "Items in Shoes", exact: true }).count(), 0);
      assert.equal(await board.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); await board.close();
      console.log(`PASS ${width}px mounted Dashboard/Board: unknown/empty hiding, live arrival/departure, scoped snapshots, truthful errors, receipt/columns actions and native branch lock`);
    }
    for (const width of [390, 800, 1440, 1920]) {
      for (const kind of ["dashboard", "all", "board"]) {
        const page = await open(kind, width);
        page.setDefaultTimeout(5000);
        const stockProducts = [
          {id:"x",name:"Test tea",barcode:"T",sku:"x",category:"Tea",stockByStore:{A:2,B:4},cost:5,price:7,reorderLevel:3},
          {id:"y",name:"Old tea",barcode:"Y",sku:"y",category:"Tea",archived:true,ownerStoreId:"A",stockByStore:{A:-1,B:88},cost:90,price:100,reorderLevel:3},
          {id:"z",name:"Empty",barcode:"Z",sku:"z",category:"Tea",archived:true,ownerStoreId:"A",stockByStore:{A:0},cost:90,price:100,reorderLevel:3},
        ];
        await patch(page, { ready:true, loading:false, admin:true, products:stockProducts });
        const graph = page.getByRole("region", {name:"Trading graphs"});
        const button = name => graph.getByRole("button",{name,exact:true});
        const slider = graph.getByRole("slider");
        await graph.getByRole("heading",{name:"Daily sales",exact:true}).waitFor();
        assert.equal(await button("Previous graph").count(), 0);
        assert.equal(await page.getByRole("button",{name:/^(Refresh|Export Excel)$/}).count(),0);
        assert.equal(await page.locator("h1").evaluate(el=>el.getBoundingClientRect().height),1,"active Home tab is the visible page title");
        assert.equal(await page.locator("nav[aria-label='Home pages'] [aria-current]").count(),1);
        // Measure the real cards, not just the presence of a CSS class.
        const sizes=await page.evaluate(()=>{
          const el=document.querySelector(".home-tile");
          const rect=el.getBoundingClientRect(), css=getComputedStyle(el);
          const value=el.querySelector(".numeric");
          const panel=el.closest(".home-overview"), styles=getComputedStyle(panel);
          return {pageWidth:panel.getBoundingClientRect().width,border:styles.borderTopWidth,
            corner:styles.borderTopLeftRadius,bottom:getComputedStyle(panel.querySelector(".home-frame")).paddingBottom,
            inset:rect.left,width:rect.width,height:rect.height,gap:getComputedStyle(el.parentElement).columnGap,
            number:getComputedStyle(value).fontSize,overflow:document.documentElement.scrollWidth>innerWidth,
            radius:css.borderTopLeftRadius};
        });
        assert.equal(sizes.overflow,false);
        if(kind==="board"){
          const financial=page.getByText("More financial charts",{exact:true});
          const category=page.getByText("Category performance",{exact:true});
          const first=await financial.boundingBox(),next=await category.boundingBox();
          assert(first&&next&&next.y>=first.y+first.height,"financial and category controls must not overlap at "+width);
        }
        assert.equal(sizes.pageWidth,width);
        assert.equal(sizes.border,"0px");
        assert.equal(sizes.corner,"0px");
        assert.equal(sizes.bottom,"22px");
        const inset=width<720?12:Math.min(32,Math.max(18,width*0.017));
        assert(Math.abs(sizes.inset-inset)<0.1,"cards align to the full-page gutter");
        assert.equal(sizes.gap,"10px");
        assert.equal(sizes.radius,"22px");
        assert.equal(Math.round(parseFloat(sizes.number)),width===390?17:width===800?18:23);
        if(width===390)assert(Math.abs(sizes.width-165)<1,"two phone cards with a swipe cue");
        if(width>=1440&&kind==="all")assert(Math.abs(sizes.width-(width-2*inset-40)/5)<1,"five desktop cards fill one row");
        assert(sizes.height>=(width===390?93:112)&&sizes.height<=(width===390?115:135));
        // CSS color transitions need to settle before reading the new palette.
        const checkTheme=async(theme,bg,accent)=>{
          await page.evaluate(theme=>{
            const root=document.documentElement;
            root.classList.toggle("dark",theme==="dark");
            root.dataset.posTheme=theme==="emerald"?"emerald":"vibrant";
          },theme);
          await page.waitForFunction(([background,primary])=>{
            const main=document.querySelector(".home-overview");
            return getComputedStyle(main).backgroundColor===background &&
              getComputedStyle(main.querySelector(".home-tile .numeric")).color===primary;
          },[bg,accent]);
        };
        await checkTheme("dark","rgb(16, 23, 35)","rgb(149, 184, 255)");
        await checkTheme("emerald","oklch(0.985 0.008 155)","oklch(0.52 0.145 158)");
        await checkTheme("light","rgb(245, 248, 254)","rgb(37, 92, 227)");
        await page.evaluate(()=>delete document.documentElement.dataset.posTheme);
        const isDashboard = kind === "dashboard";
        const showStock = page.getByRole("button",{name:"Current stock by shop",exact:true});
        if(!isDashboard) await showStock.click();
        const area = page.getByRole("region",{name:isDashboard?"Stock · Shop A":"Current stock by shop",exact:true});
        await area.getByText("1 negative",{exact:true}).waitFor();
        await patch(page,{products:stockProducts.map(p=>p.id==="y"?{...p,stockByStore:{A:0}}:p)});
        await area.getByText("2 zero",{exact:true}).waitFor();
        assert.equal(await area.getByText("1 negative",{exact:true}).count(),0);
        await patch(page,{products:stockProducts});
        await area.getByText("1 negative",{exact:true}).waitFor();
        if(!isDashboard) await showStock.click();
        if(kind!=="dashboard"){
          const toggle=page.getByRole("button",{name:"Current stock by shop",exact:true});
          const stock=page.getByRole("region",{name:"Current stock by shop",exact:true});
          await toggle.click();await stock.waitFor();
          const inspect=shop=>stock.getByRole("button",{name:"Details · Stock · Shop "+shop,exact:true});
          await inspect("A").click();
          const detail=stock.getByRole("region",{name:"Stock · Shop A details"});
          await detail.getByText(/14\.00/).waitFor();
          await detail.getByText(/10\.00/).first().waitFor();
          await detail.getByText("Archived units",{exact:true}).waitFor();
          await detail.getByText("-1",{exact:true}).waitFor();
          assert.equal(await stock.getByText("1 negative",{exact:true}).count(),1);
          assert.equal(await stock.getByText("1 zero",{exact:true}).count(),1);
          assert.equal(await stock.locator(".home-tile").count(),2);
          await inspect("B").click();
          const other=stock.getByRole("region",{name:"Stock · Shop B details"});
          await other.getByText(/28\.00/).waitFor();
          await other.getByText("4",{exact:true}).waitFor();
          await patch(page,{admin:false});
          assert.equal(await stock.getByText(/Purchase cost|Retail value|Potential profit/).count(),0);
          assert.equal(await stock.locator(".home-card-detail").count(),0);
          await patch(page,{admin:true,terminal:"A"});
          assert.equal(await inspect("B").count(),0,"registered terminal only sees its stock");
          await patch(page,{terminal:null,denyInventory:true});
          assert.equal(await toggle.count(),0,"revoking inventory access removes the stock comparison");
          await patch(page,{denyInventory:false,ready:false});
          assert.equal(await stock.count(),0,"no stale or zero stock before confirmed inventory");
          await patch(page,{ready:true});
          assert.equal(await toggle.getAttribute("aria-expanded"),"false","restoring permission leaves details closed");
          await graph.getByRole("heading",{name:"Daily sales",exact:true}).waitFor();
        }
        // Each Home view owns its rows. Pinning, hiding, restoring and
        // expanding a card must stay local to the row and the signed-in session.
        const labels=kind==="dashboard"?["Revenue summary","Stock · Shop A"]:
          kind==="all"?["Selected-period shop totals","Cluster collections","Shop summaries"]:
          ["Business totals","Revenue share"];
        for(const label of labels){
          // The dialog hides background regions from assistive technology.
          const row=page.locator('section[aria-label="'+label+'"]');
          await row.waitFor();
          const tiles=row.locator(".home-tile");
          const count=await tiles.count();
          assert(count>0);
          assert.equal(await row.locator(".home-tile:has(.home-detail-toggle, [data-profit-toggle])").count(),count,"tap every card in "+label);
          assert.equal(await tiles.evaluateAll(nodes=>new Set(nodes.map(el=>el.offsetTop)).size),1,"one horizontal row");
          await row.getByRole("button",{name:/^Hide summary/}).click();
          assert.equal(await tiles.count(),0);
          await row.getByRole("button",{name:/^Show summary/}).click();
          await row.getByRole("button",{name:"Choose cards",exact:true}).click();
          const chooser=page.getByRole("dialog",{name:/^Choose cards/});
          const pin=chooser.getByRole("button",{name:/^Pin /}).last();
          const title=(await pin.getAttribute("aria-label")).slice(4);
          await pin.click();
          assert.equal(await tiles.first().locator(".home-detail-toggle").getAttribute("aria-label"),"Details · "+title);
          await chooser.getByRole("switch",{name:title,exact:true}).click();
          assert.equal(await tiles.count(),count-1);
          await chooser.getByRole("button",{name:"Restore all cards"}).click();
          await page.keyboard.press("Escape");
          await chooser.waitFor({state:"hidden"});
          assert.equal(await tiles.count(),count);
        }
        if(kind==="dashboard"){
          const stock=page.getByRole("region",{name:"Stock · Shop A",exact:true});
          await stock.getByText("1 zero",{exact:true}).waitFor();
          await stock.getByText("1 negative",{exact:true}).waitFor();
          for(const title of ["Products and categories","Stock alerts","On-hand units","Purchase cost value","Total unit cost value","Retail value","Potential profit"]){
            await stock.getByRole("button",{name:"Details · "+title,exact:true}).click();
            const detail=stock.getByRole("region",{name:title+" details",exact:true});
            await detail.waitFor();
            if(title==="On-hand units")await detail.getByText("-1",{exact:true}).waitFor();
            if(title==="Retail value")await detail.getByText(/14\.00/).waitFor();
            await detail.getByRole("button",{name:"Close details"}).click();
          }
          await stock.getByRole("button",{name:"Details · Purchase cost value",exact:true}).click();
          await patch(page,{admin:false});
          assert.equal(await stock.getByText(/Purchase cost value/i).count(),0);
          assert.equal(await stock.locator(".home-card-detail").count(),0);
          await patch(page,{admin:true});
        }
        if(kind==="dashboard"){
          await page.getByRole("button",{name:"Details · Sales collected today",exact:true}).click();
          const panel=page.getByRole("region",{name:"Sales collected today details"});
          await panel.getByRole("button",{name:"View 1 bill",exact:true}).waitFor();
          await panel.getByRole("button",{name:"Close details"}).click();
        }
        if(kind!=="dashboard"){
          await page.getByRole("button",{name:"Details · Shop A",exact:true}).click();
          const panel=page.getByRole("region",{name:"Shop A details"});
          await panel.getByRole("button",{name:"View 1 bill",exact:true}).click();
          const bills=page.getByRole("dialog",{name:"Bills by hour"});
          await bills.getByText(/1 bill · .*20.00 collected/).waitFor();
          assert.equal(await bills.getByText("TEST-B",{exact:true}).count(),0);
          await bills.getByRole("button",{name:"Close",exact:true}).click();
          await panel.getByRole("button",{name:"View only this shop"}).click();
          await page.getByRole("button",{name:"Shops and clusters · Shop A",exact:true}).waitFor();
          const stockToggle=page.getByRole("button",{name:"Current stock by shop",exact:true});
          await stockToggle.click();
          await page.getByRole("button",{name:"Details · Stock · Shop A",exact:true}).waitFor();
          assert.equal(await page.getByRole("button",{name:"Details · Stock · Shop B",exact:true}).count(),0);
          await stockToggle.click();
          await page.getByRole("button",{name:"Show all shops"}).click();
          const chooser=page.getByRole("button",{name:/^Shops and clusters · /});
          await chooser.click();
          const picker=page.getByRole("dialog",{name:"Shops and clusters"});
          await picker.getByLabel("Find shop or cluster").fill("Shop B");
          await picker.getByRole("button",{name:"Shop B B",exact:true}).click();
          await picker.getByText("1 of 2 shops").waitFor();
          await picker.getByRole("button",{name:"Done"}).click();
          await page.getByRole("button",{name:"Show all shops"}).click();
          await page.getByRole("button",{name:"Shops and clusters · All shops"}).waitFor();
          await graph.getByRole("heading",{name:"Daily sales",exact:true}).waitFor();
        }
        const days = await page.evaluate(()=>new Date(window.fixture.bill("A").createdAt).getUTCDate());
        assert.equal(await slider.getAttribute("aria-valuemax"),String(days));
        await slider.press("End");
        await graph.locator(`rect[data-index="${days-1}"]`).first().waitFor({state:"attached"});
        await graph.screenshot({path:path.join(dir,kind+"-graph-"+width+".png")});
        assert.equal(await graph.evaluate(el=>el.scrollWidth>el.clientWidth+1),false,kind+" "+width);
        if (kind==="all") {
          const bars = await graph.locator(`rect[data-index="${days-1}"]`).evaluateAll(nodes=>nodes.map(n=>[n.x.baseVal.value,n.width.baseVal.value,n.getAttribute("fill")]));
          assert.equal(bars.length,2);
          assert(bars[0][0]+bars[0][1]<=bars[1][0]); assert.notEqual(bars[0][2],bars[1][2]);
          await button("By cluster").click();
          assert.equal(await graph.locator("tbody tr").count(),2);
          await button("By shop").click(); await button("Shop A").click();
          assert.equal(await graph.locator("[data-shop]").count(),1);
          await button("Show all").click();
          assert.equal(await graph.locator("[data-shop]").count(),2);
        }
        if (width < 1000) {
          const area = await slider.boundingBox();
          await page.touchscreen.tap(area.x+area.width/2,area.y+50);
          assert(days===1 || Number(await slider.getAttribute("aria-valuenow")) < days, "touch selects an earlier day");
          await slider.press("End");
        }
        await slider.press("ArrowLeft");
        await button("Line chart").click();
        assert.equal(await slider.getAttribute("aria-valuenow"),String(Math.max(1,days-1)));
        assert.equal(await graph.locator("rect[data-index]").count(),0);
        const box=await slider.boundingBox();
        await page.mouse.move(box.x+45,box.y+50);
        assert.equal(await slider.getAttribute("aria-valuenow"),"1");
        await page.mouse.move(0,0);
        assert.equal(await slider.getAttribute("aria-valuenow"),String(Math.max(1,days-1)));
        await slider.press("End");
        await button("What does this graph show?").click();
        await graph.getByText(/includes tax and receipt rounding/).waitFor();
        await button("Next graph").click();
        await graph.getByRole("heading",{name:"Net sales & gross profit",exact:true}).waitFor();
        if (width===390) {
          await graph.locator(".hg-reading").evaluate(el=>{
            const start=new Touch({identifier:1,target:el,clientX:200,clientY:50});
            const end=new Touch({identifier:1,target:el,clientX:300,clientY:50});
            el.dispatchEvent(new TouchEvent("touchstart",{bubbles:true,touches:[start]}));
            el.dispatchEvent(new TouchEvent("touchend",{bubbles:true,touches:[],changedTouches:[end]}));
          });
          await graph.getByRole("heading",{name:"Daily sales",exact:true}).waitFor();
          await button("Next graph").click();
        }
        await button("Next graph").click();
        await graph.getByRole("heading",{name:"Bills by hour",exact:true}).waitFor();
        await button("Explore hours").click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button",{name:/^4am /}).click();
        await button(kind==="dashboard"?"View 1 bill":"View 2 bills").click();
        await dialog.getByRole("heading",{name:"Bills by hour"}).waitFor();
        assert.equal(await dialog.getByRole("button",{name:"04:00"}).getAttribute("aria-pressed"),"true");
        await page.keyboard.press("Escape");
        await button("All hours").click(); assert.equal(await slider.getAttribute("aria-valuenow"),"0");
        await button("Next graph").click();
        await graph.getByRole("heading",{name:"Gross profit by hour",exact:true}).waitFor();
        assert.equal(await button("Next graph").count(),0);
        if (kind==="dashboard") assert.equal(await page.locator(".home-period").count(),0);
        if (kind==="all") {
          await page.locator(".home-period").getByRole("button",{name:"Today",exact:true}).click();
          await graph.getByRole("heading",{name:"Sales by hour",exact:true}).waitFor();
          assert.equal(await slider.getAttribute("aria-valuemax"),"24");
          assert.equal(await graph.getByLabel("Comparison period").inputValue(),"-1");
        }
        await patch(page,{admin:false,hideReceipts:true});
        assert.equal(await graph.getByText(/Gross profit/).count(),0);
        assert.equal(await graph.getByRole("button",{name:/View .*bill/}).count(),0);
        await page.close();
        console.log("PASS Home graphs",kind,width);
      }
    }
    for (const width of [390,800,1440]) {
      const page = await open("dashboard",width);
      page.setDefaultTimeout(6000);
      await patch(page,{admin:true,ready:true,loading:false});
      const nav=page.getByRole("navigation",{name:"Home pages"});
      const graph=page.getByRole("region",{name:"Trading graphs"});
      await graph.waitFor();
      await graph.getByRole("button",{name:"Line chart",exact:true}).click();
      assert.equal(await page.getByRole("button",{name:/^Trading period/}).count(),0);
      await page.emulateMedia({reducedMotion:"no-preference"});
      await page.evaluate(()=>{
        window.transitions=[];
        document.addEventListener("animationstart",e=>{
          // Card entrances are independent of the two route snapshots.
          if(!["home-depart","home-arrive"].includes(e.animationName))return;
          window.transitions.push([e.animationName,e.pseudoElement,document.documentElement.dataset.homeMotion]);
        });
      });
      // Measure real positions on both sides of a route remount. An animation
      // event alone doesn't prove the underline moved between the labels.
      async function clickTab(name, heading, animate=true) {
        await nav.evaluate((el, name)=>{
          const target=[...el.children].findIndex(child=>child.getAttribute("aria-label")===name);
          const sample=()=>{
            const ink=document.querySelector(".home-ink");
            const labels=ink?.closest("nav")?.children;
            if(!labels?.[target])return;
            const rect=ink.getBoundingClientRect();
            window.tabFrames.push({x:rect.left,w:rect.width,color:getComputedStyle(labels[target]).color,
              target:labels[target].getBoundingClientRect().left});
          };
          window.tabFrames=[];
          const frame=()=>{sample();window.frameId=requestAnimationFrame(frame)};
          frame();
        },name);
        await nav.getByRole("link",{name,exact:true}).click();
        await page.getByRole("heading",{name:heading,exact:true}).waitFor();
        await page.waitForFunction(()=>!document.documentElement.matches(":active-view-transition") &&
          document.querySelector(".home-ink")?.getAnimations().length===0);
        const frames=await page.evaluate(async()=>{
          await new Promise(resolve=>requestAnimationFrame(resolve));
          cancelAnimationFrame(window.frameId);
          return window.tabFrames;
        });
        const first=frames[0],last=frames.at(-1);
        assert(Math.abs(last.x-last.target)<1 && last.w>20,"underline settles under target");
        assert(Math.abs(last.target-first.target)<1,"tab labels must not jump when selected");
        const between=frames.filter(f=>(f.x-first.x)*(last.x-f.x)>1);
        if(animate){
          assert(between.length>=2,`missing intermediate positions ${name} ${width} ${frames.map(f=>f.x)}`);
          assert(between.some(f=>f.color!==first.color && f.color!==last.color),"tab text eases with the line");
        }else assert.equal(between.length,0,"respect reduced motion");
      }
      await clickTab("All Shops","All shops");
      await page.getByRole("heading",{name:"All shops",exact:true}).waitFor();
      await page.waitForFunction(()=>window.transitions.length>=2);
      await page.getByRole("button",{name:/^Trading period/}).click();
      await page.getByRole("button",{name:"7 days",exact:true}).click();
      assert.equal(await graph.getByRole("slider").getAttribute("aria-valuemax"),"7");
      assert.equal(await graph.getByRole("button",{name:"Line chart"}).getAttribute("aria-pressed"),"true");
      const log=await page.evaluate(()=>window.transitions);
      assert(log.some(([n,p,d])=>n==="home-depart" && p.includes("old") && d==="next"));
      assert(log.some(([n,p,d])=>n==="home-arrive" && p.includes("new") && d==="next"));
      await page.waitForFunction(()=>!document.documentElement.matches(":active-view-transition"));
      if(width===390){
        const cards=page.getByRole("region",{name:"Selected-period shop totals cards"});
        await cards.scrollIntoViewIfNeeded();
        const cardsBox=await cards.boundingBox();
        await page.mouse.move(cardsBox.x+200,cardsBox.y+65);await page.mouse.down();
        await page.mouse.move(cardsBox.x+115,cardsBox.y+65,{steps:6});await page.mouse.up();
        await page.waitForFunction(()=>document.querySelector('[aria-label="Selected-period shop totals cards"]').scrollLeft>95);
        assert.equal(await page.locator(".home-card-detail").count(),0,"dragging a card never opens its details");
        assert.equal(await page.getByRole("heading",{name:"All shops",exact:true}).count(),1);
      }
      await graph.getByRole("button",{name:"Next graph"}).click();
      await page.waitForFunction(()=>document.getAnimations().some(a=>a.animationName==="hg-out"));
      await page.waitForFunction(()=>!document.querySelector(".hg-away"));
      await page.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
      const title=page.getByRole("heading",{name:"All shops",exact:true});
      const box=await nav.boundingBox();
      const x=box.x+60,y=box.y+16;
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+120,y,{steps:6});
      assert(await page.locator(".home-panel").evaluate(el=>el.style.transform.includes("translate3d")),"pane follows horizontal drag before release");
      await page.mouse.up();
      await page.getByRole("heading",{name:"Live dashboard · Shop A",exact:true}).waitFor();
      await page.waitForFunction(()=>window.transitions.some(row=>row[2]==="previous"));
      await page.waitForFunction(()=>!document.documentElement.matches(":active-view-transition"));
      if(width<1000){
        // Touch starts on a tab and hands capture to the page during a swipe.
        const cdp=await page.context().newCDPSession(page);
        const swipeTabs=async(dx)=>{
          const b=await nav.boundingBox();
          const point=i=>({x:b.x+(dx<0?190:55)+i*dx/8,y:b.y+18});
          await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point(0)]});
          for(let i=1;i<=8;i++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[point(i)]});
          await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
        };
        await swipeTabs(-132);
        await title.waitFor();
        await page.waitForFunction(()=>!document.documentElement.matches(":active-view-transition"));
        await swipeTabs(132);
        await page.getByRole("heading",{name:"Live dashboard · Shop A",exact:true}).waitFor();
        await page.waitForFunction(()=>!document.documentElement.matches(":active-view-transition"));
        await cdp.detach();
      }
      // Hold the destination open. The router has already changed the URL,
      // but there must still be only one current page and a moving selection.
      await page.evaluate(()=>{window.fixture.beforePage=path=>path==="analytics"
        ? new Promise(resolve=>{window.fixture.release=resolve}) : undefined});
      const target=await nav.getByRole("link",{name:"Live Business Board"}).boundingBox();
      await nav.getByRole("link",{name:"Live Business Board"}).click();
      await page.waitForFunction(x=>window.fixture.release &&
        Math.abs(document.querySelector(".home-ink").getBoundingClientRect().left-x)<1,target.x);
      assert.equal(await nav.locator("[aria-current]").getAttribute("aria-label"),"Live Dashboard");
      await page.evaluate(()=>{window.fixture.beforePage=undefined;window.fixture.release()});
      await page.getByRole("heading",{name:"Live Business Board",exact:true}).waitFor();
      await page.waitForFunction(()=>!document.documentElement.matches(":active-view-transition"));
      assert.equal(await nav.locator("[aria-current]").getAttribute("aria-label"),"Live Business Board");
      await clickTab("All Shops","All shops");
      await clickTab("Live Dashboard","Live dashboard · Shop A");
      await page.emulateMedia({reducedMotion:"reduce"});
      const count=await page.evaluate(()=>window.transitions.length);
      await clickTab("Live Business Board","Live Business Board",false);
      await page.getByRole("heading",{name:"Live Business Board",exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.transitions.length),count);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      // Device time is UTC+8. The supplied aggregate fixture says 04:00 UTC.
      // Use the confirmed local bill at noon, and preserve the exact date scope.
      await page.evaluate(()=>{window.fixture.setPosTimeZone("");window.fixture.patch({sales:[window.fixture.bill("A")]})});
      await graph.getByRole("heading",{name:"Daily sales",exact:true}).waitFor();
      await graph.getByRole("button",{name:"Next graph"}).click();
      await graph.getByRole("button",{name:"Next graph"}).click();
      await graph.getByRole("button",{name:"Next graph"}).click();
      const hour=graph.getByRole("slider",{name:"Gross profit by hour"});
      assert.match(await hour.getAttribute("aria-valuetext"),/12pm.*Gross profit 15.00/);
      await graph.getByRole("button",{name:"View 1 bill"}).click();
      assert.equal(await page.getByRole("dialog").getByRole("button",{name:"12:00"}).getAttribute("aria-pressed"),"true");
      await page.close();
      console.log("PASS routed Home motion",width);
    }
    assert.deepEqual(errors, []); assert.deepEqual(remote, []);
    console.log("PASS mounted route activity panels; no remote requests, preference writes, document reloads or operator data.");
  } finally { await browser?.close(); await server?.close(); }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
