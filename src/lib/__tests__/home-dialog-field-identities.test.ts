// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HomeLocations } from "@/platforms/web/components/pos/HomeCards";
import { ShopBreakdown } from "@/platforms/web/components/pos/ShopBreakdown";
import { ShopComparisonCharts, TradingGraphControls } from "@/platforms/web/components/pos/ShopComparisonCharts";
import { HomeTradingPanel } from "@/platforms/web/components/pos/HomeTradingPanel";
import { homeReadings } from "../home-explorer";
import { fullDays } from "../home-trading";
import { comparisonShopSeries } from "../shop-comparison";
import type { Store } from "@/core/types/pos-types";

vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({ ready: true, user: { staffId: "fixture" }, can: () => false, isAdmin: false }) }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({ visibleRoute: () => false }) }));
vi.mock("@/lib/currency", () => ({ posCurrency: () => "BND" }));
vi.mock("@/platforms/web/components/pos/HomePlot", () => ({ HomePlot: () => null }));
vi.mock("@/platforms/web/components/pos/HomeBills", () => ({ HomeBills: () => null }));
// Happy DOM has no chart dimensions; preserve actual selector/control logic.
vi.mock("recharts", async (actual) => ({ ...await actual<typeof import("recharts")>(), ResponsiveContainer: () => null }));
vi.mock("@/lib/page-data-cache", () => ({ pageDataScope: () => ["fixture"] }));
vi.mock("@/lib/pos-store", () => ({ money: (amount: number) => amount.toFixed(2) }));

const shops = [
  { id: "a", name: "North", groupId: "one" },
  { id: "b", name: "South", groupId: "two" },
] as Store[];
let root: Root;
let element: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
const button = (label: string) => [...document.querySelectorAll("button")].find(node =>
  node.getAttribute("aria-label") === label || node.textContent?.trim() === label);
const press = async (node: HTMLButtonElement | undefined) => {
  expect(node).toBeDefined();
  await act(async () => { node!.click(); });
};

it("preserves the location search's native ID across filtering and selecting an authorized shop", async () => {
  const change = vi.fn();
  const Locations = () => {
    const [picked, setPicked] = useState<string[]>([]);
    return h(HomeLocations, { stores: shops, picked, onChange: ids => { change(ids); setPicked(ids); } });
  };
  act(() => root.render(h(Locations)));
  await press(button("Shops and clusters · All shops"));
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Find shop or cluster"]')!;
  expect(input).not.toBeNull();
  const id = input.id;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "North");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe("North");
  expect(button("North")).toBeDefined();
  expect(button("South")).toBeUndefined();
  await press(button("North"));
  expect(change).toHaveBeenCalledWith(["a"]);
  expect(input.id).toBe(id);
  expect(id).not.toBe("");
});

it("keeps the period selector ID stable while showing the exact selected chart totals", async () => {
  const series = comparisonShopSeries(shops);
  const focus = vi.fn();
  act(() => root.render(h(ShopBreakdown, {
    points: [
      { label: "2027-01", [series[0]!.key]: 5, [series[1]!.key]: 10 },
      { label: "2027-02", [series[0]!.key]: 20, [series[1]!.key]: 30 },
    ],
    shops: series, measure: "Revenue", counts: false, onFocus: focus,
  })));
  await press(button("Revenue by shop"));
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Chart period"]')!;
  expect(select).not.toBeNull();
  const id = select.id;
  expect(document.body.textContent).toContain("Total 50.00");
  await act(async () => {
    select.value = "2027-01";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.body.textContent).toContain("Total 15.00");
  expect(select.id).toBe(id);
  const south = [...document.querySelectorAll("button")].find(node => node.textContent?.includes("South10.00"));
  await press(south);
  expect(focus).toHaveBeenCalledWith("b");
  expect(id).not.toBe("");
});

it("keeps the grouping selector ID while switching Daily/Monthly and chart styles", async () => {
  const seen = vi.fn();
  const Graph = () => {
    const [grouping, setGrouping] = useState<"daily"|"monthly">("daily");
    const [kind, setKind] = useState<"line"|"bar">("bar");
    return h(TradingGraphControls, { grouping, kind,
      onGroupingChange: value => { seen(value); setGrouping(value); },
      onKindChange: setKind,
    });
  };
  act(() => root.render(h(Graph)));
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Shop chart grouping"]')!;
  const id = select.id;
  expect(select.value).toBe("daily");
  await act(async () => {
    select.value = "monthly";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(seen).toHaveBeenCalledWith("monthly");
  expect(select.value).toBe("monthly");
  await press(button("Line chart"));
  expect(button("Line chart")?.getAttribute("aria-pressed")).toBe("true");
  expect(select.id).toBe(id);
  expect(id).not.toBe("");
});

it("keeps the comparison period selector ID while selecting a real daily total", async () => {
  const series = comparisonShopSeries(shops);
  const period = fullDays("2027-01-01", "2027-01-02");
  const report = homeReadings({ shown: series, period, grain: "daily", showProfit: false,
    revenue: [
      { label: "2027-01-01", [series[0]!.key]: 5, [series[1]!.key]: 10 },
      { label: "2027-01-02", [series[0]!.key]: 20, [series[1]!.key]: 30 },
    ], profit: [],
    collections: [
      { storeId: "a", createdAt: "2027-01-01T01:00:00Z", total: 5 },
      { storeId: "b", createdAt: "2027-01-01T01:00:00Z", total: 10 },
      { storeId: "a", createdAt: "2027-01-02T01:00:00Z", total: 20 },
      { storeId: "b", createdAt: "2027-01-02T01:00:00Z", total: 30 },
    ],
  });
  act(() => root.render(h(HomeTradingPanel, {
    report, shops: series, options: { period, stores: shops }, showProfit: false,
    kind: "bar", grain: "daily", toolbar: null,
  })));
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Comparison period"]')!;
  const id = select.id;
  const amounts = () => [...document.querySelectorAll(".hg-table tbody td")].map(td => td.textContent);
  expect(amounts().sort()).toEqual(["25.00", "40.00"]);
  await act(async () => {
    select.value = "0";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(amounts().sort()).toEqual(["10.00", "5.00"]);
  expect(select.id).toBe(id);
  expect(id).not.toBe("");
});

it("keeps the financial measure selector ID and removes disallowed cost options", async () => {
  const directory = [{ id: "a", name: "North" }, { id: "b", name: "South" }];
  const financialRows = [
    { id: "a", name: "North", revenue: 25, cost: 10, profit: 15, marginPct: 60 },
    { id: "b", name: "South", revenue: 40, cost: 20, profit: 20, marginPct: 50 },
  ];
  const props = { rows: [], directory, selectedIds: ["a","b"], scopeLabel: "Selected shops", financialRows };
  act(() => root.render(h(ShopComparisonCharts, { ...props, showProfit: true })));
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Financial chart measure"]')!;
  const id = select.id;
  expect([...select.options].map(option => option.value)).toEqual(["compare", "revenue", "cost", "profit", "marginPct"]);
  await act(async () => {
    select.value = "profit";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(select.value).toBe("profit");
  expect(select.id).toBe(id);
  // The caller is now permitted revenue only. Supply only its authorized DTOs.
  act(() => root.render(h(ShopComparisonCharts, { ...props, showProfit: false,
    financialRows: financialRows.map(row => ({ ...row, cost: 0, profit: 0, marginPct: 0 })),
  })));
  const restricted = document.querySelector<HTMLSelectElement>('select[aria-label="Financial chart measure"]')!;
  expect([...restricted.options].map(option => option.value)).toEqual(["revenue"]);
  expect(restricted.value).toBe("revenue");
  expect(restricted.id).toBe(id);
  expect(id).not.toBe("");
});