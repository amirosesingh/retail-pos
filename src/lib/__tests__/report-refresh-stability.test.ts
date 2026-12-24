import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Sale } from "@/core/types/pos-types";
import { QueryClient, onlineManager } from "@tanstack/query-core";
const cache = vi.hoisted(() => ({ client: null as unknown as import("@tanstack/query-core").QueryClient }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => cache.client }));
const harness = vi.hoisted(() => ({
  auth: { ready: true, user: { staffId: "operator" } as { staffId: string } | null },
  management: false, mode: "online" as "online" | "local",
  values: [] as unknown[],
  cursor: 0,
  effectCursor: 0,
  effects: [] as { deps: unknown[]; cleanup?: () => void }[],
  pending: [] as (() => void)[],
  focus: null as null | (() => void), salesChange: null as null | ((change?: { storeId?: string | null }) => void),
}));
vi.mock("../pos-auth", () => ({ useAuth: () => harness.auth }));
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = initial;
    return [
      harness.values[index],
      (next: unknown) => {
        harness.values[index] = typeof next === "function" ? next(harness.values[index]) : next;
      },
    ];
  },
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: () => void, deps: unknown[]) => {
    const index = harness.cursor++;
    const previous = harness.values[index] as { fn: () => void; deps: unknown[] } | undefined;
    if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return previous.fn;
    harness.values[index] = { fn, deps };
    return fn;
  },
  useRef: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = { current: initial };
    return harness.values[index];
  },
  useEffect: (fn: () => void | (() => void), deps: unknown[]) => {
    const index = harness.effectCursor++;
    const old = harness.effects[index];
    if (old && deps.every((value, i) => Object.is(value, old.deps[i]))) return;
    harness.pending.push(() => {
      old?.cleanup?.();
      const cleanup = fn();
      harness.effects[index] = { deps, cleanup: cleanup || undefined };
    });
  },
}));
const load = vi.hoisted(() => vi.fn());
const multi = vi.hoisted(() => vi.fn());
vi.mock("@/core/api/pos-db", () => ({ loadCloudReportSalesPage: multi, loadSalesPage: (...args: unknown[]) => load(...args), rowToSale: (row: Sale) => row }));
const managementRead = vi.hoisted(() => vi.fn());
vi.mock("../management-device", () => ({ isManagementDevice: () => harness.management }));
vi.mock("@/core/local-db/db-mode", () => ({ effectiveDatabaseMode: () => harness.mode }));
vi.mock("../management-report-client", () => ({ readManagementReport: (...args: unknown[]) => managementRead(...args) }));
vi.mock("../sync-engine", () => ({ subscribeSalesChange: (fn: (change?: { storeId?: string | null }) => void) => { harness.salesChange = fn; return () => {}; } }));
vi.mock("../data-progress", () => ({
  beginDataTask: () => ({ report: vi.fn(), finish: vi.fn() }),
}));
vi.mock("../background-refresh", () => ({ subscribeBackgroundRefresh: (fn: () => void) => {
  harness.focus = fn;
  return () => { harness.focus = null; };
} }));
import { useReportSales } from "../use-report-sales";
import { setPosTimeZone } from "../time-zone";
const sale = {
  id: "sale-1",
  storeId: "branch-a",
  createdAt: "2026-10-12T12:00:00",
  total: 71,
} as Sale;
const page: { rows: Sale[]; hasMore: boolean; cursor: { ts: string; id: string } | null } = { rows: [sale], hasMore: false, cursor: null };
function render(branch: string | string[] = "branch-a", from = "2026-10-12", to = from, source: "auto" | "cloud" = "auto", seed: Sale[] = []) {
  harness.cursor = 0;
  harness.effectCursor = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Deterministic hook dispatcher for refresh regression tests.
  const result = useReportSales(seed, Array.isArray(branch) ? branch : [branch], from, to, true, source);
  const effects = harness.pending.splice(0);
  effects.forEach((fn) => fn());
  return result;
}
beforeEach(() => {
  cache.client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  harness.auth = { ready: true, user: { staffId: "operator" } };
  harness.management = false; harness.mode = "online";
  managementRead.mockReset();
  multi.mockReset();
  harness.values = [];
  harness.effects = [];
  harness.pending = [];
  harness.focus = null; harness.salesChange = null;
  load.mockReset();
  vi.stubGlobal("window", {
    addEventListener: (name: string, fn: () => void) => {
      if (name === "focus") harness.focus = fn;
    },
    removeEventListener: () => {},
  });
});
afterEach(() => {
  setPosTimeZone("");
  onlineManager.setOnline(true);
  cache.client.clear();
  harness.effects.forEach((effect) => effect.cleanup?.());
  vi.unstubAllGlobals(); vi.useRealTimers();
});
async function loaded() {
  load.mockResolvedValueOnce(page);
  render();
  await vi.waitFor(() => expect(render().sales).toHaveLength(1));
  expect(render().sales).toHaveLength(1);
}
describe("report refresh stability", () => {
  it("uses the same scoped reader for manual Home refresh and preserves confirmed rows", async () => {
    await loaded();
    const refresh = render().refresh;
    expect(render().refresh).toBe(refresh);
    load.mockResolvedValueOnce({ ...page, rows: [{ ...sale, total: 82 }] });
    refresh();
    expect(render().sales[0].total).toBe(71);
    await vi.waitFor(() => expect(render().sales[0].total).toBe(82));
    expect(load).toHaveBeenCalledTimes(2);
  });
  it.each(["online", "local"] as const)("limits %s sales reads to the Brunei day while retaining refunded bills", async mode => {
    harness.mode = mode;
    setPosTimeZone("Asia/Brunei");
    const refund = { ...sale, refunded: true, createdAt: "2026-10-12T15:59:59.999999Z" };
    load.mockResolvedValue({ ...page, rows: [
      refund,
      { ...sale, id: "midnight", createdAt: "2026-10-12T16:00:00Z" },
      { ...refund, id: "other", storeId: "branch-b" },
    ] });
    render();
    await vi.waitFor(() => expect(render().sales).toEqual([refund]));
    expect(load).toHaveBeenCalledWith("branch-a", null, 500, {
      from: "2026-10-11T16:00:00.000Z", to: "2026-10-12T16:00:00.000Z", source: "auto",
    });
  });
  it("reads a complete management replica while disconnected without cloud or branch-cache substitution", async () => {
    harness.management = true;
    onlineManager.setOnline(false);
    managementRead.mockResolvedValue({ ok: true, complete: true, rows: [sale], hasMore: false });
    render();
    await vi.waitFor(() => expect(render().sales).toEqual([sale]));
    expect(load).not.toHaveBeenCalled();
    expect(managementRead).toHaveBeenCalledWith(expect.objectContaining({ kind: "sales", storeIds: ["branch-a"] }));
  });
  it("does not pause branch-local reports merely because the network is disconnected", async () => {
    harness.mode = "local";
    onlineManager.setOnline(false);
    load.mockResolvedValue(page);
    render();
    await vi.waitFor(() => expect(render().sales).toEqual([sale]));
    expect(load).toHaveBeenCalledOnce();
  });
  it("separates cloud report cache from local rows and ignores stale local seeds", async () => {
    await loaded();
    const central = { ...sale, total: 90 };
    load.mockResolvedValueOnce({ ...page, rows: [central] });
    const cloud = () => render("branch-a", "2026-10-12", "2026-10-12", "cloud", [{ ...sale, total: 999 }]);
    expect(cloud().sales).toEqual([]);
    await vi.waitFor(() => expect(cloud().sales).toEqual([central]));
    expect(load).toHaveBeenLastCalledWith("branch-a", null, 500, expect.objectContaining({ source: "cloud" }));
    expect(cache.client.getQueryCache().findAll({ queryKey: ["report-sales"] })).toHaveLength(2);
  });
  it("continues keyset paging beyond thousands of bills", async () => {
    const all = Array.from({ length: 2501 }, (_, index) => ({ ...sale, id: `sale-${index}`, total: 1 }));
    let offset = 0;
    load.mockImplementation(async () => {
      const rows = all.slice(offset, offset + 500); offset += rows.length;
      return { rows, hasMore: offset < all.length, cursor: offset < all.length ? { ts: sale.createdAt, id: rows.at(-1)!.id } : null };
    });
    render();
    await vi.waitFor(() => expect(render().sales).toHaveLength(2501));
    expect(load).toHaveBeenCalledTimes(6);
    expect(render().sales.reduce((sum, row) => sum + row.total, 0)).toBe(2501);
  });
  it("reuses a fresh range after a completed refresh and a range switch in the same mounted page", async () => {
    await loaded();
    load.mockResolvedValue(page);
    harness.focus?.();
    render();
    await vi.waitFor(() => {
      expect(render().refreshing).toBe(false);
      expect(load).toHaveBeenCalledTimes(2);
    });
    const other = { ...sale, id: "sale-b", storeId: "branch-b" };
    load.mockResolvedValue({ ...page, rows: [other] });
    render("branch-b");
    await vi.waitFor(() => expect(render("branch-b").sales).toEqual([other]));
    expect(load).toHaveBeenCalledTimes(3);
    load.mockResolvedValue(page);
    render();
    await vi.waitFor(() => expect(render().sales).toEqual([sale]));
    expect(load).toHaveBeenCalledTimes(3);
    // A later reconciliation must still force a read of the active range.
    harness.focus?.(); render();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(4));
  });

  it("shares a pending read and lets the remaining page finish after one reader leaves", async () => {
    let finish!: (value: typeof page) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render();
    const firstEffects = harness.effects;
    harness.values = []; harness.effects = []; harness.pending = [];
    render();
    expect(load).toHaveBeenCalledTimes(1);
    firstEffects.forEach(effect => effect.cleanup?.());
    finish(page);
    await vi.waitFor(() => expect(render().sales).toEqual([sale]));
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("stops walking historical pages when the last reader leaves", async () => {
    let finish!: (value: typeof page) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render();
    harness.effects.forEach(effect => effect.cleanup?.());
    finish({ rows: [sale], hasMore: true, cursor: { ts: sale.createdAt, id: sale.id } });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    harness.effects = [];
  });
  it("shows new totals for the selected shop after a sale signal without a manual refresh", async () => {
    vi.useFakeTimers();
    await loaded();
    load.mockResolvedValueOnce({ ...page, rows: [{ ...sale, total: 88 }] });
    harness.salesChange?.({ storeId: "branch-b" });
    await vi.advanceTimersByTimeAsync(150);
    expect(render().sales[0].total).toBe(71);
    expect(load).toHaveBeenCalledTimes(1);
    harness.salesChange?.({ storeId: "branch-a" });
    harness.salesChange?.({ storeId: "branch-a" });
    await vi.advanceTimersByTimeAsync(150);
    expect(render().sales[0].total).toBe(71);
    await vi.waitFor(() => expect(render().sales[0].total).toBe(88));
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("refreshes again for later live changes after the first batch", async () => {
    vi.useFakeTimers();
    await loaded();
    load.mockResolvedValue(page);
    harness.salesChange?.();
    harness.salesChange?.();
    await vi.advanceTimersByTimeAsync(100);
    render();
    await Promise.resolve();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(2);
    harness.salesChange?.();
    await vi.advanceTimersByTimeAsync(100);
    render();
    await Promise.resolve();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(3);
  });
  it("ignores sales hints from another branch but refreshes its own branch", async () => {
    vi.useFakeTimers();
    await loaded();
    load.mockResolvedValue(page);
    harness.salesChange?.({ storeId: "branch-b" });
    await vi.advanceTimersByTimeAsync(100);
    render();
    expect(load).toHaveBeenCalledTimes(1);
    harness.salesChange?.({ storeId: "branch-a" });
    await vi.advanceTimersByTimeAsync(100);
    render();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("waits for sign-in readiness before loading reports", async () => {
    harness.auth.ready = false;
    render();
    expect(load).not.toHaveBeenCalled();
    harness.auth.ready = true;
    harness.auth.user = null;
    render();
    expect(load).not.toHaveBeenCalled();
    harness.auth.user = { staffId: "operator" };
    load.mockResolvedValue(page);
    render();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("does not expose the previous operator's loaded report after switching users", async () => {
    await loaded();
    harness.auth.user = { staffId: "different-operator" };
    load.mockImplementation(() => new Promise(() => {}));
    expect(render().sales).toEqual([]);
  });
  it("retains existing rows during a same-range refresh", async () => {
    await loaded();
    load.mockImplementationOnce(() => new Promise(() => {}));
    harness.focus?.();
    render();
    const refreshing = render();
    expect(refreshing.loading).toBe(false);
    expect(refreshing.refreshing).toBe(true);
    expect(refreshing.sales).toEqual([sale]);
  });
  it("does not show a previous branch or date range while a new query loads", async () => {
    await loaded();
    load.mockImplementation(() => new Promise(() => {}));
    expect(render("branch-b").sales).toEqual([]);
    expect(render("branch-a", "2026-10-11").sales).toEqual([]);
  });
  it("finishes a slow read before applying one queued live refresh", async () => {
    let finish!: (value: typeof page) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render();
    harness.focus?.(); harness.focus?.();
    render();
    expect(load).toHaveBeenCalledTimes(1);
    load.mockResolvedValue(page);
    finish(page);
    await vi.waitFor(() => { render(); expect(load).toHaveBeenCalledTimes(2); });
    await vi.waitFor(() => expect(render().sales).toEqual([sale]));
  });
  it("keeps store IDs intact, completes grouped pages and retains equal-time order", async () => {
    const shops = ["branch-a", "branch-b", "branch|c"];
    const other = { ...sale, id: "b", storeId: shops[1] };
    const legacy = { ...sale, id: "c", storeId: shops[2] };
    const cursor = {ts:other.createdAt,id:"b"};
    multi.mockResolvedValueOnce({rows:[other],hasMore:true,cursor}).mockResolvedValueOnce(page);
    load.mockResolvedValueOnce({...page,rows:[legacy]});
    render(shops);
    await vi.waitFor(() => expect(render(shops).sales).toEqual([sale,other,legacy]));
    expect(multi.mock.calls.map(args => args.slice(0,2))).toEqual([[shops.slice(0,2),null],[shops.slice(0,2),cursor]]);
    expect(load.mock.calls.map(args => args[0])).toEqual(["branch|c"]);
  });
  it("ignores an old branch response that arrives after switching branches", async () => {
    let finish!: (value: typeof page) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render();
    const other = { ...sale, id: "sale-b", storeId: "branch-b" };
    load.mockResolvedValueOnce({ ...page, rows: [other] });
    expect(render("branch-b").sales).toEqual([]);
    await vi.waitFor(() => expect(render("branch-b").sales).toEqual([other]));
    finish(page);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(render("branch-b").sales).toEqual([other]);
  });
  it("keeps the last valid rows and reports an unsuccessful refresh", async () => {
    await loaded();
    load.mockRejectedValueOnce(new Error("Connection interrupted"));
    harness.focus?.();
    render();
    await vi.waitFor(() => expect(render().error).toBe("Connection interrupted"));
    const result = render();
    expect(result.sales).toEqual([sale]);
    expect(result.error).toBe("Connection interrupted");
    expect(result.loading).toBe(false);
  });
  it("reuses a fresh range after leaving and returning, but rereads an invalidated range", async () => {
    await loaded();
    const remount = () => {
      harness.effects.forEach(effect => effect.cleanup?.());
      harness.values = []; harness.effects = []; harness.pending = [];
      render();
    };
    remount();
    await vi.waitFor(() => expect(render().sales).toEqual([sale]));
    expect(load).toHaveBeenCalledTimes(1);
    await cache.client.invalidateQueries({ queryKey: ["report-sales"], refetchType: "none" });
    load.mockResolvedValue(page);
    remount();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });
});
