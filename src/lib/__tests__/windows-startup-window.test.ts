import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DatabaseHealthCard } from "../../platforms/windows/components/DatabaseHealthCard";
const require = createRequire(import.meta.url);
const connecting = {state:"enabled_connecting",enabled:true,configured:true,connected:false};
const ready = {...connecting, state:"enabled_ready",connected:true,tradingReady:true};

const { ConnectionManager } = require("../../../electron/db/connection-manager.cjs");
const { DatabaseService } = require("../../../electron/db/service.cjs");
const profile = { host:"fixture", port:1, database:"fixture", authMode:"windows", connectionTimeoutMs:3000 };
function fixture(open = async () => {}) {
  const pools: Pool[] = [];
  class Pool {
    connected = false;
    close = vi.fn(async () => { this.connected = false; });
    constructor() { pools.push(this); }
    async connect() { await open(); this.connected = true; }
  }
  const manager = new ConnectionManager({ driver: { ConnectionPool: Pool } });
  const secureConfig = { enabled: () => true, credentials: () => ({ ...profile }), profile: () => ({ ...profile }) };
  const service = new DatabaseService({ manager, secureConfig });
  return { manager, secureConfig, service, pools };
}

describe("Windows launch performance and local isolation", () => {
  it("treats an incomplete metadata batch as an error, never as an upgrade request", async () => {
    const { validateDatabase } = require("../../../electron/db/health.cjs");
    const query = vi.fn(async () => ({ recordsets: [[], []] }));
    const result = await validateDatabase({
      temporary: (_profile: unknown, _db: string, work: (pool: unknown) => Promise<unknown>) =>
        work({ request: () => ({ query }) }),
    }, profile);
    expect(query).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ready: false, status: "error", code: "ESCHEMA" });
  });

  it("starts SQL before waiting for the server and retains the renderer and shutdown gates", () => {
    const source = readFileSync("electron/main.cjs","utf8").split("app.whenReady().then")[1];
    const opening = source.indexOf("startupDatabaseRestore = databaseService.preconnect()");
    expect(opening).toBeGreaterThan(0);
    expect(opening).toBeLessThan(source.indexOf("await startAppServer()"));
    expect(source).toContain("await databaseManager.discardPreconnect()");
    expect(source).toContain("held: initialRoute === \"/database-startup\"");
  });
  it("detects an early listener without waiting for the old 250ms retry", async () => {
    vi.useFakeTimers();
    try {
      const source = readFileSync("electron/main.cjs","utf8");
      const start = Date.now();
      const net = { connect: () => {
        const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
        setTimeout(() => socket.emit(Date.now() - start >= 60 ? "connect" : "error"), 0);
        return socket;
      }};
      const wait = runInNewContext(source.slice(source.indexOf("function waitForPort("), source.indexOf("async function startAppServer("))+"\nwaitForPort", { net, Date, setTimeout, clearTimeout });
      const done = vi.fn();
      void wait(1).then(done);
      const output = new EventEmitter(), early = vi.fn();
      void wait(2, 1000, output).then(early);
      await vi.advanceTimersByTimeAsync(62);
      expect(early).not.toHaveBeenCalled();
      output.emit("data", "Listening on: http://127.0.0.1:2/");
      await vi.advanceTimersByTimeAsync(2);
      expect(early).toHaveBeenCalledOnce();
      expect(output.listenerCount("data")).toBe(0);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(36);
      expect(done).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("only adopts one candidate after validation and refuses a stale target", async () => {
    const { service, manager, pools } = fixture();
    await service.preconnect();
    expect(manager.pool).toBeNull();
    expect(service.snapshot().tradingReady).toBe(false);
    const validate = vi.fn(async () => ({ ok:true, ready:true }));
    await manager.validateStartup({ ...profile }, validate, () => true);
    expect(validate).toHaveBeenCalledOnce();
    expect(pools).toHaveLength(1);
    expect(manager.pool).toBe(pools[0]);
    await manager.close();
    await service.preconnect();
    await manager.validateStartup(profile, validate, () => false);
    expect(validate).toHaveBeenCalledOnce();
    expect(manager.pool).toBeNull();
    expect(pools[1].close).toHaveBeenCalledOnce();
  });
  it("rejects changed credentials and closes superseded, cancelled and failed candidates", async () => {
    const { manager, service, pools } = fixture();
    await service.preconnect();
    await manager.validateStartup({...profile, password:"fixture"}, async () => ({ ok:true, ready:false }), () => true);
    expect(pools).toHaveLength(2);
    await service.preconnect();
    await manager.discardPreconnect();
    for (const pool of pools) expect(pool.close).toHaveBeenCalledOnce();
    const failed = fixture(async () => { throw new Error("login failed"); });
    await failed.service.preconnect();
    expect(await failed.service.restore()).toMatchObject({state:"enabled_error", connected:false, detail:{code:"EAUTH"}});
    expect(failed.pools).toHaveLength(1);
    expect(failed.pools[0].close).toHaveBeenCalledOnce();
  });
  it("skips disabled, unavailable and retained recovery profiles", async () => {
    const { secureConfig, service, pools } = fixture();
    secureConfig.enabled = () => false;
    await service.preconnect();
    secureConfig.enabled = () => true;
    service.localRecoveryPending = () => true;
    await service.preconnect();
    service.localRecoveryPending = () => false;
    secureConfig.credentials = () => { throw new Error("Vault unavailable"); };
    await service.preconnect();
    expect(pools).toHaveLength(0);
  });
  it("only publishes recent latency for the same verified pool after bootstrap", async () => {
    const { service, manager, secureConfig } = fixture();
    manager.validateStartup = async () => {
      await manager.open(profile);
      return {ok:true,ready:true,latencyMs:6};
    };
    const boot = await service.restore();
    expect(boot.state).toBe("enabled_bootstrapping");
    expect(boot.startupLatencyMs).toBeUndefined();
    expect(service.markReady().startupLatencyMs).toBe(6);
    const same = secureConfig.profile;
    secureConfig.profile = () => ({...profile,database:"other"});
    expect(service.snapshot().startupLatencyMs).toBeUndefined();
    secureConfig.profile = same;
    const pool = manager.pool;
    manager.pool = {connected:true};
    expect(service.snapshot().startupLatencyMs).toBeUndefined();
    manager.pool = pool;
    const later = vi.spyOn(performance,"now").mockReturnValue(performance.now()+61_000);
    try { expect(service.snapshot().startupLatencyMs).toBeUndefined(); } finally { later.mockRestore(); }
    service.markDegraded({code:"ETIMEOUT"});
    expect(service.markReady().startupLatencyMs).toBeUndefined();
  });
  it("a slow response from an old pool cannot fault a replacement connection", async () => {
    const { service, manager } = fixture();
    manager.pool = {connected:true,request:()=>({query:async()=>{ throw new Error("timeout"); }})};
    service.validated = true;
    service.markReady();
    const result = service.health();
    manager.pool = {connected:true};
    expect((await result).code).toBe("ECURRENT_LOCAL_CONTEXT");
    expect(service.snapshot()).toMatchObject({state:"enabled_ready",tradingReady:true,connected:true});
  });
  it("renders pending, ready, unavailable and disconnected states distinctly", () => {
    const markup = (props: Parameters<typeof DatabaseHealthCard>[0]) => renderToStaticMarkup(createElement(DatabaseHealthCard, props));
    expect(markup({state:{}})).not.toContain("Unavailable");
    expect(markup({state:ready})).toContain("Measuring…");
    const result = markup({state:ready,health:{ok:true,latencyMs:0},schema:{ok:true,ready:true}});
    expect(result).toContain("0 ms");
    expect(result).toContain("SQL connected");
    expect(result).not.toContain("Checking…");
    expect(markup({state:connecting})).toContain("Checking SQL…");
    expect(markup({state:{...connecting,state:"enabled_error"}})).toContain("SQL disconnected");
    expect(markup({state:{}, unavailable:true})).toContain("SQL status unavailable");
  });
});

function launch(held = true) {
  const { coordinateStartup } = require("../../../electron/startup-window.cjs");
  const splash = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { getURL: () => "file:///splash.html#database" }),
    destroy: vi.fn(), isDestroyed: () => false,
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(), isDestroyed: () => false, show: vi.fn(),
  });
  const gate = coordinateStartup({ splash, win, held });
  return {gate, splash, win};
}
describe("Windows launch window", () => {
  it("keeps preparation in the splash until the router leaves database startup", () => {
    const {gate, splash, win} = launch();
    gate.update(connecting);
    gate.painted();
    win.webContents.emit("did-finish-load");
    gate.update({...connecting, state:"enabled_bootstrapping", connected:true, tradingReady:true});
    win.webContents.emit("did-navigate-in-page", {}, "http://localhost/database-startup?retry=1", true);
    expect(win.show).not.toHaveBeenCalled();
    gate.update(ready);
    expect(splash.destroy).not.toHaveBeenCalled();
    win.webContents.emit("did-navigate-in-page", {}, "http://localhost/", true);
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(splash.destroy).toHaveBeenCalledTimes(1);
    expect(win.webContents.listenerCount("did-navigate-in-page")).toBe(0);
  });
  it.each([{state:"enabled_error"},{state:"enabled_degraded"},{state:"enabled_bootstrapping",detail:{code:"ESYNC_GAP_REVIEW"}},{state:"enabled_bootstrapping",startupPaused:true}])("shows actionable recovery on %o", state => {
    const {gate, win}=launch();
    gate.update({...connecting,...state});
    expect(win.show).not.toHaveBeenCalled();
    gate.painted();
    expect(win.show).toHaveBeenCalledTimes(1);
  });
  it("can open recovery manually and never blocks an unconfigured terminal", () => {
    const {gate,splash,win}=launch();
    gate.painted();
    splash.webContents.emit("did-navigate-in-page", {}, "file:///splash.html#recovery",true);
    expect(win.show).toHaveBeenCalledTimes(1);
    const web=launch(false);
    web.gate.painted();
    expect(web.win.show).toHaveBeenCalledTimes(1);
  });
  it("keeps an active download compact but repeated unchanged activity cannot hide a stall", () => {
    vi.useFakeTimers();
    try {
      const {gate,win} = launch();
      gate.painted();
      for (const processedRows of [50,100,100]) {
        vi.advanceTimersByTime(10_000);
        gate.update({startupActivity:{active:true,phase:"downloading",table:"products",processedRows}});
        expect(win.show).not.toHaveBeenCalled();
      }
      vi.advanceTimersByTime(5_000);
      expect(win.show).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("exposes stalled startup and cleans up on a closed window", () => {
    vi.useFakeTimers();
    try {
      const waiting=launch(),closed=launch();
      waiting.gate.painted();closed.gate.painted();closed.win.emit("closed");
      vi.advanceTimersByTime(30000);
      expect(waiting.win.show).toHaveBeenCalledTimes(1);
      expect(closed.win.show).not.toHaveBeenCalled();
      expect(closed.splash.destroy).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});
