// Real React/Radix login components with synthetic auth, roster and platform
// signals. The wrapper simulates a gate unmount; it does not verify live Auth.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("@playwright/test");
const root = path.resolve(__dirname, "..");
const cache = path.join(root, "node_modules", ".cache");
fs.mkdirSync(cache, { recursive: true });
const dir = fs.mkdtempSync(path.join(cache, "terminal-login-view-"));
const save = (name, text) => fs.writeFileSync(path.join(dir, name), text);
save("index.html", '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="./main.tsx"></script>');
save("identity.ts", `
let calls=0;const pending=new Map();
export function login(username,password){
  if(username!=='administrator.fixture'||password!=='synthetic-password')throw new Error('Fixture expected both submitted fields');
  const id=++calls;return new Promise(resolve=>pending.set(id,resolve));
}
export const useAuth=()=>({login,cashierLogin:async()=>{throw new Error('Fixture must not submit a cashier PIN')}});
export const fail=(id,error='Synthetic sign-in service unavailable. Check connection.')=>{const finish=pending.get(id);if(!finish)throw new Error('Unknown fixture request');pending.delete(id);finish({ok:false,code:'cloud-unreachable',error})};
export const succeed=()=>{const finish=pending.get(calls);if(!finish)throw new Error('No pending login');pending.delete(calls);finish({ok:true})};
export const isOnlineOnly=()=>!window.pos;
export const lastHealth=()=>({cloud:true,local:true}),subscribeHealth=()=>()=>{};
export const stats=()=>({calls,pending:[...pending.keys()]});
export const useBranding=()=>({company:'Synthetic terminal login fixture'});
export const hasNativePasswordManager=['android','ios'].includes(new URLSearchParams(location.search).get('platform'));
export const offerSaveLogin=async()=>{};export const requestSavedLogin=async()=>null;
export const listTerminalStaff=async()=>({staff:[],reason:'not-authorised'});
export const activeBranchId=()=> 'fixture-branch';export const boundBranchName=()=> 'Fixture branch';
export const connectivity=()=> 'online';export const subscribeConnectivity=()=>()=>{};
export const attemptsLeft=()=>5;export const clearPinFailures=()=>{};
export const describeLockout=()=>'';export const lockoutRemaining=()=>0;export const notePinFailure=()=>0;
export const localStaffRoster=async()=>[];
export const ApprovalTokenButton=()=>null;
`);
save("main.tsx", `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {createMemoryHistory,createRootRoute,createRoute,createRouter,RouterProvider} from '@tanstack/react-router';
import {TerminalLogin} from '@/platforms/web/components/pos/TerminalLogin';
import {createLoginView} from '@/lib/login-view';import {recoverySearch} from '@/lib/recovery-section';
import {TillLoader} from '@/components/shared/TillLoader';
import {useUiScale,setUiScalePrefs} from '@/lib/use-ui-scale';
import {fail,stats,succeed} from '@/lib/pos-auth';import '@/styles.css';
const platform=new URLSearchParams(location.search).get('platform')||'android';
if(platform==='electron')window.pos={};
else if(platform!=='web')window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>platform};
function WorkspaceScale(){
  useUiScale();
  React.useLayoutEffect(()=>{window.firstWorkspaceSize=getComputedStyle(document.documentElement).fontSize},[]);
  return null;
}
function App(){
  const [view]=useState(createLoginView);const [online,setOnline]=useState(true);
  useUiScale();
  const [phase,setPhase]=useState("");
  window.fixtureControl={startup:()=>setPhase('Restoring your workspace…'),succeed:()=>{succeed();setPhase("Loading store data…")},settings:()=>setPhase("Loading store settings…"),enlarge:()=>setUiScalePrefs({textScale:1.4}),offline:()=>setOnline(false),online:()=>setOnline(true),fail,reset:()=>view.reset(),chooseCashier:()=>view.chooseMode('cashier'),stats:()=>({...stats(),...view.getSnapshot()})};
  if(phase==="Restoring your workspace…")return <TillLoader message={phase}/>;
  if(phase)return <>{phase==="Loading store settings…" && <WorkspaceScale/>}<TillLoader key={phase==="Loading store data…"?"store-data":"store-settings"} message={phase} onRetry={()=>{window.retryCount=(window.retryCount||0)+1;setPhase('Retrying fixture…')}}/></>;
  return online?<TerminalLogin view={view}/>:<div role="status" data-testid="fixture-gate">Synthetic connection gate; login component unmounted</div>;
}
const rootRoute=createRootRoute({component:App});
const recovery=createRoute({getParentRoute:()=>rootRoute,path:'/recovery',validateSearch:recoverySearch});
const index=createRoute({getParentRoute:()=>rootRoute,path:'/'});
const router=createRouter({routeTree:rootRoute.addChildren([index,recovery]),history:createMemoryHistory({initialEntries:['/']})});
createRoot(document.getElementById('root')).render(<RouterProvider router={router}/>);
`);

async function main() {
  const { createServer } = await import("vite");
  const react = (await import("@vitejs/plugin-react")).default;
  const tailwind = (await import("@tailwindcss/vite")).default;
  const errors = [], externalRequests = [], results = [];
  let browser, server, currentScenario = "startup";
  try {
    const synthetic = path.join(dir, "identity.ts");
    server = await createServer({ configFile: false, root, envDir: dir, envPrefix: "ISOLATED_FIXTURE_", cacheDir: path.join(dir, ".vite"), logLevel: "error",
      plugins: [react(), tailwind()], optimizeDeps: {
        entries: [path.join(dir, "main.tsx")], noDiscovery: true,
        include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-router", "@radix-ui/react-tabs", "@radix-ui/react-label", "@radix-ui/react-slot", "@radix-ui/react-collapsible", "lucide-react", "class-variance-authority", "clsx", "tailwind-merge"],
      },
      resolve: { alias: [
        ...["@/lib/live-mode", "@/lib/pos-auth", "@/lib/branding", "@/lib/staff-admin", "@/lib/active-branch", "@/lib/pin-lockout", "@/core/activation/connection-health", "@/core/local-db/local-staff", "@/platform-config/password-manager", "@/platform-config/approval-token"].map(find => ({ find, replacement: synthetic })),
        { find: "@", replacement: path.join(root, "src") },
      ] }, server: { host: "127.0.0.1", port: 0, fs: { allow: [root] } } });
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    browser = await chromium.launch({ channel: "chrome", headless: true });
    async function pageFor(width, platform) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 500, hasTouch: width < 500 });
      page.setDefaultTimeout(6000);
      await page.route("**/*", route => {
        const url = route.request().url();
        if (url.startsWith(origin + "/") || url.startsWith("data:")) return route.continue();
        externalRequests.push(url); return route.abort();
      });
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      const relative = path.relative(root, path.join(dir, "index.html")).replaceAll(path.sep, "/");
      await page.goto(`${origin}/${relative}?platform=${platform}`, { timeout: 30000 });
      await page.waitForFunction(() => Boolean(window.fixtureControl));
      return page;
    }
    const activate = (page, locator, width) => width < 500 ? locator.tap() : locator.click();
    async function administrator(page, width) {
      const tab = page.getByRole("tab", { name: "Supervisor / Admin", exact: true });
      if (await tab.count()) await activate(page, tab, width);
      await page.getByLabel("Email or username", { exact: true }).fill("administrator.fixture");
      await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
      await activate(page, page.getByRole("button", { name: "Sign in", exact: true }), width);
      await page.waitForFunction(() => window.fixtureControl.stats().busy);
    }
    async function pauseAndRecover(page) {
      await page.evaluate(() => window.fixtureControl.offline());
      await page.getByTestId("fixture-gate").waitFor();
      assert.equal(await page.getByLabel("Password", { exact: true }).count(), 0);
      await page.evaluate(() => window.fixtureControl.online());
      await page.getByLabel("Password", { exact: true }).waitFor();
      assert.equal(await page.getByLabel("Email or username", { exact: true }).inputValue(), "");
      assert.equal(await page.getByLabel("Password", { exact: true }).inputValue(), "");
    }
    async function noOverflow(page) {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    }
    const metrics = (page) =>
      page.locator(".till-entry > div").evaluate((card) => {
        const box = card.getBoundingClientRect();
        const field = card.querySelector("input[name=username]");
        return {
          width: box.width,
          height: box.height,
          top: box.top,
          root: getComputedStyle(document.documentElement).fontSize,
          field: field && parseFloat(getComputedStyle(field).fontSize),
          label: card.querySelector("label")?.getBoundingClientRect().height,
          button: card.querySelector("button[type=submit]")?.getBoundingClientRect().height,
        };
      });
    for (const [platform, width, height, large] of [
      ["web", 320, 568],
      ["web", 390, 844],
      ["android", 360, 780],
      ["android", 412, 915],
      ["web", 820, 1180],
      ["electron", 1024, 768],
      ["web", 1440, 900],
      ["web", 2560, 1440],
      ["web", 390, 844, true],
      ["web", 820, 960, true],
      ["android", 844, 390],
      ["web", 844, 390],
      ["android", 320, 568],
      ["android", 360, 326],
      ["web", 390, 360],
      ["web", 320, 568, true],
      ["web", 320, 320],
      ["android", 320, 320],
    ]) {
      currentScenario = `${platform}-${width}x${height}-sign-in-to-loading${large ? "-large" : ""}`;
      const page = await pageFor(width, platform);
      await page.setViewportSize({ width, height });
      if (large) await page.evaluate(() => window.fixtureControl.enlarge());
      const stalled = Boolean(large || [360, 390, 1024, 1440].includes(width));
      if (large) await page.emulateMedia({ reducedMotion: "reduce" });
      if (stalled) await page.clock.install();
      if (platform !== "web") await page.getByRole("tab", { name: "Supervisor / Admin" }).click();
      await page.getByLabel("Password", { exact: true }).waitFor();
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((a) => a.effect?.getTiming().iterations === 1)
            .map((a) => a.finished),
        ),
      );
      await noOverflow(page);
      if (large) {
        const transitions = await page.locator(".till-entry").evaluate(entry =>
          [entry, entry.querySelector(".till-panel"), entry.querySelector(".till-hint")].map(el =>
            getComputedStyle(el).transitionProperty,
          ),
        );
        assert.deepEqual(transitions, ["none", "none", "none"], currentScenario + " scale without layout transitions");
      }
      const before = await metrics(page);
      if (!large && height > 540 && [390, 1440, 360].includes(width))
        await page.screenshot({ path: path.join(dir, `${width}-entry.png`) });
      await administrator(page, width);
      const busy = await metrics(page);
      if (platform === "web") {
        const signing = page.getByRole("button", { name: "Signing in…", exact: true });
        assert.equal(await signing.isDisabled(), true);
        assert.equal(await signing.locator("svg").count(), 0);
      }
      await page.evaluate(() => window.fixtureControl.succeed());
      await page.getByRole("progressbar").waitFor();
      const loading = await metrics(page);
      const line = await page.getByRole("progressbar").evaluate(el => ({
        width: el.getBoundingClientRect().width,
        height: el.getBoundingClientRect().height,
        animated: getComputedStyle(el.firstElementChild).animationName,
        value: el.getAttribute("aria-valuenow"),
        card: Boolean(el.closest(".bg-card, .till-panel")),
      }));
      assert.ok(line.width > 100 && line.width < width && line.height >= 4 && line.height <= 6);
      assert.equal(line.animated, large ? "none" : "till-sweep");
      assert.equal(line.value, null);
      assert.equal(line.card, false);
      assert.equal(await page.locator(".till-progress").count(), 0);
      await page.evaluate(() => Promise.all(document.getAnimations()
        .filter(a => a.effect?.getTiming().iterations === 1).map(a => a.finished)));
      if (!large && height > 540 && [390, 1440, 360].includes(width))
        await page.screenshot({ path: path.join(dir, `${width}-loading.png`) });
      await noOverflow(page);
      assert.equal(await page.locator("input[type=password]").count(), 0);
      assert.equal(await page.getByRole("progressbar").count(), 1);
      assert.equal(await page.getByLabel("Database connections").count(), platform === "web" ? 0 : 1);
      if (platform !== "web") {
        const icons = page.getByLabel("Database connections").locator("svg[data-connected]");
        assert.equal(await icons.count(), platform === "electron" ? 2 : 1);
        for (const icon of await icons.all()) {
          const style = await icon.evaluate(el => [getComputedStyle(el).strokeWidth, getComputedStyle(el).color]);
          assert.deepEqual(style, ["2px", "rgb(4, 120, 87)"]);
        }
      }
      if (stalled) await page.clock.fastForward(6000);
      await page.evaluate(() => window.fixtureControl.settings());
      await page.waitForFunction(() => window.firstWorkspaceSize !== undefined);
      await page.getByText(platform === "web" ? "Loading workspace…" : "Loading store settings…").waitFor();
      if (platform === "web") {
        assert.equal(await page.locator(".till-workspace-content").evaluate(el => getComputedStyle(el).animationName), "none");
        if (!large) assert.equal(await page.locator(".till-progress-track span").evaluate(el => el.getAnimations()[0].startTime), 0);
      }
      await noOverflow(page);
      const settings = await metrics(page);
      assert.equal(
        await page.evaluate(() => window.firstWorkspaceSize),
        before.root,
        currentScenario + " first workspace frame",
      );
      if (stalled) {
        const retry = page.getByRole("button", { name: "Try again" });
        const progress = page.getByRole("progressbar");
        const verifyDelay = async () => {
          await retry.waitFor();
          await noOverflow(page);
          assert.equal(await progress.count(), 0);
          assert.equal(await page.getByLabel("Database connections").count(), 0);
          assert.equal(await page.locator(".till-progress-track, .till-connecting, .till-progress").count(), 0);
          assert.equal(await page.getByText("Taking longer than usual").count(), 1);
          assert.ok(await retry.evaluate(el => el.nextElementSibling === null && el.getBoundingClientRect().height >= 44));
        };
        // Loading the next resource gets its own deadline, even on a slow start.
        await page.clock.fastForward(7000);
        assert.equal(await retry.count(), 0);
        await page.clock.fastForward(6000);
        await verifyDelay();
        if (!large && height > 540) {
          await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished)));
          await page.screenshot({ path: path.join(dir, width + "-retry.png") });
        }
        await activate(page, retry, width);
        await page.getByText(platform === "web" ? "Loading workspace…" : "Retrying fixture…").waitFor();
        assert.equal(await progress.count(), 1);
        assert.equal(await retry.count(), 0);
        assert.equal(await page.getByLabel("Database connections").count(), platform === "web" ? 0 : 1);
        await page.clock.fastForward(10000);
        assert.equal(await retry.count(), 0);
        await page.clock.fastForward(3000);
        await verifyDelay();
        await activate(page, retry, width);
        await progress.waitFor();
        assert.equal(await page.evaluate(() => window.retryCount), 2);
      }
      results.push({
        scenario: currentScenario,
        width,
        height,
        platform,
        large,
        before,
        busy,
        loading,
        settings,
        passed: true,
      });
      await page.close();
    }
    for (const sample of results.filter((r) => r.before)) {
      const { before, busy, loading, settings, scenario, height } = sample;
      assert.ok(before.field >= (sample.large ? 20 : 16), scenario + " input text");
      assert.ok(before.button >= 44, scenario + " tap target");
      assert.ok(Math.abs(busy.width - before.width) <= 1 && Math.abs(busy.height - before.height) <= 1, scenario + " form size");
      assert.ok(Math.abs(busy.top - before.top) <= 1 || height <= 540, scenario + " form position");
      for (const stage of [busy, loading, settings]) assert.equal(stage.root, before.root, scenario + " root scale");
      // The workspace has no card. Its content stays centered through both stages.
      for (const stage of [loading, settings]) {
        assert.ok(Math.abs(stage.top + stage.height / 2 - height / 2) <= 1, scenario + " center");
        assert.ok(Math.abs(stage.width - loading.width) <= 1, scenario + " content width");
      }
    }
    const at = (w) => results.find((r) => r.width === w && r.platform === "web").before;
    assert.ok(at(390).label < at(1440).label && at(390).field < at(2560).field);
    for (const [platform, width] of [["web", 390], ["android", 360], ["electron", 1024]]) {
      currentScenario = platform + "-before-sign-in-retry";
      const page = await pageFor(width, platform);
      await page.clock.install();
      await page.evaluate(() => window.fixtureControl.startup());
      await page.getByRole("progressbar", { name: platform === "web" ? "Loading workspace" : "Restoring your workspace…" }).waitFor();
      assert.equal(await page.locator('input[type="password"]').count(), 0);
      assert.equal(await page.getByRole("img").count(), platform === "web" ? 0 : platform === "electron" ? 2 : 1);
      await page.clock.fastForward(13000);
      const retry = page.getByRole("button", { name: "Try again" });
      await retry.waitFor();
      assert.equal(await page.getByRole("progressbar").count(), 0);
      assert.equal(await page.getByRole("img").count(), 0);
      assert.ok(await retry.evaluate(el => el.nextElementSibling === null));
      const navigation = page.waitForEvent("domcontentloaded");
      await activate(page, retry, width);
      await navigation;
      await page.waitForFunction(() => Boolean(window.fixtureControl));
      assert.equal(await page.evaluate(() => window.fixtureControl.stats().calls), 0);
      await page.getByText(platform === "web" ? "Back office sign in" : "Terminal sign in", { exact: true }).waitFor();
      results.push({ width, platform, scenario: currentScenario, passed: true });
      await page.close();
    }
    for (const [width, height, top, bottom, side] of [
      [360, 780, 28, 24, 0], [384, 824, 32, 48, 0], [412, 915, 36, 24, 0], [844, 390, 0, 20, 42],
    ]) {
      currentScenario = `android-insets-${width}`;
      const page = await pageFor(width, "android");
      await page.setViewportSize({ width, height });
      await page.addStyleTag({content: `:root { --safe-top:${top}px; --safe-bottom:${bottom}px; --safe-left:${side}px; --safe-right:${side}px }`});
      await page.getByRole("tab", { name: "Supervisor / Admin" }).click();
      const field = page.getByLabel("Password", { exact: true });
      await field.waitFor();
      assert.equal(await page.getByRole("button", { name: "Use saved password" }).count(), 0);
      const card = await page.locator(".till-entry[data-android] > div").first().boundingBox();
      assert.ok(card.x >= side && card.x + card.width <= width - side && card.y >= top);
      if (height > 600) assert.ok(card.y + card.height <= height - bottom);
      await noOverflow(page);
      await field.focus();
      await page.setViewportSize({ width, height: Math.min(378, height) });
      await field.scrollIntoViewIfNeeded();
      const box = await field.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= 378);
      await noOverflow(page);
      await page.close();
      results.push({ width, height, platform: "android", scenario: "insets-keyboard", passed: true });
    }
    for (const width of [390, 1440]) {
      for (const platform of ["android", "ios", "electron"]) {
        currentScenario = `${width}-${platform}-password-gate-recovery`;
        const page = await pageFor(width, platform);
        const pin = page.getByRole("tab", { name: "Sign in with PIN", exact: true });
        await pin.waitFor(); assert.equal(await pin.getAttribute("data-state"), "active");
        const setup = page.getByRole("link", { name: "Open terminal setup", exact: true });
        await setup.waitFor(); assert.equal(await setup.getAttribute("href"), "/recovery?section=activation");
        await administrator(page, width); await pauseAndRecover(page);
        assert.equal(await page.getByRole("button", { name: "Use saved password" }).count(), platform === "ios" ? 1 : 0);
        const admin = page.getByRole("tab", { name: "Supervisor / Admin", exact: true });
        assert.equal(await admin.getAttribute("data-state"), "active");
        assert.equal(await admin.isDisabled(), true); assert.equal(await pin.isDisabled(), true);
        const submit = page.getByRole("button", { name: "Sign in", exact: true });
        assert.equal(await submit.isDisabled(), true);
        await submit.evaluate(button => button.closest("form").requestSubmit());
        await pin.evaluate(button => button.click());
        assert.equal((await page.evaluate(() => window.fixtureControl.stats())).calls, 1);
        assert.equal(await admin.getAttribute("data-state"), "active");
        await page.evaluate(() => window.fixtureControl.fail(1));
        const refusal = page.getByText("Synthetic sign-in service unavailable. Check connection.", { exact: true });
        await refusal.waitFor(); assert.equal(await submit.isDisabled(), false);
        assert.equal(await page.getByRole("link", { name: "Open connection settings", exact: true }).getAttribute("href"), "/recovery?section=connection");
        await noOverflow(page); await page.screenshot({ path: path.join(dir, `${width}-${platform}-admin-error.png`) });
        await pauseAndRecover(page); await refusal.waitFor(); assert.equal(await admin.getAttribute("data-state"), "active");
        await page.evaluate(() => window.fixtureControl.reset()); await setup.waitFor();
        assert.equal(await pin.getAttribute("data-state"), "active");
        if (platform === "android") {
          await administrator(page, width); await page.evaluate(() => { window.fixtureControl.offline(); window.fixtureControl.reset(); });
          await page.getByTestId("fixture-gate").waitFor(); await page.evaluate(() => window.fixtureControl.online()); await setup.waitFor();
          await administrator(page, width);
          await page.evaluate(() => window.fixtureControl.fail(2, "Stale request must stay hidden"));
          await page.waitForTimeout(30);
          assert.equal(await page.getByText("Stale request must stay hidden", { exact: true }).count(), 0);
          assert.equal(await page.getByRole("button", { name: "Sign in", exact: true }).isDisabled(), true);
          await page.evaluate(() => window.fixtureControl.fail(3, "Current request refusal"));
          await page.getByText("Current request refusal", { exact: true }).waitFor();
          assert.equal(await page.getByRole("button", { name: "Sign in", exact: true }).isDisabled(), false);
          results.push({ width, platform, scenario: "reset-and-stale-request", passed: true });
        }
        results.push({ width, platform, scenario: "default-pin-admin-gate-refusal-repair-reset", passed: true });
        await page.close();
      }
      currentScenario = `${width}-web-password-only`;
      const page = await pageFor(width, "web");
      await page.getByLabel("Password", { exact: true }).waitFor();
      assert.equal(await page.getByRole("tab").count(), 0);
      await page.evaluate(() => window.fixtureControl.chooseCashier());
      await administrator(page, width); await pauseAndRecover(page);
      assert.equal(await page.getByRole("tab").count(), 0);
      await page.evaluate(() => window.fixtureControl.fail(1));
      await page.getByText("Synthetic sign-in service unavailable. Check connection.", { exact: true }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Open connection settings", exact: true }).count(), 0);
      await page.getByRole("button", { name: "Open connection settings", exact: true }).waitFor();
      await page.evaluate(() => window.fixtureControl.reset());
      await page.getByLabel("Password", { exact: true }).waitFor(); assert.equal(await page.getByRole("tab").count(), 0);
      await noOverflow(page); await page.screenshot({ path: path.join(dir, `${width}-web-password.png`) });
      results.push({ width, platform: "web", scenario: "password-only-gate-recovery-reset", passed: true }); await page.close();
    }
    assert.deepEqual(externalRequests, []); assert.deepEqual(errors, []);
    save("results.json", JSON.stringify({ results, externalRequests, errors }, null, 2));
    console.log(JSON.stringify({ scenarios: results.length, passed: results.length, externalRequests: externalRequests.length, errors, artifacts: dir }, null, 2));
  } catch (error) {
    const page = browser?.contexts().at(-1)?.pages().at(-1);
    if (page) {
      await page.screenshot({ path: path.join(dir, "failure.png") }).catch(() => {});
      const state = await page.evaluate(() => ({ text: document.body.innerText, stats: window.fixtureControl?.stats() })).catch(() => null);
      save("failure.json", JSON.stringify({ currentScenario, results, state, errors, externalRequests }, null, 2));
    }
    throw new Error(`${currentScenario}: ${error.message}`, { cause: error });
  } finally { if (browser) await browser.close(); if (server) await server.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
