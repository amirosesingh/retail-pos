import { createElement as h, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Sale, Store } from "@/core/types/pos-types";
import { beforeEach, expect, it, vi } from "vitest";
import { type TradingWindow, fullDays } from "../home-trading";
import type { MonthlyChartHistory } from "../use-home-monthly-graph";
import type { StoreDayRow } from "../analytics-board";

const fixture = vi.hoisted(() => ({
  today: "2027-01-01",
  period: null as TradingWindow | null,
  allowed: true,
  grouping: "monthly",
  history: [] as Array<{ from: string; to: string; enabled: boolean; ids: string[] }>,
  graphs: [] as Array<{ monthlyHistory: MonthlyChartHistory; rows: StoreDayRow[] }>,
  queries: [] as Array<{ queryKey: unknown[]; enabled: boolean }>,
}));
const shop = { id: "a", code: "A", name: "Shop A", groupId: "g" } as Store;
const sale = (id: string, createdAt: string, total: number, patch: Partial<Sale> = {}): Sale => ({
  id, receiptNo: id, storeId: "a", shiftId: "shift", createdAt, cashier: "Test",
  subtotal: total, tax: 0, total, discount: 0, paid: total, change: 0, method: "cash",
  memberId: null, pointsEarned: 0,
  lines: [{ productId: "item", name: "Item", price: total, cost: total / 2, qty: 1, discount: 0, taxRate: 0 }],
  ...patch,
});
const records = [
  sale("past", "2026-12-10T01:00:00Z", 40),
  sale("today", "2027-01-01T01:00:00Z", 10),
  sale("tomorrow", "2027-01-02T01:00:00Z", 20),
  sale("refund", "2027-01-01T01:00:01Z", 999, { refunded: true }),
  sale("denied", "2027-01-01T01:00:02Z", 999, { storeId: "elsewhere" }),
];
vi.mock("@/lib/pos-auth", () => ({ useAuthOptional: () => null, useAuth: () => ({
  ready: true, isAdmin: fixture.allowed, user: { staffId: "synthetic", role: "admin" },
  terminalStoreId: null, canSwitchStores: true, can: () => fixture.allowed,
}) }));
vi.mock("@/lib/pos-store", () => ({
  money: String,
  stockAt: () => 0,
  usePosOptional: () => null,
  usePos: () => ({
    stores: [shop], allStores: [shop], currentStore: shop, ready: true, loadPhase: "ready",
    state: { stores: [shop], products: [], sales: [], shifts: [], transfers: [], settings: { integrations: {} } },
  }),
}));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({ visibleRoute: () => true, visible: () => true }) }));
vi.mock("@/lib/use-report-sales", () => ({
  useReportSales: (_seed: unknown, ids: string[], from: string, to: string, enabled: boolean) => {
    fixture.history.push({ from, to, enabled, ids });
    return { sales: enabled ? records.filter(s => ids.includes(s.storeId) &&
      s.createdAt.slice(0,10) >= from && s.createdAt.slice(0,10) <= to) : [], loading: false, error: "" };
  },
}));
vi.mock("@/lib/use-all-shops-lifetime", () => ({
  useAllShopsLifetime: () => ({ totals: {}, loading: false, error: "" }),
}));
vi.mock("@/lib/page-data-cache", () => ({ PAGE_DATA_CACHE: {}, pageDataScope: () => ["test"] }));
vi.mock("@/lib/time-zone", async (actual) => ({
  ...await actual<typeof import("@/lib/time-zone")>(),
  effectiveTimeZone: () => "UTC",
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: { queryKey: unknown[]; enabled: boolean }) => {
  fixture.queries.push(options);
  return { data: undefined, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() };
} }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => ({ options }) }));
vi.mock("@/platforms/web/components/pos/use-home-filters", () => ({ useHomeFilters: () => ({
  selectedPeriod: fixture.period, picked: [], setPicked: vi.fn(), setPeriod: vi.fn(), switchTab: vi.fn(),
  pricing: { basis: "purchase", setBasis: vi.fn() },
  controls: { grouping: fixture.grouping, kind: "bar", onGroupingChange: vi.fn(), onKindChange: vi.fn() },
}) }));
vi.mock("@/platforms/web/components/pos/use-report-download", () => ({ useReportDownload: () => vi.fn() }));
vi.mock("@/platforms/web/components/pos/use-sales-view", () => ({ useSalesView: () => ({ mode: "all" }) }));
vi.mock("@/lib/report-date-range", () => ({
  isoDay: () => fixture.today,
  inRange: (date: string, from: string, to: string) => date.slice(0,10) >= from && date.slice(0,10) <= to,
}));
vi.mock("@/platforms/web/components/pos/report-kit", () => ({
  StatCard: () => null, ReportFilters: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/platforms/web/components/pos/AppShell", () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/platforms/web/components/pos/HomeShortcuts", () => ({ HomeShortcuts: () => null }));
vi.mock("@/platforms/web/components/pos/HomePeriod", () => ({ HomePeriod: () => null }));
vi.mock("@/platforms/web/components/pos/HomeCards", () => ({ HomeCards: () => null, HomeLocations: () => null }));
vi.mock("@/platforms/web/components/pos/HomeStockByShop", () => ({ HomeStockByShop: () => null }));
vi.mock("@/platforms/web/components/pos/HomeSalesView", () => ({ HomeSalesView: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/platforms/web/components/pos/HomeBills", () => ({ HomeBills: () => null }));
vi.mock("@/platforms/web/components/pos/HomeCardBreakdown", () => ({ HomeCardBreakdown: () => null }));
vi.mock("@/platforms/web/components/pos/ReportReceiptLink", () => ({ ReportReceiptLink: () => null }));
vi.mock("@/platforms/web/components/pos/ShopComparisonCharts", () => ({
  ShopComparisonCharts: (props: { monthlyHistory: MonthlyChartHistory; rows: StoreDayRow[] }) => {
    fixture.graphs.push(props); return h("div", null, "Chart");
  },
}));
vi.mock("@/platforms/web/components/pos/AnalyticsErrorPanel", () => ({ AnalyticsErrorPanel: () => null }));
import { Route as ShopRoute } from "@/routes/all-shops";
import { Route as BoardRoute } from "@/routes/analytics";
import { comparisonPoints, comparisonShopSeries } from "../shop-comparison";

beforeEach(() => {
  fixture.today = "2027-01-01"; fixture.period = null; fixture.grouping = "monthly";
  fixture.allowed = true; fixture.history = []; fixture.graphs = []; fixture.queries = [];
});
const render = (route: typeof ShopRoute | typeof BoardRoute) =>
  renderToStaticMarkup(h(route.options.component as ComponentType));
const monthSums = (rows: StoreDayRow[], metric: "revenue" | "profit") => {
  const series = comparisonShopSeries([shop]);
  return comparisonPoints(rows, series, [shop.id], metric, "monthly").map(row => [row.label, row[series[0]!.key]]);
};
for (const [name, route] of [["All Shops", ShopRoute], ["Business Board", BoardRoute]] as const) {
  it(name + " does not widen explicit Today on day one", () => {
    fixture.period = fullDays(fixture.today, fixture.today);
    expect(render(route)).toContain("Chart");
    expect(fixture.graphs[0]!.monthlyHistory.requested).toBe(false);
    expect(fixture.history.filter(read => read.enabled).every(read => read.from === fixture.today && read.to === fixture.today)).toBe(true);
    expect(monthSums(fixture.graphs[0]!.rows, "revenue")).toEqual([["2027-01", 10]]);
  });
  it(name + " does not widen explicit custom month-to-date", () => {
    fixture.today = "2027-01-02";
    fixture.period = fullDays("2027-01-01", fixture.today);
    expect(render(route)).toContain("Chart");
    expect(fixture.graphs[0]!.monthlyHistory.requested).toBe(false);
    expect(monthSums(fixture.graphs[0]!.rows, "revenue")).toEqual([["2027-01", 30]]);
  });
  it(name + " widens only dynamic default history with complete totals", () => {
    expect(render(route)).toContain("Chart");
    const graph = fixture.graphs[0]!.monthlyHistory;
    expect(graph.requested).toBe(true);
    expect(graph.data?.period.from).toBe("2026-12-01");
    expect(monthSums(graph.data!.rows, "revenue")).toEqual([["2026-12", 40], ["2027-01", 10]]);
    expect(monthSums(graph.data!.rows, "profit")).toEqual([["2026-12", 20], ["2027-01", 5]]);
    expect(monthSums(fixture.graphs[0]!.rows, "revenue")).toEqual([["2027-01",10]]);
    expect(fixture.history.map(read => read.ids)).toEqual([["a"], ["a"]]);
  });
  it(name + " avoids extended history reads on daily grouping", () => {
    fixture.grouping = "daily";
    render(route);
    expect(fixture.graphs[0]!.monthlyHistory.requested).toBe(false);
    expect(fixture.history.filter(read => read.enabled).map(read => read.from)).toEqual(["2027-01-01"]);
  });
  it(name + " denied reporting cannot request the extended read", () => {
    fixture.allowed = false;
    render(route);
    expect(fixture.history.some(read => read.enabled)).toBe(false);
    expect(fixture.queries.some(query => query.enabled)).toBe(false);
    expect(fixture.graphs).toHaveLength(0);
  });
}