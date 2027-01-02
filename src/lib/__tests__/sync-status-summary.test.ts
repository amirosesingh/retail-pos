import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as recoveryProblems from "../../platforms/windows/components/recovery-problems";
import { browserSyncSummary, heldTicketIssue, isNativeDatabaseSnapshot, nativeSyncSummary, type NativeSyncSnapshot } from "../sync-status-summary";
import { readBrowserOutboxStatus } from "../browser-sync-outbox";
const boundary = vi.hoisted(() => ({ cloud: vi.fn(), write: vi.fn(), health: vi.fn() }));
vi.mock("@/integrations/supabase/external-client", () => ({ supabaseExternal: { from: boundary.cloud, channel: boundary.cloud } }));
vi.mock("../business-storage", () => ({ readBusinessValue: () => null, writeBusinessValue: boundary.write }));
vi.mock("@/core/activation/connection-health", () => ({ checkHealth: boundary.health }));
import { checkDatabase, checkSync } from "../system-health";

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("surfaces a held-ticket mismatch without reporting an ordinary open ticket as a failure",()=>{
  const state={enabled:true,connected:true,tradingReady:true};
  const summary=(deferred:boolean)=>nativeSyncSummary({pending:0,heldStatusRecovery:{
    deferred,reviewRequired:deferred?1:0,code:deferred?"EHELD_STATUS_PARENT_REVIEW":null}},state);
  expect(summary(true).label).toBe("Held bills pending");
  expect(summary(false).label).not.toBe("Held bills pending");
});

const native = (patch: NativeSyncSnapshot = {}): NativeSyncSnapshot => ({
  pending: 0, failed: 0, conflicts: 0, running: false, paused: false,
  phase: "idle", lastError: null, lastPushAt: "2026-11-01T01:00:00.000Z", lastPullAt: "2026-11-01T01:01:00.000Z",
  ...patch,
});

describe("native journal status presentation", () => {
  it("keeps an unconfirmed queue separate from a reported zero and respects older till snapshots", () => {
    const db = { enabled: true, connected: true, tradingReady: true };
    expect(nativeSyncSummary(native({ pendingUnavailable: true }), db).pending).toBeNull();
    expect(nativeSyncSummary(native({ running: true }), db).state).not.toBe("ok");
    expect(nativeSyncSummary(native({ running: true, activeWork: null }), db).state).toBe("ok");
    expect(nativeSyncSummary(native({ downloadPending: true }), db).state).toBe("degraded");
    expect(nativeSyncSummary(native({ uploadPending: true }), db).state).toBe("degraded");
  });

  it("reads central health through the configured client without reporting access to untested data", async () => {
    const abortSignal = vi.fn().mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { message: "private detail" } });
    boundary.cloud.mockReturnValue({ select: () => ({ limit: () => ({ abortSignal }) }) });
    const healthy = await checkDatabase();
    expect(boundary.cloud).toHaveBeenCalledWith("public_flags");
    expect(healthy.state).toBe("ok");
    expect(healthy.detail).not.toMatch(/bills|members|catalogue/i);
    const failed = await checkDatabase();
    expect(failed.state).toBe("down");
    expect(failed.detail).not.toContain("private detail");
    boundary.cloud.mockReset();
  });

  it("reuses the shared web probe with its own verdict, timestamp and latency, without a second staff-client probe", async () => {
    vi.stubGlobal("window", {});
    boundary.health.mockResolvedValueOnce({ cloud: true, cloudVerdict: "verified", cloudDiagnosis: { issue: "none" }, at: 12345, cloudLatency: 1212 })
      .mockResolvedValueOnce({ cloud: false, cloudVerdict: "rejected", cloudDiagnosis: { issue: "configuration", status: 401 }, at: 13557, cloudLatency: 15000 })
      .mockResolvedValueOnce({ cloud: false, cloudVerdict: "unreachable", cloudDiagnosis: { issue: "timeout" }, at: 14567, cloudLatency: 30000 });
    expect(await checkDatabase()).toMatchObject({ state: "ok", latency: 1212, at: new Date(12345).toISOString() });
    expect(await checkDatabase()).toMatchObject({ state: "down", detail: "The central database rejected the configured connection." });
    expect(await checkDatabase()).toMatchObject({ state: "down", detail: "Database check timed out." });
    expect(boundary.cloud).not.toHaveBeenCalled();
  });

  it.each([403, 404])("keeps data read unconfirmed when the shared probe accepted the key but returned HTTP %s", async (status) => {
    vi.stubGlobal("window", {});
    boundary.health.mockResolvedValueOnce({ cloud: true, cloudVerdict: "verified", cloudDiagnosis: { issue: "none", status }, at: 12345, cloudLatency: 1212 });
    expect(await checkDatabase()).toMatchObject({ state: "degraded", detail: "The configured database responded, but the public data read was not verified." });
    expect(boundary.cloud).not.toHaveBeenCalled();
  });

  it("does not claim completion for zero queued rows while history recovery is failing", () => {
    const summary = nativeSyncSummary(native({ lastError: "ECHANGEGAP: history checkpoint expired", lastPushAt: null, lastPullAt: null }));
    expect(summary).toMatchObject({ state: "degraded", label: "Needs attention", pending: 0 });
    expect(summary.detail).toContain("ECHANGEGAP");
    expect(summary.detail).not.toMatch(/everything.*uploaded|up to date/i);
  });

  it.each([{ failed: 2 }, { conflicts: 1 }, { lastError: "Bootstrap HTTP503" }])("keeps failures visible independently of pending count: %j", patch => {
    expect(nativeSyncSummary(native(patch))).toMatchObject({ state: "degraded", label: "Needs attention" });
  });

  it("does not use an empty initial snapshot, pull-only success or an unavailable IPC read as upload proof", () => {
    expect(nativeSyncSummary({})).toMatchObject({ state: "checking", pending: null });
    expect(nativeSyncSummary(native({ lastPushAt: null }))).toMatchObject({ state: "checking", label: "Upload not confirmed" });
    expect(nativeSyncSummary(native(), {}, true)).toMatchObject({ state: "degraded", label: "Status unavailable", pending: null });
    expect(nativeSyncSummary(null)).toMatchObject({ state: "degraded", label: "Status unavailable" });
  });

  it.each([undefined, null, -1, "", true, Number.NaN])("does not turn an unconfirmed counter into a zero-success result: %j", pending => {
    expect(nativeSyncSummary(native({ pending }))).toMatchObject({ state: "checking", pending: null });
  });

  it("requires valid error/conflict counters as well as an upload timestamp before showing clear", () => {
    expect(nativeSyncSummary(native({ failed: undefined }))).toMatchObject({ state: "checking" });
    expect(nativeSyncSummary(native({ conflicts: Number.NaN }))).toMatchObject({ state: "checking" });
    expect(nativeSyncSummary(native({ lastPushAt: "not a timestamp" }))).toMatchObject({ state: "checking" });
    expect(nativeSyncSummary(native())).toMatchObject({ state: "checking", label: "Database status not confirmed" });
  });

  it("shows paused, running, pending and local preparation states without completion claims", () => {
    expect(nativeSyncSummary(native({ paused: true }))).toMatchObject({ state: "degraded", label: "Paused" });
    expect(nativeSyncSummary(native({ running: true, phase: "pushing" }))).toMatchObject({ state: "checking", label: "Sending updates" });
    expect(nativeSyncSummary(native({ running: true, phase: "pulling" }))).toMatchObject({ state: "checking", label: "Receiving updates" });
    expect(nativeSyncSummary(native({ pending: 12 }))).toMatchObject({ state: "degraded", label: "Waiting to upload", pending: 12 });
    expect(nativeSyncSummary(native(), { connected: false })).toMatchObject({ state: "degraded", label: "Local SQL unavailable" });
    expect(nativeSyncSummary(native(), { connected: true, tradingReady: false })).toMatchObject({ state: "checking", label: "Preparing local database" });
  });

  it("does not hide existing native work when local SQL is disabled or the browser has no batches", () => {
    expect(nativeSyncSummary(native(), { enabled: false })).toMatchObject({ label: "Local sync disabled" });
    expect(nativeSyncSummary(native({ pending: 3 }), { enabled: false })).toMatchObject({ state: "degraded", pending: 3 });
    expect(nativeSyncSummary(native({ lastError: "Upload failed" }), { state: "disabled" })).toMatchObject({ state: "degraded", label: "Needs attention" });
    expect(nativeSyncSummary(null, { enabled: false }, true).detail).toContain("has not been checked");
  });

  it("uses scoped queue wording after a confirmed successful upload and changes no input facts", () => {
    const snapshot = Object.freeze(native());
    const database = Object.freeze({ connected: true, enabled: true, tradingReady: true });
    const before = JSON.stringify({ snapshot, database });
    const summary = nativeSyncSummary(snapshot, database);
    expect(summary).toMatchObject({ state: "ok", label: "Journal queue clear", pending: 0 });
    expect(summary.detail).toContain("does not verify historical data completeness");
    expect(JSON.stringify({ snapshot, database })).toBe(before);
  });

  it("reports a held grouped download even with an empty journal and only for its branch", () => {
    const snapshot = native({ groupedSettingsPilot: { status: "REVIEW_REQUIRED", branchId: "branch-a" } });
    const database = { enabled: true, connected: true, detail: { branchId: "branch-a" } };
    expect(nativeSyncSummary(snapshot, database)).toMatchObject({ state: "degraded", label: "Sync needs review", pending: 0 });
    expect(nativeSyncSummary(snapshot, { ...database, detail: { branchId: "branch-b" } })).toMatchObject({
      state: "ok", label: "Journal queue clear",
    });
  });
});

describe("durable browser queue status presentation", () => {
  it("shows all persisted pending batches independently of whether a retry is due", () => {
    expect(browserSyncSummary({ state: "ready", pending: 37 }, true)).toMatchObject({ state: "degraded", pending: 37 });
    expect(browserSyncSummary({ state: "ready", pending: 37 }, false)).toMatchObject({ state: "degraded", label: "Offline", pending: 37 });
  });

  it("does not describe unknown storage as an empty uploaded queue", () => {
    const summary = browserSyncSummary({ state: "unavailable", pending: null }, true);
    expect(summary).toMatchObject({ state: "degraded", pending: null });
    expect(summary.detail).toContain("not confirmed");
  });

  it("distinguishes a fresh device from a verified empty persisted queue without claiming all data uploaded", () => {
    for (const state of ["ready", "uninitialized"] as const) {
      const summary = browserSyncSummary({ state, pending: 0 }, true);
      expect(summary).toMatchObject({ state: "ok", pending: 0 });
      expect(summary.detail).not.toMatch(/everything.*uploaded|up to date/i);
    }
    expect(browserSyncSummary({ state: "ready", pending: 0 }, false)).toMatchObject({ state: "degraded", label: "Offline" });
  });
});

/** A diagnostic IndexedDB boundary: only count is implemented, so a payload
 * read or any writer cannot accidentally pass as a status-only operation. */
function browserStorage(mode: "ready" | "fresh" | "blocked" | "error" | "missing store" | "hang" = "ready", pending = 37) {
  type Handler = (() => void) | null;
  const writes = { put: vi.fn(), delete: vi.fn(), clear: vi.fn(), getAll: vi.fn(), openCursor: vi.fn() };
  const countRequest: { result: number; onsuccess: Handler; onerror: Handler } = { result: pending, onsuccess: null, onerror: null };
  const transaction = { oncomplete: null as Handler, onabort: null as Handler, onerror: null as Handler,
    abort: vi.fn(() => { void Promise.resolve().then(() => transaction.onabort?.()); }),
    objectStore: vi.fn(() => ({ ...writes, count: vi.fn(() => countRequest) })) };
  const db = { onversionchange: null as Handler, close: vi.fn(),
    objectStoreNames: { contains: vi.fn(() => mode !== "missing store") },
    transaction: vi.fn(() => { void Promise.resolve().then(() => { countRequest.onsuccess?.(); transaction.oncomplete?.(); }); return transaction; }) };
  const request = { result: db, transaction: { abort: vi.fn(() => { void Promise.resolve().then(() => request.onerror?.()); }) },
    onsuccess: null as Handler, onerror: null as Handler, onblocked: null as Handler, onupgradeneeded: null as Handler };
  const factory = { open: vi.fn(() => {
    void Promise.resolve().then(() => {
      if (mode === "fresh") request.onupgradeneeded?.();
      else if (mode === "blocked") request.onblocked?.();
      else if (mode === "error") request.onerror?.();
      else if (mode !== "hang") request.onsuccess?.();
    });
    return request;
  }) };
  vi.stubGlobal("indexedDB", factory);
  return { factory, request, db, transaction, countRequest, writes };
}

describe("read-only persisted browser outbox diagnostics", () => {
  it("counts the actual store in a readonly transaction without version/schema or payload access", async () => {
    const f = browserStorage();
    expect(await readBrowserOutboxStatus()).toEqual({ state: "ready", pending: 37 });
    expect(f.factory.open).toHaveBeenCalledExactlyOnceWith("retail-pos-browser-sync");
    expect(f.db.transaction).toHaveBeenCalledExactlyOnceWith("pending-batches", "readonly");
    expect(f.db.close).toHaveBeenCalledOnce();
    for (const writer of Object.values(f.writes)) expect(writer).not.toHaveBeenCalled();
  });

  it("aborts a fresh-database upgrade rather than creating storage", async () => {
    const f = browserStorage("fresh");
    expect(await readBrowserOutboxStatus()).toEqual({ state: "uninitialized", pending: 0 });
    expect(f.request.transaction.abort).toHaveBeenCalledOnce();
    expect(f.db.transaction).not.toHaveBeenCalled();
  });

  it.each(["blocked", "error", "missing store"] as const)("reports %s as unavailable, not zero", async mode => {
    browserStorage(mode);
    expect(await readBrowserOutboxStatus()).toEqual({ state: "unavailable", pending: null });
  });

  it("bounds a stalled local read and closes a late connection without reading records", async () => {
    vi.useFakeTimers();
    const f = browserStorage("hang");
    const read = readBrowserOutboxStatus();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await read).toEqual({ state: "unavailable", pending: null });
    f.request.onsuccess?.();
    expect(f.db.close).toHaveBeenCalledOnce();
    expect(f.db.transaction).not.toHaveBeenCalled();
  });

  it("closes a late connection after a blocked result instead of starting another transaction", async () => {
    const f = browserStorage("blocked");
    expect(await readBrowserOutboxStatus()).toEqual({ state: "unavailable", pending: null });
    f.request.onsuccess?.();
    expect(f.db.close).toHaveBeenCalledOnce(); expect(f.db.transaction).not.toHaveBeenCalled();
  });

  it.each(["count error", "version change"])("returns unavailable and aborts only its own readonly transaction on %s", async fault => {
    const f = browserStorage("hang");
    const read = readBrowserOutboxStatus();
    f.request.onsuccess?.();
    if (fault === "count error") f.countRequest.onerror?.(); else f.db.onversionchange?.();
    expect(await read).toEqual({ state: "unavailable", pending: null });
    expect(f.transaction.abort).toHaveBeenCalledOnce(); expect(f.db.close).toHaveBeenCalledOnce();
    for (const writer of Object.values(f.writes)) expect(writer).not.toHaveBeenCalled();
  });
});

describe("existing health-check transport integration", () => {
  it("reads the actual native error instead of the renderer's compatibility zero", async () => {
    browserStorage("ready", 0);
    const getStatus = vi.fn(async () => native({ lastError: "ECHANGEGAP", lastPushAt: null }));
    const getState = vi.fn(async () => ({ connected: true, enabled: true, tradingReady: true }));
    vi.stubGlobal("window", { pos: { sync: { getStatus }, database: { getState } } });
    vi.stubGlobal("navigator", { onLine: true });
    const summary = await checkSync();
    expect(summary).toMatchObject({ id: "sync", state: "degraded" });
    expect(summary.detail).toContain("ECHANGEGAP");
    expect(summary.detail).not.toMatch(/everything.*uploaded|up to date/i);
    expect(getStatus).toHaveBeenCalledOnce(); expect(getState).toHaveBeenCalledOnce();
    expect(boundary.cloud).not.toHaveBeenCalled(); expect(boundary.write).not.toHaveBeenCalled();
  });

  it("preserves pending native work and pending browser batches together during online fallback", async () => {
    browserStorage("ready", 6);
    vi.stubGlobal("window", { pos: { sync: { getStatus: async () => native({ pending: 3 }) }, database: { getState: async () => ({ enabled: true, connected: true }) } } });
    vi.stubGlobal("navigator", { onLine: true });
    const result = await checkSync();
    expect(result.state).toBe("degraded");
    expect(result.detail).toContain("3 journal changes"); expect(result.detail).toContain("6 saved browser upload batches");
  });

  it("does not claim success after a native IPC rejection or missing native status capability", async () => {
    browserStorage("ready", 0);
    vi.stubGlobal("navigator", { onLine: true });
    for (const sync of [{ getStatus: async () => { throw Error("IPC unavailable"); } }, {}]) {
      vi.stubGlobal("window", { pos: { sync, database: { getState: async () => ({ enabled: true }) } } });
      expect(await checkSync()).toMatchObject({ state: "degraded" });
    }
  });

  it("does not treat a missing database bridge as a confirmed native database", async () => {
    browserStorage("ready", 0);
    vi.stubGlobal("window", { pos: { sync: { getStatus: async () => native() } } });
    vi.stubGlobal("navigator", { onLine: true });
    expect(await checkSync()).toMatchObject({ state: "degraded" });
  });

  it.each([undefined, null, 42, "ready", [], {}])("rejects missing or malformed fulfilled database metadata: %j", async value => {
    browserStorage("ready", 0);
    vi.stubGlobal("window", { pos: { sync: { getStatus: async () => native() }, database: { getState: async () => value } } });
    vi.stubGlobal("navigator", { onLine: true });
    expect(await checkSync()).toMatchObject({ state: "degraded" });
  });

  it("bounds a stalled native status read without adding retries or leaving timers running", async () => {
    vi.useFakeTimers(); browserStorage("ready", 0);
    const getStatus = vi.fn(() => new Promise<NativeSyncSnapshot>(() => undefined));
    vi.stubGlobal("window", { pos: { sync: { getStatus }, database: { getState: async () => ({ enabled: true }) } } });
    vi.stubGlobal("navigator", { onLine: true });
    const read = checkSync();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await read).toMatchObject({ state: "degraded" });
    expect(getStatus).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });

  it("handles disabled native SQL and a fresh browser without inventing a configured local queue", async () => {
    browserStorage("fresh");
    vi.stubGlobal("window", { pos: { sync: { getStatus: async () => native({ lastPushAt: null }) }, database: { getState: async () => ({ enabled: false }) } } });
    vi.stubGlobal("navigator", { onLine: true });
    const result = await checkSync();
    expect(result.state).toBe("ok"); expect(result.detail).toContain("disabled");
    expect(result.detail).not.toMatch(/everything.*uploaded|up to date/i);
  });

  it("reports browser/mobile durable batches without requiring a native bridge", async () => {
    browserStorage("ready", 37);
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { onLine: true });
    expect(await checkSync()).toMatchObject({ state: "degraded", detail: "37 saved browser upload batches are waiting to upload." });
    expect(boundary.cloud).not.toHaveBeenCalled(); expect(boundary.write).not.toHaveBeenCalled();
  });

  it("recovers its presentation from a fresh snapshot without retrying work or using saved past errors", async () => {
    browserStorage("ready", 0);
    let snapshot = native({ lastError: "temporary error" });
    const api = { getStatus: vi.fn(async () => snapshot), runNow: vi.fn(), pause: vi.fn(), resume: vi.fn() };
    vi.stubGlobal("window", { pos: { sync: api, database: { getState: async () => ({ enabled: true, connected: true }) } } });
    vi.stubGlobal("navigator", { onLine: true });
    expect((await checkSync()).state).toBe("degraded");
    snapshot = native();
    expect((await checkSync()).state).toBe("ok");
    for (const action of [api.runNow, api.pause, api.resume, boundary.cloud, boundary.write]) expect(action).not.toHaveBeenCalled();
  });
});

/** Execute the actual TSX component's hooks and async handlers. The JSX tree is
 * an inspectable value; a separate Chrome fixture verifies real React rendering. */
function panelHarness(databaseRead: unknown, syncResult: unknown = { ok: true }, options: {
  schema?: unknown; readSchema?: () => Promise<unknown>;
  branchId?: string; sync?: unknown; failures?: unknown; reviewOperator?: string; evidence?: (entry: unknown) => Promise<unknown>;
} = {}) {
  const ts = createRequire(import.meta.url)("typescript") as typeof import("typescript");
  const source = readFileSync("src/platforms/windows/components/LocalDatabaseOperations.tsx", "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  type Element = { type: unknown; props: { children?: unknown; role?: string; "aria-label"?: string; onClick?: () => Promise<void>; className?: string } };
  let cursor = 0;
  const values: unknown[] = [], effects: (() => void)[] = [];
  const react = {
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in values)) values[index] = typeof initial === "function" ? initial() : initial;
      return [values[index], (next: unknown) => { values[index] = typeof next === "function" ? next(values[index]) : next; }];
    },
    useRef(initial: unknown) { const index = cursor++; return values[index] ??= { current: initial }; },
    useCallback(callback: unknown) { cursor++; return callback; },
    useMemo(factory:()=>unknown) { return factory(); },
    useEffect(effect: () => void) { const index = cursor++; if (!(index in values)) { values[index] = true; effects.push(effect); } },
  };
  let databaseCallback: ((next: unknown) => void) | undefined;
  let syncCallback: ((next: unknown) => void) | undefined;
  let releaseHealth!: (value: unknown) => void;
  const health = new Promise(resolve => { releaseHealth = resolve; });
  const api = {
    database: { getState: async () => databaseRead, health: () => health, schemaStatus: options.readSchema ?? (async () => options.schema ?? { ok: true }),
      subscribe: (callback: (next: unknown) => void) => { databaseCallback = callback; return () => undefined; } },
    jobs: { getActive: async () => null, subscribe: () => () => undefined },
    sync: { getStatus: async () => options.sync ?? native(), getFailures: async () => options.failures ?? {},
      getRecoveryEvidence: options.evidence, runNow: vi.fn(async () => syncResult),
      subscribe: (callback: (next: unknown) => void) => { syncCallback = callback; return () => undefined; } },
  };
  const exports: { LocalDatabaseOperations?: (props: { branchId?: string; reviewOperator?: string }) => Element | null } = {};
  runInNewContext(compiled, {
    exports, window: { pos: api }, require: (name: string) => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx: (type: unknown, props: Element["props"]) => ({ type, props }), jsxs: (type: unknown, props: Element["props"]) => ({ type, props }) };
      if (name === "@/lib/sync-subject") return { subject: String };
      if (name === "./recovery-problems") return recoveryProblems;
      if (name === "@/lib/sync-status-summary") return { nativeSyncSummary, heldTicketIssue, isNativeDatabaseSnapshot };
      if (name === "@/lib/branch-id") return { sameBranchId: (left: unknown, right: unknown) => left === right };
      if (name === "@/lib/time-zone") return { formatDateTime: String };
      if (name === "@/core/activation/terminal-tokens") return { mirrorTerminalConfigToDesktop: async () => undefined };
      return new Proxy({}, { get: (_target, key) => String(key) });
    },
  });
  const render = () => { cursor = 0; return exports.LocalDatabaseOperations!({ branchId: options.branchId, reviewOperator: options.reviewOperator }); };
  const first = render();
  effects.splice(0).forEach(effect => effect());
  const settle = async () => { releaseHealth({ ok: true }); for (let index = 0; index < 20; index++) await Promise.resolve(); };
  const diagnostics = () => {
    const card = (render()?.props.children as Element[])?.[0];
    expect(card?.type).toBe("DatabaseHealthCard");
    const props = card.props as { health?: unknown; schema?: unknown };
    return [props.health, props.schema];
  };
  const status = (tree: unknown): string | null => {
    if (Array.isArray(tree)) return tree.map(status).find(value => value !== null) ?? null;
    if (!tree || typeof tree !== "object") return null;
    const element = tree as Element;
    return element.props?.role === "status" ? String(element.props.children) : status(element.props?.children);
  };
  const findText = (tree: unknown, value: string): Element | undefined => {
    if (Array.isArray(tree)) return tree.map(node => findText(node, value)).find(Boolean);
    if (!tree || typeof tree !== "object") return undefined;
    const node = tree as Element;
    return node.props?.children === value || node.props?.["aria-label"] === value ? node : findText(node.props?.children, value);
  };
  const findElement = (tree: unknown, type: string, text?: string): Element | undefined => {
    if (Array.isArray(tree)) return tree.map(node => findElement(node, type, text)).find(Boolean);
    if (!tree || typeof tree !== "object") return undefined;
    const node = tree as Element, children = node.props?.children;
    if (node.type === type && (!text || [children].flat().includes(text))) return node;
    return findElement(children, type, text);
  };
  return { first, render, settle, status, findText, findElement, diagnostics, runNow: api.sync.runNow,
    emitDatabase: (next: unknown) => databaseCallback!(next), emitSync: (next: unknown) => syncCallback!(next) };
}

describe("actual local panel database freshness", () => {
  const ready = { enabled: true, connected: true, tradingReady: true, state: "enabled_ready" };

  it("shows a completed health probe while the schema inspection is still running", async () => {
    const panel = panelHarness(ready, undefined, { readSchema: () => new Promise(() => {}) });
    await panel.settle();
    expect(panel.diagnostics()).toEqual([{ ok: true }, {}]);
    expect(panel.status(panel.render())).toBe("Journal queue clear");
  });

  it("uses recent native startup evidence immediately, then refreshes the latency", async () => {
    const readSchema = vi.fn().mockResolvedValue({ ok: true, ready: true });
    const panel = panelHarness({ ...ready, startupLatencyMs: 0 }, undefined, { readSchema });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(panel.diagnostics()).toEqual([{ ok: true, latencyMs: 0 }, { ok: true, ready: true }]);
    await panel.settle();
    expect(panel.diagnostics()[0]).toEqual({ ok: true });
    expect(readSchema).not.toHaveBeenCalled();
    const refresh = panel.findText(panel.render(), "Refresh errors");
    expect(refresh?.props.onClick).toBeDefined();
    await refresh!.props.onClick!();
    await panel.settle();
    expect(readSchema).toHaveBeenCalledOnce();
    panel.emitDatabase({ ...ready, connected: false, startupLatencyMs: 7 });
    expect(panel.diagnostics()).toEqual([{}, {}]);
  });

  it("keeps both database diagnostics while sync starts and finishes during inspection", async () => {
    const panel = panelHarness(ready, undefined, { schema: { ok: true, ready: false } });
    panel.emitSync({ ...native(), running: true });
    panel.emitSync({ ...native(), running: false });
    await panel.settle();
    expect(panel.diagnostics()).toEqual([{ ok: true }, { ok: true, ready: false }]);
    expect(panel.runNow).not.toHaveBeenCalled();
  });

  it("does not display the previous connection's diagnostics after disconnecting", async () => {
    const panel = panelHarness(ready);
    await panel.settle();
    panel.emitDatabase({ enabled: true, connected: false, state: "unavailable" });
    expect(panel.diagnostics()).toEqual([{}, {}]);
  });

  it("keeps a slow old profile from overwriting the new profile and ignores repeated progress", async () => {
    let releaseOld!: (value: unknown) => void;
    const old = new Promise(resolve => { releaseOld = resolve; });
    const readSchema = vi.fn().mockReturnValueOnce(old).mockResolvedValue({ ok: true, ready: true });
    const panel = panelHarness({ ...ready, profile: { database: "A" } }, undefined, { readSchema });
    await panel.settle();
    expect(readSchema).toHaveBeenCalledTimes(1);
    const next = { ...ready, profile: { database: "B" } };
    panel.emitDatabase(next);
    panel.emitDatabase(next);
    panel.emitSync({ ...native(), running: true });
    await panel.settle();
    releaseOld({ ok: false });
    await panel.settle();
    expect(readSchema).toHaveBeenCalledTimes(2);
    expect(panel.diagnostics()).toEqual([{ ok: true }, { ok: true, ready: true }]);
  });

  it("distinguishes count equality from verified contents", async () => {
    const panel = panelHarness(ready, undefined, { sync: { ...native(), tables: [
      { table: "products", local: "3", cloud: "3", status: "SYNCED", verified: false },
      { table: "sales", local: "2", cloud: "2", status: "VERIFIED", verified: true },
      { table: "sale_items", local: "1", cloud: "2", status: "DIFFERENT", verified: false },
    ] } });
    await panel.settle();
    const tree = panel.render();
    expect(panel.findText(tree, "Counts match · data not verified")?.props.className).toBe("text-muted-foreground");
    expect(panel.findText(tree, "Data verified")?.props.className).toContain("text-emerald");
    expect(panel.findText(tree, "Differences found")?.props.className).toBe("text-destructive");
    expect(panel.findText(tree, "SYNCED")).toBeUndefined();
  });

  it("keeps preserved local work visible while online recovery disables the SQL path", async () => {
    const panel = panelHarness({ state: "disabled", enabled: false, connected: false, tradingReady: false, localRecoveryPending: true });
    await panel.settle();
    const tree = panel.render();
    expect(tree).not.toBeNull();
    expect(panel.findText(tree, "Previous local work needs recovery")).toBeDefined();
    expect(panel.status(tree)).toContain("records have not been marked synchronized");
    expect(panel.status(tree)).toContain("using the saved online database");
    expect(panel.findText(tree, "Sync now")).toBeUndefined();
    expect(panel.findText(tree, "Journal queue clear")).toBeUndefined();
  });

  it("keeps a retained closing review accessible only in the matching recovery branch", async () => {
    const sync = { ...native(), lastError: "Authorization requests differ", recoveryRun: {
      branchId: "branch-a", phase: "held", running: false, total: 2, verified: 0,
      holds: [{table: "shifts", code: "ELOCAL_PENDING_UNVERIFIED", reason: "Saved shift needs verification"},
        {table: "authorization_requests", code: "ESYNC_GAP_REVIEW", reason: "Local and central records differ"}],
    }};
    for (const [branchId, reviewOperator, visible] of [
      ["branch-a", "admin", true], ["branch-b", "admin", false], ["branch-a", undefined, false],
    ] as const) {
      const panel = panelHarness(ready, undefined, { branchId, reviewOperator, sync });
      await panel.settle();
      const button = panel.findElement(panel.render(), "Button", "Database errors");
      expect(button?.props.onClick).toBeTypeOf("function");
      await button!.props.onClick!();
      await panel.settle();
      const review = panel.findElement(panel.render(), "LegacyShiftRecoveryReview");
      if (visible) expect(review?.props).toMatchObject({ inline: true, includeShifts: true });
      else expect(review).toBeUndefined();
    }
  });

  it("shows a grouped settings pilot only for the current branch", async () => {
    const sync = { ...native(), groupedSettingsPilot: { status: "REVIEW_REQUIRED", branchId: "branch-a", position: { seq: "7" } },
      storeSettingsEditUpload: { status: "REVIEW_REQUIRED", branchId: "branch-a" } };
    const sameBranch = panelHarness(ready, undefined, { branchId: "branch-a", sync });
    const otherBranch = panelHarness(ready, undefined, { branchId: "branch-b", sync });
    await Promise.all([sameBranch.settle(), otherBranch.settle()]);
    expect(sameBranch.findText(sameBranch.render(), "Store settings download")).toBeDefined();
    expect(sameBranch.findText(sameBranch.render(), "Store settings upload")).toBeDefined();
    expect(sameBranch.status(sameBranch.render())).toBe("Sync needs review");
    expect(otherBranch.findText(otherBranch.render(), "Store settings download")).toBeUndefined();
    expect(otherBranch.findText(otherBranch.render(), "Store settings upload")).toBeUndefined();
    expect(otherBranch.status(otherBranch.render())).toBe("Journal queue clear");
  });

  it("reports pending protected history after manual sync without a green completion", async () => {
    const panel = panelHarness(ready, { ok: true, historyPending: true });
    await panel.settle();
    await panel.findText(panel.render(), "Sync now")!.props.onClick!();
    const tree = panel.render();
    const message = panel.findText(tree, "Protected history is still pending.");
    expect(message?.props.className).toContain("text-muted-foreground");
    expect(panel.findText(tree, "Synchronization completed.")).toBeUndefined();
  });

  it("keeps unconfirmed stock history visible after an otherwise successful manual sync", async () => {
    const panel = panelHarness(ready, { ok: true, heldStockHistoryAggregates: 1 });
    await panel.settle();
    await panel.findText(panel.render(), "Sync now")!.props.onClick!();
    const tree = panel.render();
    expect(panel.findText(tree, "Stock history still needs verification.")?.props.className).toContain("text-muted-foreground");
    expect(panel.findText(tree, "Synchronization completed.")).toBeUndefined();
  });

  it("groups repeated opening diagnostics and preserves the distinct source review on a ready database", async () => {
    const code = "FIN62_OPEN_BIRTH_NOT_EMPTY";
    const raw = `${code} (table: transaction batch)`;
    const source = "Stock history needs source/author review (ESTOCK_HISTORY_AUTHOR_REQUIRED).";
    const panel = panelHarness(ready, { ok: false, error: raw }, {
      sync: native({ lastError: raw, pending: 2 }),
      failures: {
        databaseErrors: ["manual", "runtime", "bootstrap", "database.state"].map(stage => ({
          id: stage, stage, code: "P0001", message: stage === "manual" ? raw : code,
        })),
        businessBatches: [{ aggregate_id: "opening", entity_type: "shifts", attempts: 671, error: code },
          { aggregate_id: "movement", entity_type: "stock_history_movements", attempts: 39, error: source }],
      },
    });
    await panel.settle();
    expect(panel.findText(panel.render(), "Saved shift opening needs review")?.type).toBe("summary");
    expect(panel.findText(panel.render(), source)).toBeDefined();
    expect(panel.findText(panel.render(), "Open Database Settings")).toBeUndefined();
    await panel.findText(panel.render(), "Sync now")!.props.onClick!();
    expect(panel.findText(panel.render(), "Saved shift opening needs review. The central database found a sale linked to the shift when verifying its opening.")).toBeDefined();
    expect(panel.findText(panel.render(), "Synchronization completed.")).toBeUndefined();
  });

  it("keeps an existing central shift separate from a sale-linked opening or a connectivity failure", async () => {
    const code = "FIN62_OPEN_ORIGIN_NOT_NEW";
    const raw = `${code} (table: shifts)`;
    const panel = panelHarness(ready, { ok: false, error: raw }, {
      sync: native({ lastError: raw, pending: 1 }),
      failures: { databaseErrors: [{ id: "opening", stage: "push", code: "P0001", message: raw }] },
    });
    await panel.settle();
    expect(panel.findText(panel.render(), "Existing shift opening needs review")?.type).toBe("summary");
    expect(panel.findText(panel.render(), "Saved shift opening needs review")).toBeUndefined();
    expect(panel.findText(panel.render(), "Open Database Settings")).toBeUndefined();
    await panel.findText(panel.render(), "Sync now")!.props.onClick!();
    expect(panel.findText(panel.render(), "Existing shift opening needs review. The central database already has this shift or its opening record. Verify the saved opening before retrying.")).toBeDefined();
    expect(panel.findText(panel.render(), "Synchronization completed.")).toBeUndefined();
  });

  it("opens a read-only verification for the exact stock batch and never treats a missing receipt as verified", async () => {
    const batchId = "11111111-1111-4111-8111-111111111111";
    const reference = "22222222-2222-4222-8222-222222222222";
    const reply = { ok: true, batchId, kind: "stock", branchId: "branch-a", reference, savedAt: "2026-11-26T04:00:00Z",
      savedRows: 1, queuedRows: 1, originalProof: "missing", receipt: null };
    const evidence = vi.fn(async (): Promise<unknown> => reply);
    const options = { branchId: "branch-a", reviewOperator: "operator", evidence,
      failures: { businessBatches: [{ aggregate_id: batchId, entity_type: "stock_history_movements",
        error: "Stock history needs source/author review (ESTOCK_HISTORY_AUTHOR_REQUIRED). Existing business data and pending evidence are retained." }] } };
    const panel = panelHarness(ready, undefined, options);
    await panel.settle();
    expect(panel.findText(panel.render(), "Needs verification")).toBeDefined();
    await panel.findText(panel.render(), "Verify saved record")!.props.onClick!();
    expect(evidence).toHaveBeenCalledExactlyOnceWith({ batchId, kind: "stock" });
    expect(panel.findText(panel.render(), reference)).toBeDefined();
    expect(panel.findText(panel.render(), "No matching acceptance receipt saved on this till")).toBeDefined();
    expect(panel.findText(panel.render(), "Stock movement acceptance saved")).toBeUndefined();
    expect(panel.runNow).not.toHaveBeenCalled();

    evidence.mockResolvedValueOnce({ ...reply, receipt: "stock" });
    await panel.findText(panel.render(), "Check again")!.props.onClick!();
    expect(panel.findText(panel.render(), "Evidence could not be confirmed for this saved batch.")).toBeDefined();
    expect(panel.findText(panel.render(), "Stock movement acceptance saved")).toBeUndefined();

    options.failures.businessBatches = [];
    panel.emitSync({ running: true });
    panel.emitSync({ running: false });
    await panel.settle();
    expect(panel.findText(panel.render(), "Verify saved record")).toBeUndefined();
    evidence.mockResolvedValueOnce({ ...reply, queuedRows: 0, receipt: "stock" });
    await panel.findText(panel.render(), "Check again")!.props.onClick!();
    expect(panel.findText(panel.render(), "Stock movement acceptance saved")).toBeDefined();
    panel.emitDatabase({ ...ready, connected: false });
    expect(panel.findText(panel.render(), "Stock movement acceptance saved")).toBeUndefined();
  });

  it("checks each listed operation once, in order, keeping receipts separate from missing proof and sale metadata", async () => {
    const ids=[1,2,3,4].map(n=>String(n).repeat(8)+"-1111-4111-8111-111111111111");
    const batches=ids.map((aggregate_id,i)=>({aggregate_id,entity_type:i===2?"sales":"stock_history_movements",
      error:i===2?"FIN62_SALE_BIRTH_ALREADY_EXISTS":"ESTOCK_HISTORY_AUTHOR_REQUIRED"}));
    let active=0,peak=0;
    const evidence=vi.fn(async (arg:unknown)=>{
      const {kind,batchId}=arg as {kind:string;batchId:string};
      active++; peak=Math.max(active,peak);await Promise.resolve(); active--;
      if(batchId===ids[0])throw Error("Connection lost");
      return {ok:true,batchId,kind,branchId:"branch-a",reference:batchId,savedAt:"2026-12-18T00:00:00Z",
        savedRows:1,queuedRows:batchId===ids[3]?1:0,originalProof:"saved",
        receipt:kind==="sale"?"financial-metadata":batchId===ids[1]?"stock":null};
    });
    const panel=panelHarness(ready,undefined,{branchId:"branch-a",reviewOperator:"admin",evidence,
      failures:{businessBatches:[...batches,batches[0]]}});
    await panel.settle();
    const check=panel.findText(panel.render(),"Verify all")!;
    await Promise.all([check.props.onClick!(),check.props.onClick!()]);
    expect(peak).toBe(1);expect(evidence.mock.calls.map(call=>(call[0] as {batchId:string}).batchId)).toEqual(ids);
    for(const text of ["Evidence could not be confirmed for this saved batch.","Matching stock receipt found",
      "Sale needs a receipt check","Waiting for a receipt","Financial history receipt saved. Complete sale acceptance remains unconfirmed."])
      expect(panel.findText(panel.render(),text)).toBeDefined();
    expect(panel.runNow).not.toHaveBeenCalled();
  });

  it("does not restore a stale connected snapshot after a newer disconnect event", async () => {
    const panel = panelHarness(ready);
    panel.emitDatabase({ ...ready, connected: false });
    expect(panel.status(panel.render())).toBe("Local SQL unavailable");
    await panel.settle();
    expect(panel.status(panel.render())).toBe("Local SQL unavailable");
  });

  it("does not reopen the panel after a newer database-disabled event", async () => {
    const panel = panelHarness(ready);
    panel.emitDatabase({ enabled: false, state: "disabled" });
    expect(panel.render()).toBeNull();
    await panel.settle();
    expect(panel.render()).toBeNull();
  });

  it("does not overwrite a newer valid event with an older missing database result", async () => {
    const panel = panelHarness(undefined);
    panel.emitDatabase(ready);
    await panel.settle();
    expect(panel.status(panel.render())).toBe("Journal queue clear");
  });

  it("keeps a fulfilled missing database result unknown even when sync counters look healthy", async () => {
    const panel = panelHarness(undefined);
    await panel.settle();
    expect(panel.status(panel.render())).toBe("Status unavailable");
  });
});
