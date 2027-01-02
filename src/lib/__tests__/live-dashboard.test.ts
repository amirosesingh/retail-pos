import { createElement, type ComponentType, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { setPosTimeZone } from "../time-zone";
import { Route } from "@/routes/dashboard";

const fixture = vi.hoisted(() => ({
  shop: { id: "shop", name: "Test shop" },
  costAccess: true,
  report: vi.fn(),
}));
vi.mock("@/lib/pos-store", () => ({
  money: String,
  usePos: () => ({ ready: true, currentStore: fixture.shop, state: {
    stores: [fixture.shop], products: [], sales: [], settings: { integrations: {} },
  } }),
}));
vi.mock("@/lib/pos-auth", () => ({
  useAuth: () => ({ ready: true, user: { staffId: "tester" }, can: () => fixture.costAccess }),
}));
vi.mock("@/lib/use-report-sales", () => ({ useReportSales: fixture.report }));
vi.mock("@/lib/use-sponsorship-totals", () => ({ useSponsorshipTotals: () => ({ rows: [] }) }));
vi.mock("@/platforms/web/components/pos/ReportReceiptLink", () => ({ ReportReceiptLink: () => null }));
vi.mock("@/lib/drawer-events", () => ({ useDrawerEvents: () => [] }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({ visible: () => true }) }));
vi.mock("@/platforms/web/components/pos/use-home-filters", () => ({
  useHomeFilters: () => ({
    selectedPeriod: { from: "2026-11-01", to: "2026-11-30", start: "00:00", end: "23:59" },
    controls: { grouping: "daily", kind: "bar" }, pricing: { basis: "purchase" },
  }),
}));
vi.mock("@/platforms/web/components/pos/AppShell", () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/platforms/web/components/pos/HomeShortcuts", () => ({ HomeShortcuts: () => null }));
vi.mock("@/platforms/web/components/pos/InventorySummaryCards", () => ({ InventorySummaryCards: () => "Stock summary" }));
vi.mock("@/platforms/web/components/pos/HomeCards", () => ({ HomeCards: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/platforms/web/components/pos/ShopComparisonCharts", () => ({
  ShopComparisonCharts: ({ showProfit, collections, billAction }: {
    showProfit: boolean; collections: unknown[]; billAction: ReactElement<{ sales: unknown[] }>;
  }) => {
    expect(billAction.props.sales).toEqual(collections);
    return `Chart bills ${collections.length}, profit ${showProfit}`;
  },
}));

afterEach(() => {
  vi.useRealTimers();
  setPosTimeZone(undefined);
  fixture.report.mockReset();
  fixture.costAccess = true;
});

it("keeps month-to-date graphs without a period card or an inherited hidden date filter", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T04:00:00Z"));
  setPosTimeZone("Asia/Brunei");
  const sale = {
    id: "first", storeId: "shop", createdAt: "2026-12-01T04:00:00Z", cashier: "Tester",
    subtotal: 10, tax: 0, total: 10, discount: 0, payments: [{ method: "cash", amount: 10 }],
    lines: [{ productId: "item", price: 10, discount: 0, cost: 3, qty: 1, taxRate: 0 }],
  };
  const client = new QueryClient({defaultOptions:{queries:{gcTime:0,retry:false}}});
  const render = () => renderToStaticMarkup(createElement(QueryClientProvider,{client,children:createElement(Route.options.component as ComponentType)}));
  fixture.report.mockReturnValue({ sales: [sale] });
  const quiet = render();
  expect(fixture.report.mock.calls[0].slice(1, 4)).toEqual([["shop"], "2026-12-01", "2026-12-22"]);
  expect(fixture.report.mock.calls[1][4]).toBe(false);
  expect(client.getQueryCache().find({queryKey:["home-monthly-graph"],exact:false})?.state.fetchStatus).toBe("idle");
  expect(quiet).toContain("Stock summary");
  expect(quiet).toContain("Chart bills 1, profit true");
  expect(quiet).not.toMatch(/Gross profit for period|Gross profit today|Trading period|This month/);

  fixture.report.mockReturnValue({ sales: [sale, { ...sale, id: "today", createdAt: "2026-12-22T02:00:00Z" }] });
  const trading = render();
  expect(trading).toContain("Gross profit today");
  expect(trading).toContain("Sales collected today");
  expect(trading).toContain("Chart bills 2, profit true");
  fixture.costAccess = false;
  const restricted = render();
  expect(restricted).not.toContain("Gross profit today");
  expect(restricted).toContain("Chart bills 2, profit false");
});
