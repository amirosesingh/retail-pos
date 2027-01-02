import { createElement as h, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Sale } from "@/core/types/pos-types";

const fixture = vi.hoisted(() => ({ sales: [] as Sale[], loading: false, error: "", ready: true, costs: true, sponsor: 0, sponsorLoading: false, sponsorError: false }));
vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({
  ready: true, user: { staffId: "admin", role: "admin", permissions: {} }, canSwitchStores: true, terminalStoreId: null,
  can: (flag: string) => flag !== "can_view_cost_margin" || fixture.costs,
}) }));
vi.mock("@/lib/pos-store", () => ({
  money: (value: number) => value.toFixed(2),
  usePos: () => ({
    ready: fixture.ready, loadPhase: fixture.ready ? "ready" : "loading", currentStore: { id: "a", name: "Shop A", groupId: "g" },
    state: { sales: fixture.sales, products: [], transfers: [], stores: [{ id: "a", name: "Shop A", groupId: "g" }], settings: { integrations: { includeSponsorshipInDailySales: fixture.sponsor !== 0,
      totalUnitCost: { defaultRule: { percent: 10, amount: 1 }, overrides: {} } } } },
  }),
}));
vi.mock("@/lib/use-report-sales", () => ({ useReportSales: () => ({ sales: fixture.sales, loading: fixture.loading, error: fixture.error }) }));
vi.mock("@/lib/use-sponsorship-totals", () => ({ useSponsorshipTotals: () => ({ total: fixture.sponsor, rows: [{ day: "2026-10-27", value: fixture.sponsor }], loading: fixture.sponsorLoading, error: fixture.sponsorError }) }));
vi.mock("@/lib/drawer-events", () => ({ useDrawerEvents: () => [] }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({ visible: (name: string) => name === "dashboard.revenueSummary" }) }));
vi.mock("@/lib/time-zone", async (importActual) => ({ ...await importActual<typeof import("@/lib/time-zone")>(), effectiveTimeZone: () => "Asia/Brunei", posDayKey: () => "2026-10-27", posHour: () => 12, shiftCalendarDay: () => "2026-10-27", formatTime: () => "12:00" }));
vi.mock("@/core/activation/terminal-platform", () => ({ terminalRuntimePlatform: () => "web" }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => ({ options }) }));
vi.mock("@/platforms/web/components/pos/AppShell", () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/platforms/web/components/pos/HomeShortcuts", () => ({ HomeShortcuts: () => null }));
vi.mock("@/platforms/web/components/pos/CashierBillList", () => ({ CashierBillList: () => null }));
vi.mock("@/platforms/web/components/pos/InventorySummaryCards", () => ({ InventorySummaryCards: () => null }));
vi.mock("@/components/ui/table", () => {
  const Part = ({ children }: { children?: ReactNode }) => h("div", null, children);
  return { Table: Part, TableHeader: Part, TableBody: Part, TableRow: Part, TableHead: Part, TableCell: Part };
});
vi.mock("recharts", () => {
  const Chart = ({ children }: { children?: ReactNode }) => h("div", null, children);
  return Object.fromEntries(["Bar", "BarChart", "CartesianGrid", "Line", "LineChart", "ResponsiveContainer", "Tooltip", "XAxis", "YAxis"].map(name => [name, Chart]));
});

import { Route } from "@/routes/dashboard";
const render = () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  try { return renderToStaticMarkup(h(QueryClientProvider, { client, children: h(Route.options.component as ComponentType) })); }
  finally { client.clear(); }
};
const sale = (patch: Partial<Sale> = {}): Sale => ({
  id: "sale", receiptNo: "R1", storeId: "a", shiftId: "shift", createdAt: "2026-10-27T12:00:00Z", cashier: "C",
  lines: [{ productId: "p", name: "Item", price: 100, cost: 40, qty: 1, discount: 0, taxRate: 0 }],
  subtotal: 100, discount: 10, tax: 9, roundingAdjustment: -0.05, total: 98.95,
  paid: 100, change: 1.05, method: "cash", memberId: null, pointsEarned: 0, ...patch,
});
beforeEach(() => { fixture.sales = []; fixture.loading = false; fixture.error = ""; fixture.ready = true; fixture.costs = true; fixture.sponsor = 0; fixture.sponsorLoading = false; fixture.sponsorError = false; });

describe("live dashboard summary", () => {
  it("does not confirm a partial card array before required sponsorship values resolve", () => {
    fixture.sales = [sale()]; fixture.sponsor = 20; fixture.sponsorLoading = true;
    expect(render()).not.toContain('aria-label="Revenue summary"');
    expect(render()).toContain("Sponsorship values are loading");
    fixture.sponsorLoading = false; fixture.sponsorError = true;
    expect(render()).not.toContain('aria-label="Revenue summary"');
  });
  it("leaves no sales cards or placeholder after confirming zero activity", () => {
    const html = render();
    expect(html).not.toContain("No trading totals");
    expect(html).not.toContain('aria-label="Revenue summary"');
    expect(html).not.toContain('class="summary-card');
    expect(html).not.toContain(">Bills</p>");
  });

  it("reveals changed totals in the same row and keeps Bills aligned with peers", () => {
    fixture.sales = [sale()];
    const html = render();
    expect(html).toContain('aria-label="Revenue summary"');
    expect(html).toContain("Sales collected today");
    expect(html).toContain(">Bills</p>");
    expect(html).not.toContain(">Refunds</p>");
    expect(html).not.toContain("No-sale drawer opens");
    expect(html).toContain("Gross profit today");
    expect(html.match(/class="summary-card/g)).toHaveLength(6);
    expect(html.match(/numeric mt-auto/g)).toHaveLength(6);
  });

  it("reports profit from fully costed bills, retaining all collections and respecting permissions", () => {
    fixture.sales = [sale(), sale({id:"second", receiptNo:"R2", lines:[{...sale().lines[0]!, cost:0}]})];
    const html = render();
    expect(html).toContain("197.90");
    // Final net 89.95 less the recorded 40 plus 10% and a fixed charge of 1.
    expect(html).toContain("44.95");
    expect(html).not.toContain("49.95");
    expect(html).toContain("1 of 2 bills");
    expect(html.match(/data-profit-toggle=/g)).toHaveLength(1);
    expect(html).toContain("Total unit cost (est.). Switch to Purchase cost");
    expect(html).not.toContain('aria-label="Gross profit cost basis"');
    expect(html).not.toContain('aria-label="Details · Gross profit today"');
    fixture.costs = false;
    const denied = render();
    expect(denied).not.toContain("1 of 2 bills");
    expect(denied).not.toContain("Total unit cost");
    expect(denied).not.toContain("data-profit-toggle");
    expect(denied).not.toContain("44.95");
  });

  it("keeps zero-priced bill counts while hiding zero money and cost cards", () => {
    fixture.sales = [sale({ subtotal: 0, discount: 0, tax: 0, roundingAdjustment: 0, total: 0, lines: [] })];
    const html = render();
    expect(html).toContain(">Bills</p>");
    expect(html.match(/class="summary-card/g)).toHaveLength(1);
    expect(html).not.toContain("Sales collected today");
    expect(html).not.toContain("Total COGS");
  });

  it("hides negative monetary cards while retaining the positive bill count", () => {
    fixture.sales = [sale({ subtotal: -10, discount: 0, tax: 0, roundingAdjustment: 0, total: -10, lines: [{ productId: "p", name: "Return", price: 10, cost: 4, qty: -1, discount: 0, taxRate: 0 }] })];
    const html = render();
    expect(html).not.toContain("Sales collected today");
    expect(html).not.toContain("Total COGS");
    expect(html).not.toContain("Gross profit today");
    expect(html).toContain(">Bills</p>");
    expect(html).not.toContain("No trading totals");
  });

  it("hides negative sponsorship cards without converting the sign", () => {
    fixture.sponsor = -20;
    const html = render();
    expect(html).not.toContain("Sales value with sponsorship · not collections");
    expect(html).not.toContain("Sponsorship value included");
    expect(html).not.toContain('aria-label="Revenue summary"');
  });

  it("does not describe loading or failed reports as loaded zero activity", () => {
    fixture.loading = true;
    expect(render()).toContain("Loading the complete sales history");
    expect(render()).not.toContain("No trading totals");
    fixture.loading = false;
    fixture.error = "Connection unavailable";
    expect(render()).toContain("Report incomplete: Connection unavailable");
    expect(render()).not.toContain("No trading totals");
  });

  it("keeps cost visibility unchanged", () => {
    fixture.sales = [sale()];
    fixture.costs = false;
    const html = render();
    expect(html).toContain("Sales collected today");
    expect(html).not.toContain("Total COGS");
    expect(html).not.toContain("Gross margin");
  });
});
