import { createElement as h, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Sale } from "@/core/types/pos-types";
import type { DrawerEvent } from "@/lib/drawer-events";

const fixture = vi.hoisted(() => ({ local: false, inventoryOnly: false, branch: "A", terminal: null as string | null, assigned: null as string | null,
  switchStores: true, cost: true, management: false, loading: false, error: "", inventoryReady: true,
  sales: [] as Sale[], drawer: [] as DrawerEvent[], boardIds: [] as string[], lifetimeIds: [] as string[], salesIds: [] as string[] }));
const stores = [{ id: "A", code: "A", name: "Airport", groupId: "one" },
  { id: "A2", code: "A2", name: "Town", groupId: "one" }, { id: "B", code: "B", name: "Riverside", groupId: "two" }];
vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({ ready: true, isAdmin: !fixture.inventoryOnly,
  user: { staffId: "test", role: fixture.inventoryOnly ? "cashier" : "admin", storeId: fixture.assigned, permissions: {} }, terminalStoreId: fixture.terminal,
  canSwitchStores: fixture.switchStores, can: (flag: string) => fixture.inventoryOnly ? flag === "can_view_inventory" : flag !== "can_view_cost_margin" || fixture.cost }) }));
vi.mock("@/lib/pos-store", () => ({ money: (value: number) => value.toFixed(2), stockAt: () => 0, usePos: () => ({
  ready: fixture.inventoryReady, loadPhase: fixture.inventoryReady ? "ready" : "loading", currentStore: stores.find(store => store.id === fixture.branch), stores, allStores: stores,
  state: { stores, products: [], sales: [], transfers: [], shifts: [], settings: { integrations: {} } },
}) }));
vi.mock("@/lib/use-report-sales", () => ({ useReportSales: (_seed: unknown, ids: string[], _from: string, _to: string, enabled: boolean) => {
  if (enabled) fixture.salesIds = ids;
  return { sales: enabled ? fixture.sales.filter(sale => ids.includes(sale.storeId)) : [], loading: enabled && fixture.loading, error: enabled ? fixture.error : "", refreshing: false };
} }));
vi.mock("@/lib/use-all-shops-lifetime", () => ({ useAllShopsLifetime: (ids: string[]) => {
  fixture.lifetimeIds = ids; return { totals: Object.fromEntries(ids.map(id => [id, { revenue: 0, profit: 0, bills: 0 }])), loading: false, error: "" };
} }));
vi.mock("@/lib/management-device", () => ({ isManagementDevice: () => fixture.management }));
vi.mock("@/core/local-db/local-db", () => ({ localDb: () => null }));
vi.mock("@/core/local-db/db-mode", () => ({ effectiveDatabaseMode: () => fixture.local ? "local" : "online" }));
vi.mock("@/lib/use-sponsorship-totals", () => ({ useSponsorshipTotals: () => ({ rows: [], loading: false, error: false }) }));
vi.mock("@/lib/drawer-events", () => ({ useDrawerEvents: () => fixture.drawer }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({ visible: () => true }) }));
vi.mock("@/lib/page-data-cache", () => ({ PAGE_DATA_CACHE: {}, pageDataScope: () => ["scope"] }));
vi.mock("@/core/activation/terminal-platform", () => ({ terminalRuntimePlatform: () => "web" }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => ({ options }) }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: { queryKey: unknown[]; enabled: boolean; networkMode: string; meta: { liveRefresh?: unknown } }) => {
  const history = options.queryKey[0] === "home-monthly-graph";
  const ids = String(options.queryKey[history ? 2 : 3]).split("|").filter(Boolean);
  expect(options.networkMode).toBe(fixture.local ? "always" : "online");
  expect(options.meta.liveRefresh).toEqual({ salesHints: true, storeIds: expect.arrayContaining(ids), ...(fixture.local && { allowOffline: true }) });
  expect((options.meta.liveRefresh as { storeIds: string[] }).storeIds).toHaveLength(ids.length);
  if (history) {
    // All these page cases start with Daily. The scope metadata still matches,
    // but its additional monthly observer must not read or replace the board.
    expect(options.enabled).toBe(false);
    return { isLoading: false, isFetching: false, isError: false, data: undefined, refetch: vi.fn() };
  }
  fixture.boardIds = ids;
  return { isLoading: fixture.loading, isFetching: false, isError: !!fixture.error, error: new Error(fixture.error), refetch: vi.fn(),
    data: fixture.loading || fixture.error ? undefined : { storeDays: [], itemDays: [], bills: [], storeNames: {}, liveStoreIds: fixture.boardIds } };
} }));
vi.mock("@/platforms/web/components/pos/AppShell", () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/platforms/web/components/pos/HomeShortcuts", () => ({ HomeShortcuts: () => null }));
vi.mock("@/platforms/web/components/pos/CashierBillList", () => ({ CashierBillList: () => null }));
vi.mock("@/platforms/web/components/pos/InventorySummaryCards", () => ({ InventorySummaryCards: () => null }));
vi.mock("@/platforms/web/components/pos/ReportReceiptLink", () => ({ ReportReceiptLink: () => null }));
vi.mock("@/platforms/web/components/pos/ShopComparisonCharts", () => ({ TradingGraphControls:()=>null, ShopComparisonCharts: ({ selectedIds }: { selectedIds: string[] }) => h("div", { "data-comparison-shops": selectedIds.join("|") }) }));
vi.mock("@/components/ui/table", () => {
  const Part = ({ children }: { children?: ReactNode }) => h("div", null, children);
  return { Table: Part, TableHeader: Part, TableBody: Part, TableRow: Part, TableHead: Part, TableCell: Part };
});
vi.mock("recharts", () => {
  const Chart = ({ children }: { children?: ReactNode }) => h("div", null, children);
  return Object.fromEntries(["Bar", "BarChart", "CartesianGrid", "Cell", "ComposedChart", "Legend", "Line", "LineChart", "Pie", "PieChart", "ResponsiveContainer", "Tooltip", "XAxis", "YAxis"].map(name => [name, Chart]));
});
import { Route as Dashboard } from "@/routes/dashboard";
import { Route as Board } from "@/routes/analytics";
import { Route as AllShops } from "@/routes/all-shops";
const render = (route: { options: { component?: unknown } }) => renderToStaticMarkup(h(route.options.component as ComponentType));
beforeEach(() => { fixture.local = false; fixture.inventoryOnly = false; fixture.branch = "A"; fixture.terminal = null; fixture.assigned = null; fixture.switchStores = true;
  fixture.cost = true; fixture.management = false; fixture.loading = false; fixture.error = "";
  fixture.inventoryReady = true; fixture.sales = []; fixture.drawer = []; });

describe("dashboard page adapter scope and zero cards", () => {
  it("can read the local Business Board while offline without widening a registered till's scope", () => {
    fixture.local = true;
    fixture.terminal = "A";
    fixture.switchStores = false;
    render(Board);
    expect(fixture.boardIds).toEqual(["A"]);
  });
  it("requests only the selected branch on Dashboard and keeps its graphs in place", () => {
    const html = render(Dashboard);
    expect(fixture.salesIds).toEqual(["A"]);
    expect(html).toContain("Live dashboard · Airport");
    expect(html).not.toContain("All authorized shops");
    expect(html).not.toContain("carousel");
  });
  it("requests all authorized clusters on Business Board with explicit scope text", () => {
    const html = render(Board);
    expect(fixture.boardIds).toEqual(["A", "A2", "B"]);
    expect(html).toContain("All authorized company shops across clusters");
    expect(html).toContain('data-comparison-shops="A|A2|B"');
  });
  it("keeps administrator-on-normal-terminal reads on its registered branch on both pages", () => {
    fixture.terminal = "A2"; fixture.branch = "B";
    render(Dashboard); expect(fixture.salesIds).toEqual(["A2"]);
    render(Board); expect(fixture.boardIds).toEqual(["A2"]);
  });
  it("renders stock but no shift, sales, charts or export for inventory-only staff", () => {
    const admin = render(AllShops);
    expect(admin).toContain("Current shift closed");
    expect(admin).not.toContain("Export Excel");
    expect(render(Board)).not.toMatch(/Export Excel|> Refresh</);
    fixture.inventoryOnly = true;
    const html = render(AllShops);
    expect(html).toContain("Stock quantities only");
    expect(html).toContain("Airport");
    expect(html).not.toMatch(/Current shift (open|closed)|Export Excel|Sales collected|Gross profit|bills to date|Sales performance|data-comparison-shops/);
  });
  it("defaults to all authorized clusters with zero-sales shops and respects a fixed branch", () => {
    const html = render(AllShops);
    expect(fixture.lifetimeIds).toEqual(["A", "A2", "B"]);
    expect(fixture.salesIds).toEqual(["A", "A2", "B"]);
    for(const shop of ["Airport","Town","Riverside"])expect(html).toContain(shop);
    expect(html).toContain("All locations");
    expect(html).toContain("All authorized clusters");
    fixture.branch = "B";
    fixture.assigned = "B";
    const other = render(AllShops);
    expect(fixture.lifetimeIds).toEqual(["B"]);
    expect(fixture.salesIds).toEqual(["B"]);
    expect(other).toContain("Riverside"); expect(other).not.toContain("Airport");
  });
  it("keeps period totals hidden on initial loading or failure rather than showing temporary zero KPIs", () => {
    fixture.loading = true;
    expect(render(AllShops)).not.toContain('aria-label="Selected-period shop totals"');
    expect(render(Board)).not.toContain('aria-label="Business totals"');
    fixture.loading = false; fixture.error = "Unavailable";
    expect(render(AllShops)).toContain("Could not refresh trading data");
    expect(render(AllShops)).not.toContain('aria-label="Selected-period shop totals"');
  });
  it("does not render confirmed-empty Dashboard activity or Board category frames", () => {
    const dashboard = render(Dashboard), board = render(Board);
    for (const title of ["Cashier review · today", "Cash drawer opens without a sale", "Split payments today"])
      expect(dashboard).not.toContain(title);
    expect(board).not.toContain("Top categories — all shops combined");
    expect(board).not.toContain("Top categories per shop");
  });
  it("waits for real current-scope reads, then preserves free/refunded bills and actual drawer events", () => {
    const at = new Date().toISOString();
    fixture.sales = [{ id: "bill", receiptNo: "TEST", shiftId: "shift", storeId: "A", createdAt: at, cashier: "Fixture", subtotal: 0, total: 0, discount: 0, tax: 0,
      paid: 2, change: 2, method: "split", memberId: null, pointsEarned: 0,
      lines: [], payments: [{ id: "p1", method: "cash", amount: 1 }, { id: "p2", method: "card", amount: 1 }] }];
    fixture.drawer = [{ id: "drawer", at, storeId: "A", terminalId: null, shiftId: null, staffId: "staff", staffName: "Fixture", role: "cashier", reason: "Synthetic count", note: "", approvedBy: null }];
    fixture.inventoryReady = false;
    for (const title of ["Cashier review · today", "Cash drawer opens without a sale", "Split payments today"])
      expect(render(Dashboard)).not.toContain(title);
    fixture.inventoryReady = true; fixture.loading = true;
    const pending = render(Dashboard);
    expect(pending).not.toContain("Cashier review · today"); expect(pending).not.toContain("Split payments today");
    expect(pending).toContain("Cash drawer opens without a sale");
    fixture.loading = false;
    const ready = render(Dashboard);
    for (const title of ["Cashier review · today", "Cash drawer opens without a sale", "Split payments today"]) expect(ready).toContain(title);
    fixture.sales[0] = { ...fixture.sales[0]!, refunded: true, total: -10 };
    expect(render(Dashboard)).toContain("Cashier review · today"); expect(render(Dashboard)).not.toContain("Split payments today");
    fixture.branch = "B"; expect(render(Dashboard)).not.toContain("Synthetic count");
  });
  it("keeps a sales-read error truthful without suppressing independently saved drawer events", () => {
    fixture.error = "Scoped read denied";
    fixture.drawer = [{ id: "drawer", at: new Date().toISOString(), storeId: "A", staffName: "Fixture", role: "cashier", reason: "Synthetic count" } as DrawerEvent];
    const html = render(Dashboard);
    expect(html).toContain("Report incomplete: Scoped read denied");
    expect(html).toContain("Cash drawer opens without a sale");
    expect(html).not.toContain("Cashier review · today");
    expect(html).not.toContain("No trading recorded today");
  });
});
