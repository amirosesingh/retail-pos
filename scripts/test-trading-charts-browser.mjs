// Isolated synthetic fixture only. No app profile, credentials or backend requests.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { chromium } from "@playwright/test";
assert.deepEqual(process.argv.slice(2), ["--run"]);
const root = process.cwd(), fixture = resolve(root, ".tmp/trading-chart-browser");
await mkdir(fixture, { recursive: true });
await writeFile(resolve(fixture, "money.ts"), `export const money=(value:number)=>'B$'+value.toFixed(2);export const useAuth=()=>({ready:true,user:{staffId:'fixture',permissions:{}}});export const HomeTradingPanel=()=>{throw Error("Unexpected Home panel in standalone chart")};export const pageDataScope=()=>['fixture'];`);
await writeFile(resolve(fixture, "index.html"), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/fixture.tsx"></script></body></html>`);
await writeFile(resolve(fixture, "fixture.tsx"), `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import '${resolve(root, "src/styles.css").replaceAll("\\", "/")}';
import '@/platforms/web/components/pos/home-overview.css';
import{ShopComparisonCharts}from'@/platforms/web/components/pos/ShopComparisonCharts';
import{TradingChartCard}from'@/platforms/web/components/pos/TradingChartLayout';
import{TradingRangePresets}from'@/platforms/web/components/pos/TradingRangePresets';
import{useConfirmedPresentation}from'@/lib/use-confirmed-presentation';
const stores=[{id:'A',name:'Airport'},{id:'B',name:'Town'}];
const chain=[...stores,...Array.from({length:13},(_,i)=>({id:"S"+i,name:"Department shop "+(i+3)}))];
const day=(id,revenue,cost)=>({store_id:id,sale_day:'2026-11-06',sale_month:'2026-11',bills:2,revenue,cost,profit:revenue-cost,discount:0,foc_value:0,units:2});
const hours=[{store_id:'A',hour:8,bills:2,revenue:90,cost:40,profit:50},{store_id:'B',hour:9,bills:4,revenue:120,cost:150,profit:-30}];
function Fixture(){const[scope,S]=useState('A'),[ready,R]=useState(false),[zero,Z]=useState(false),[cost,C]=useState(true),[error,E]=useState(false),[hour,H]=useState(true),[range,T]=useState({from:'2026-11-01',to:'2026-11-06'});
const directory=scope==='chain'?chain:stores;
const rows=zero?[]:scope==='chain'?chain.slice(0,14).map((shop,i)=>day(shop.id,10*(i+1),i*4)):[day('A',90,40),day('B',120,150)];
const data=useConfirmedPresentation(scope+'|'+cost+'|'+range.from+'|'+range.to,{rows,hours},ready&&!error);
return <main className={'mx-auto max-w-7xl space-y-4 p-4'+(scope==='chain'?' home-overview':'')}><h1>Trading chart acceptance fixture</h1><div className="flex flex-wrap gap-2">{[
['Load',()=>{R(true);Z(false);E(false)}],['Refreshing',()=>{R(false);Z(true)}],['Failure',()=>{R(false);E(true)}],['Scope B',()=>{S('B');R(false);E(false)}],
['Zero',()=>{R(true);Z(true)}],['Deny cost',()=>{C(false);R(false)}],['Allow cost',()=>{C(true);R(false)}],['Missing hours',()=>H(false)],['All shops',()=>{S('all');R(false)}],['15 shops',()=>{S('chain');R(false)}]
].map(([label,run])=><button className="rounded border p-2" key={label} onClick={run}>{label}</button>)}</div>
<TradingRangePresets today="2026-11-06" from={range.from} to={range.to} onChange={(next)=>{T(next);R(false)}}/><p data-range>{range.from} / {range.to}</p>
<p role="status">{error?'Refresh failed; showing last confirmed values':!ready?'Loading current report':'Confirmed report'}</p>
{data&&<ShopComparisonCharts rows={data.rows} directory={directory} selectedIds={scope==='all'||scope==='chain'?directory.map(shop=>shop.id):[scope]} showProfit={cost} scopeLabel={scope==='A'?'Airport':scope==='all'?'All shops':'Town'} range={range} childrenFirst
collections={scope==='all'?[{store_id:'A',created_at:'2026-11-06T03:00:00Z',total:95},{store_id:'B',created_at:'2026-11-06T03:00:00Z',total:125}]:undefined}
financialRows={data.rows.map(row=>({id:row.store_id,name:directory.find(s=>s.id===row.store_id).name,...row,marginPct:row.revenue?row.profit/row.revenue*100:0}))}
transactionHours={data.hours} profitHours={hour?data.hours:null} hourlyError={hour?undefined:'The hourly read failed; no zero substitution.'}>{data.rows.length>0&&<TradingChartCard title="Sales value including sponsorship" description="Existing confirmed sales value goes first."><div>Confirmed sales value</div></TradingChartCard>}</ShopComparisonCharts>}
</main>};createRoot(document.getElementById('root')).render(<Fixture/>);`);
let server, browser;
try {
  server = await createServer({ configFile: false, envDir: false, root: fixture,
    cacheDir: resolve(fixture, "vite-cache"), plugins: [tailwind(), react()],
    resolve: { alias: [ ...["./HomeTradingPanel","@/lib/pos-store","@/lib/pos-auth","@/lib/page-data-cache"].map(find=>({find,replacement:resolve(fixture,"money.ts")})), { find: "@", replacement: resolve(root, "src") }] },
    server: { host: "127.0.0.1", port: 0, fs: { allow: [resolve(root, "../.."), root, fixture] } },
  });
  await server.listen(); const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  const errors = [], unexpected = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (!request.url().startsWith(url) && !request.url().startsWith("data:")) unexpected.push(request.url()); });
  await page.goto(url); await page.getByRole("button", { name: "Load", exact: true }).waitFor();
  const cards = page.locator('[data-trading-chart-card="fixed"]');
  assert.equal(await cards.count(), 0, "unknown report must not flash seeded cards");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await cards.first().waitFor(); assert.equal(await cards.count(), 5);
  await page.locator(".recharts-surface").first().waitFor();
  assert.equal(await cards.first().getByRole("heading").textContent(), "Sales value including sponsorship");
  const trendLegend=page.getByRole("list",{name:"Revenue and profit series",exact:true});
  assert((await trendLegend.textContent()).includes("Airport · Revenue"));
  assert((await trendLegend.textContent()).includes("Airport · Gross profit"));
  assert.equal(await trendLegend.locator("li span").evaluateAll(nodes=>new Set(nodes.map(node=>node.style.backgroundColor)).size),2);

  assert.equal(await page.getByRole("list", { name: "Gross margin by shop", exact: true }).textContent(), "Airport · 55.6% margin", "actual margin must be readable without hover");
  await page.locator(".recharts-surface").first().click({position:{x:150,y:70}});
  console.log("Synthetic clicked chart focus:",await page.evaluate(()=>{const element=document.activeElement;const style=getComputedStyle(element);return{tag:element.tagName,classes:element.getAttribute("class"),outlineStyle:style.outlineStyle,outlineColor:style.outlineColor,outlineWidth:style.outlineWidth,focusVisible:element.matches(":focus-visible")};}));
  assert.equal(await page.locator(".recharts-surface").first().evaluate(node=>getComputedStyle(node).outlineStyle),"none","pointer chart focus must not draw the black UA box");
  const tip=page.getByRole("tooltip");await tip.waitFor();
  for(const dark of [false,true]){
    await page.evaluate(dark=>document.documentElement.classList.toggle('dark',dark),dark);
    await page.waitForFunction(()=>{const tick=document.querySelector('.recharts-cartesian-axis-tick-value'),probe=document.createElement('span');probe.style.color='var(--muted-foreground)';document.body.append(probe);const same=getComputedStyle(tick).fill===getComputedStyle(probe).color;probe.remove();return same;});
    const theme=await tip.evaluate(node=>{const style=getComputedStyle(node);const tick=document.querySelector('.recharts-cartesian-axis-tick-value');const probe=document.createElement('span');probe.style.color='var(--muted-foreground)';document.body.append(probe);const expected=getComputedStyle(probe).color;probe.remove();return{background:style.backgroundColor,border:style.borderStyle,shadow:style.boxShadow,color:style.color,foreground:getComputedStyle(document.body).color,tick:getComputedStyle(tick).fill,expected};});
    assert.equal(theme.background,'rgba(0, 0, 0, 0)');assert.equal(theme.border,'none');assert.equal(theme.shadow,'none');assert.equal(theme.color,theme.foreground);assert.equal(theme.tick,theme.expected);
  }
  await page.evaluate(()=>document.documentElement.classList.remove('dark'));
  await cards.filter({has:page.getByRole("heading",{name:"Revenue and gross profit",exact:true})}).locator("header").focus();
  await page.keyboard.press("Tab");
  assert(await page.locator(".recharts-surface").first().evaluate(node=>node.matches(":focus-visible")),"actual keyboard Tab reaches the chart");
  await page.waitForFunction(()=>getComputedStyle(document.querySelector(".recharts-surface")).outlineWidth==="2px");
  assert.equal(await page.locator(".recharts-surface").first().evaluate(node=>getComputedStyle(node).outlineWidth),"2px","keyboard chart focus remains visible");
  await page.screenshot({path:resolve(fixture,"keyboard-chart.png"),fullPage:true});
  await page.mouse.click(2,2);

  const measure = () => page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-trading-chart-card="fixed"]')].map(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
    const plots = [...document.querySelectorAll('[data-trading-chart-plot="fixed"]')].map(node => node.getBoundingClientRect().height);
    const region = document.querySelector('[role="region"]');
    return { cards, plots, scrollWidth: region.scrollWidth, clientWidth: region.clientWidth,
      scrollbar: getComputedStyle(region).scrollbarWidth, horizontal: document.documentElement.scrollWidth > innerWidth };
  });
  let sizes = await measure();
  assert(sizes.cards.every(card => card.height === 416)); assert(sizes.plots.every(height => height === 224));
  assert.equal(sizes.cards[0].y, sizes.cards[1].y); assert(sizes.cards[1].x > sizes.cards[0].x);
  assert(sizes.scrollWidth > sizes.clientWidth); assert.equal(sizes.scrollbar, "none"); assert(!sizes.horizontal);
  const viewport=page.getByRole("region",{name:"Airport trading graphs",exact:true});
  const next=page.getByRole("button",{name:"Next graph: Airport trading graphs",exact:true});
  const previous=page.getByRole("button",{name:"Previous graph: Airport trading graphs",exact:true});
  assert.equal(await previous.count(),0);assert(await next.isEnabled());
  const nextBox=await next.boundingBox(),railBox=await viewport.boundingBox();
  assert(Math.abs(nextBox.y+nextBox.height/2-railBox.y-railBox.height/2)<1,"whole-strip arrow is vertically centered");
  await next.click();assert(await viewport.evaluate(node=>node.scrollLeft>0));
  await previous.click();assert.equal(await viewport.evaluate(node=>node.scrollLeft),0);
  await page.evaluate(()=>document.documentElement.style.fontSize='15px');
  const scaledStep=await cards.first().evaluate(node=>node.getBoundingClientRect().width+Number.parseFloat(getComputedStyle(node.parentElement).columnGap));
  await next.click();assert(Math.abs(await viewport.evaluate(node=>node.scrollLeft)-scaledStep)<1,'arrow step uses actual scaled gap');
  await previous.click();await page.evaluate(()=>document.documentElement.style.fontSize='');

  const box=await viewport.boundingBox();
  await page.mouse.move(box.x+350,box.y+150);await page.mouse.down();await page.mouse.move(box.x+120,box.y+150,{steps:8});await page.mouse.up();
  assert(await viewport.evaluate(node=>node.scrollLeft>100),"mouse drag moves only this chart rail");
  await viewport.evaluate(node=>node.scrollTo({left:0,behavior:"instant"}));
  await page.screenshot({ path: resolve(fixture, "desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 }); sizes = await measure();
  assert(sizes.cards.every(card => card.height === 416 && card.y === sizes.cards[0].y));
  assert(sizes.cards[1].x > sizes.cards[0].x); assert(sizes.plots.every(height => height === 224)); assert(!sizes.horizontal);
  const touchBox=await viewport.boundingBox(),cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:touchBox.x+280,y:touchBox.y+140}]});
  for(let i=1;i<=6;i++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:touchBox.x+280-i*30,y:touchBox.y+140}]});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await page.waitForFunction(()=>document.querySelector('[role="region"]').scrollLeft>0);
  await viewport.evaluate(node=>node.scrollTo({left:0,behavior:"instant"}));
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:false});await cdp.detach();
  const region = page.locator('[role="region"][tabindex="0"]'); await region.focus(); await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => document.querySelector('[role="region"]').scrollLeft > 0);
  await region.evaluate(async node => {
    let previous = -1, stable = 0;
    for (let frame = 0; frame < 60 && stable < 3; frame++) {
      await new Promise(requestAnimationFrame); stable = node.scrollLeft === previous ? stable + 1 : 0; previous = node.scrollLeft;
    }
    node.scrollTo({ left: 0, behavior: "instant" });
    await new Promise(requestAnimationFrame);
  });
  await page.screenshot({ path: resolve(fixture, "phone.png"), fullPage: true });
  await page.getByRole("button", { name: "Refreshing", exact: true }).click(); assert.equal(await cards.count(), 5);
  await page.getByRole("button", { name: "Failure", exact: true }).click(); assert.equal(await cards.count(), 5);
  assert(await page.getByText("Refresh failed; showing last confirmed values", { exact: true }).isVisible());
  await page.getByRole("button", { name: "Scope B", exact: true }).click(); assert.equal(await cards.count(), 0);
  await page.getByRole("button", { name: "Load", exact: true }).click(); assert.equal(await cards.count(), 5);
  assert(await page.getByRole("heading", { name: "Revenue and gross profit", exact: true }).count(), "negative profit remains meaningful");
  await page.getByRole("button", { name: "Bar chart", exact: true }).click();
  await page.getByLabel("Shop chart grouping", { exact: true }).selectOption("monthly");
  assert.equal(await cards.count(), 5);
  await page.getByRole("button", { name: "Deny cost", exact: true }).click(); assert.equal(await cards.count(), 0);
  await page.getByRole("button", { name: "Load", exact: true }).click(); assert.equal(await cards.count(), 4);
  assert.equal(await page.getByRole("heading", { name: /Revenue and gross profit/ }).count(), 0);
  assert.equal(await page.getByRole("list", { name: "Gross margin by shop", exact: true }).count(), 0);
  assert(!(await trendLegend.textContent()).includes("Gross profit"));
  assert.equal(await page.locator('.recharts-line-curve[name*="Gross profit"]').count(),0);
  assert.deepEqual(await page.getByLabel("Financial chart measure").locator("option").allTextContents(), ["Revenue"]);
  await page.getByRole("button", { name: "Allow cost", exact: true }).click();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("button", { name: "Missing hours", exact: true }).click(); assert.equal(await cards.count(), 4);
  assert(await page.getByText(/Hourly gross profit unavailable/).isVisible());
  await page.getByRole("button", { name: "Zero", exact: true }).click(); assert.equal(await cards.count(), 1, "transactions still exist independently of zero financial rows");
  await page.getByRole("button", { name: "15 days", exact: true }).click(); assert.equal(await cards.count(), 0);
  assert.equal(await page.locator("[data-range]").textContent(), "2026-10-23 / 2026-11-06");
  await page.getByRole("button", { name: "20 days", exact: true }).click();
  assert.equal(await page.locator("[data-range]").textContent(), "2026-10-18 / 2026-11-06");
  // A one-bucket Today report must still draw both actual financial points.
  await page.getByRole("button",{name:"Load",exact:true}).click();
  await page.getByRole("button", { name: "Line chart", exact: true }).click();
  await page.getByLabel("Shop chart grouping",{exact:true}).selectOption("daily");
  await page.getByRole("button",{name:"Today",exact:true}).click();
  await page.getByRole("button",{name:"Load",exact:true}).click();
  const trendCard=cards.filter({has:page.getByRole("heading",{name:"Revenue and gross profit",exact:true})});
  assert.equal(await trendCard.locator(".recharts-line-dot").count(),2);
  await page.getByRole("button",{name:"15 days",exact:true}).click();
  await page.getByRole("button",{name:"All shops",exact:true}).click();
  await page.getByRole("button",{name:"Load",exact:true}).click();
  // Each metric gets its own card so one shop keeps the same color across measures.
  const byTitle = name => cards.filter({has:page.getByRole("heading",{name,exact:true})});
  const revenueCard = byTitle("Daily net revenue");
  const profitCard = byTitle("Daily gross profit");
  const colors = card => card.locator(".recharts-line-curve").evaluateAll(nodes=>nodes.sort((a,b)=>a.getAttribute('name').localeCompare(b.getAttribute('name'))).map(n=>n.getAttribute("stroke")));
  await revenueCard.locator(".recharts-line-curve").first().waitFor();
  const palette = await colors(revenueCard);
  assert.equal(new Set(palette).size,2);
  assert.deepEqual(await colors(profitCard),palette);
  assert.deepEqual(await colors(byTitle("Daily sales collected")),palette);
  assert.deepEqual(await colors(byTitle("Transactions by hour")),palette);
  await revenueCard.getByRole("button",{name:"Town",exact:true}).click();
  assert.deepEqual(await colors(revenueCard),[palette[1]]);
  assert.deepEqual(await colors(profitCard),[palette[1]]);
  await revenueCard.getByRole("button",{name:"Show all",exact:true}).click();
  assert.deepEqual(await colors(revenueCard),palette);
  await page.getByRole("button",{name:"Bar chart",exact:true}).click();
  await revenueCard.locator(".recharts-bar-rectangle path").first().waitFor();
  assert.deepEqual(await revenueCard.locator(".recharts-bar-rectangle path").evaluateAll(nodes=>[...new Set(nodes.map(n=>n.getAttribute("fill")))].sort()),[...palette].sort());
  await page.getByRole("button",{name:"15 shops",exact:true}).click();
  await page.getByRole("button",{name:"Load",exact:true}).click();
  await revenueCard.locator(".recharts-line-curve").first().waitFor();
  const chainPalette=await colors(revenueCard);
  assert.equal(new Set(chainPalette).size,15,"Include shops with no sales");
  assert.deepEqual(await colors(profitCard),chainPalette);
  assert.equal(await revenueCard.getByRole("list",{name:"Shop colors"}).locator("li").count(),15);
  const zeroColor=await revenueCard.locator('.recharts-line-curve[name="Department shop 15"]').getAttribute('stroke');
  await revenueCard.getByRole("button",{name:"Net revenue by shop"}).click();
  const breakdown=page.getByRole("dialog",{name:"Net revenue by shop"});
  await breakdown.waitFor();
  assert((await breakdown.innerText()).includes("Total B$1050.00"));
  assert((await breakdown.getByRole("button",{name:/Department shop 15/}).textContent()).includes("B$0.00"));
  await breakdown.getByLabel("Chart period").selectOption("2026-11-05");
  assert((await breakdown.innerText()).includes("Total B$0.00"));
  await breakdown.getByRole("button",{name:/Department shop 15/}).click();
  await breakdown.waitFor({state:"hidden"});
  assert.deepEqual(await colors(revenueCard),[zeroColor],"Zero-sale shop is independently selectable");
  await revenueCard.getByRole("button",{name:"Show all",exact:true}).click();
  await page.getByRole("button",{name:"Bar chart",exact:true}).click();
  await revenueCard.locator(".recharts-bar-rectangle path").first().waitFor();
  for (const width of [390,800,1440]) {
    await page.setViewportSize({width,height:840});
    await revenueCard.scrollIntoViewIfNeeded();
    const groupRail=revenueCard.getByRole("region",{name:"Shop bars by period"});
    await page.waitForFunction(()=>[...document.querySelectorAll("[data-shop-bars]")].some(node=>node.clientWidth===node.parentElement.parentElement.clientWidth));
    await groupRail.evaluate(node=>{node.scrollLeft=node.scrollWidth});
    const lastGroup=groupRail.locator("[data-shop-bars]").last();
    await lastGroup.locator(".recharts-bar-rectangle path").last().waitFor({state:"attached"});
    const bars=await lastGroup.locator(".recharts-bar-rectangle path").evaluateAll(nodes=>nodes.map(node=>{
      const r=node.getBoundingClientRect();return {x:r.x,width:r.width,height:r.height,bottom:r.bottom};
    }).filter(r=>r.height>0.1).sort((a,b)=>a.x-b.x));
    assert.equal(bars.length,14,"14 trading branches and a reserved zero-sales slot");
    assert(bars.every((bar,i)=>bar.width>5 && (!i || bar.x>=bars[i-1].x+bars[i-1].width-0.1)),"Stores have separate bars");
    assert(bars.every(bar=>Math.abs(bar.bottom-bars[0].bottom)<1),"Shop values start at the baseline");
    assert(await groupRail.evaluate(node=>node.scrollWidth>node.clientWidth),"Long periods can scroll");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth), false);
    await page.mouse.move(2,2);
    await revenueCard.screenshot({path:resolve(fixture,"comparison-"+width+".png")});
    const firstBar=lastGroup.locator(".recharts-bar-rectangle path").filter({visible:true}).first();
    await firstBar.hover();
    const tip=lastGroup.getByRole("tooltip");
    await tip.waitFor();
    assert.match(await tip.textContent(),/Airport.*2026-11-06.*B\$10\.00/);
    assert(!/Department shop/.test(await tip.textContent()),"Crowded charts show just the hovered shop");
    const before=await groupRail.evaluate(node=>node.scrollLeft);
    const rect=await groupRail.boundingBox();
    await page.mouse.move(rect.x+30,rect.y+40);
    await page.mouse.down();
    await page.mouse.move(rect.x+rect.width-30,rect.y+40,{steps:12});
    await page.mouse.up();
    assert(await groupRail.evaluate(node=>node.scrollLeft)<before-50,"Drag back to earlier days");
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth), false);
  assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
  console.log("PASS actual Chrome charts: 1440px/390px equal heights, fixed plots, one finite horizontal rail, keyboard horizontal scroll, hidden bar, no horizontal overflow, confirmed loading/refresh/error/scope, negative/cost denial, in-place controls and date presets.");
} finally { await browser?.close(); await server?.close(); }
