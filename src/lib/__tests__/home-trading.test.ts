// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Sale, type Store } from "@/core/types/pos-types";
import {
  collectionDays,
  homeStores,
  storeGroups,
  fullDays,
  periodOptions,
  monthToDate,
  monthlyGraphWindow,
  monthlyGraphDisplayWindow,
  withinPeriod,
  windowBounds,
} from "../home-trading";
import { timedBoard } from "../home-timed-board";
import { inPosDayRange, setPosTimeZone } from "../time-zone";
import { reportSalesBounds } from "../report-sales-bounds";
import { HomeBills } from "@/platforms/web/components/pos/HomeBills";
import { HomeCards, HomeLocations } from "@/platforms/web/components/pos/HomeCards";

const auth = vi.hoisted(() => ({ allow: true, export: true, save: vi.fn() }));
it("groups collections by local date separately from net revenue", () => {
  const rows = collectionDays([
    bill(1),
    { ...bill(3), refunded: true },
    { store_id: "A", created_at: "2026-12-01T15:59:59Z", total: 5 },
    { store_id: "A", created_at: "2026-12-01T16:00:00Z", total: 6 },
  ]);
  expect(rows.map((r) => [r.sale_day, r.revenue])).toEqual([
    ["2026-12-01", 16],
    ["2026-12-02", 6],
  ]);
});
vi.mock("@/lib/pos-auth", () => ({
  useAuth: () => ({
    user: { staffId: "test" },
    can: (name: string) => (name === "can_export_reports" ? auth.export : auth.allow),
  }),
}));
vi.mock("@/lib/ui-visibility", () => ({
  useVisibility: () => ({ visibleRoute: () => auth.allow }),
}));
vi.mock("@/lib/page-data-cache", () => ({ pageDataScope: () => ["test"] }));
vi.mock("@/lib/pos-store", () => ({ money: (n: number) => String(n) }));
vi.mock("@/platforms/web/components/pos/report-kit", () => ({ downloadReport: auth.save }));
vi.mock("@/platforms/web/components/pos/ReportReceiptLink", () => ({
  ReportReceiptLink: ({ sale }: { sale: Sale }) => h("button", null, sale.receiptNo),
}));

let root: Root;
let el: HTMLDivElement;
const stores = [
  { id: "A", name: "North", groupId: "X" },
  { id: "B", name: "South", groupId: "X" },
  { id: "C", name: "East", groupId: "Y" },
] as Store[];
const bill = (i: number, createdAt = "2026-12-01T01:00:00Z") =>
  ({
    id: String(i),
    receiptNo: "Bill " + i,
    createdAt,
    storeId: "A",
    cashier: "Demo",
    method: "cash",
    subtotal: 10,
    total: 11,
    tax: 1,
    discount: 0,
    lines: [{ name: "Test", productId: "p", price: 10, cost: 4, qty: 1, taxRate: 10, discount: 0 }],
  }) as Sale;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setPosTimeZone("Asia/Brunei");
  auth.allow = auth.export = true;
  auth.save.mockClear();
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  setPosTimeZone("");
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
const click = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name,
  );
  if (!button) throw new Error("Missing " + name);
  await act(async () => {
    button.click();
  });
};
it("expands only the default monthly graph up to thirteen calendar months, preserving explicit filters",()=>{
  const current=fullDays("2027-01-01","2027-01-02");
  expect(monthlyGraphWindow(current,true)).toEqual(fullDays("2026-01-01","2027-01-02"));
  const custom={...fullDays("2026-11-30","2027-01-02"),start:"10:30",end:"15:00"};
  expect(monthlyGraphWindow(custom,false)).toEqual(custom);
  expect(monthlyGraphWindow({...custom,from:"2025-01-01"},false)).toEqual({...custom,from:"2026-01-01",start:"00:00"});
  const history=monthlyGraphWindow(current,true);
  expect(monthlyGraphDisplayWindow(history,["2026-05-10","2026-08-01"],true).from).toBe("2026-05-01");
  expect(monthlyGraphDisplayWindow(history,[],true).from).toBe("2027-01-01");
  expect(monthlyGraphDisplayWindow(custom,[],false)).toEqual(custom);
});
it("keeps the whole final minute and rejects inverted or nonexistent times", () => {
  const p = { from: "2026-11-30", to: "2026-12-01", start: "23:59", end: "00:00" };
  const rows = ["15:58:59.999", "15:59:00", "16:00:59.999", "16:01:00"].map((time, i) =>
    bill(i, "2026-11-30T" + time + "Z"),
  );
  expect(withinPeriod(rows, p).map((s) => s.id)).toEqual(["1", "2"]);
  expect(() => windowBounds({ ...p, to: p.from })).toThrow();
  setPosTimeZone("America/New_York");
  expect(() => windowBounds({ ...fullDays("2026-03-08", "2026-03-08"), start: "02:30" })).toThrow();
});
it("uses the current shop month through today without including the previous month", () => {
  for (const today of ["2027-01-01", "2028-02-29", "2026-12-07", "2026-12-30", "2026-12-31"]) {
    const range = monthToDate(today);
    expect(range).toEqual(fullDays(today.slice(0, 8) + "01", today));
    expect(periodOptions(today).find(option => option.label === "This month")?.value).toEqual(range);
  }
  const records = ["2026-11-30T15:59:59Z", "2026-11-30T16:00:00Z", "2026-12-21T15:59:59Z", "2026-12-21T16:00:00Z"]
    .map((createdAt, index) => ({ ...bill(index), createdAt }));
  // useReportSales supplies the whole-day boundary. withinPeriod only
  // has to narrow that already-bounded result for custom times.
  const range = monthToDate("2026-12-21");
  const { start, end } = reportSalesBounds(range.from, range.to, "Asia/Brunei");
  const loaded = records.filter(({ createdAt }) =>
    Date.parse(createdAt) >= start && Date.parse(createdAt) <= end && inPosDayRange(createdAt, range.from, range.to));
  expect(withinPeriod(loaded, range)).toEqual(records.slice(1, 3));
});
it("resolves calendar quarters, rolling months and seven inclusive days", () => {
  const preset = (label: string) =>
    periodOptions("2024-03-31").find((x) => x.label === label)?.value;
  expect(preset("1 month")).toEqual(fullDays("2024-03-01", "2024-03-31"));
  expect(preset("7 days")).toEqual(fullDays("2024-03-25", "2024-03-31"));
  expect(preset("Last quarter")).toEqual(fullDays("2023-10-01", "2023-12-31"));
  expect(preset("Last month")).toEqual(fullDays("2024-02-01", "2024-02-29"));
});
it("reconciles tax and captured cost and omits foreign and refunded receipts", () => {
  const board = timedBoard(
    [bill(1), { ...bill(2), storeId: "C" }, { ...bill(3), refunded: true }],
    [],
    stores.slice(0, 2),
    true,
  );
  expect(board.bills.map((s) => s.total)).toEqual([11]);
  expect(board.storeDays[0]).toMatchObject({ revenue: 10, cost: 4, profit: 6, bills: 1 });
  expect(board.hourlyRows?.[0]).toMatchObject({ hour: 9, profit: 6 });
  expect(timedBoard([bill(1)], [], stores, false).hourlyRows).toBeUndefined();
});
it("resets the store filter and never grows a fixed directory", async () => {
  expect(homeStores(stores, [])).toEqual(stores);
  expect(homeStores(stores.slice(0, 1), ["C"])).toEqual([]);
  expect(storeGroups(stores).map((g) => g.stores.length)).toEqual([2, 1]);
  const pick = vi.fn();
  act(() => root.render(h(HomeLocations, { stores, picked: ["B"], onChange: pick })));
  await click("Show all shops");
  expect(pick).toHaveBeenCalledWith([]);
  await act(async () => { el.querySelector<HTMLButtonElement>("[aria-haspopup=dialog]")!.click(); });
  await click("All locations");
  expect(pick).toHaveBeenCalledTimes(2);
  await click("Pin East");
  expect(document.querySelector("button[aria-label^=Unpin]")?.getAttribute("aria-label")).toBe(
    "Unpin East",
  );
});
it("pins the requested summary first and restores the original order", async () => {
  act(() =>
    root.render(
      h(HomeCards, {
        label: "Sales",
        children: [
          h("div", { key: "a", "aria-label": "One" }, "1"),
          h("div", { key: "b", "aria-label": "Two" }, "2"),
        ],
      }),
    ),
  );
  await click("Hide summary · Sales");
  expect(el.querySelector(".home-summary-row")).toBeNull();
  await click("Show summary · Sales");
  expect(el.querySelector(".home-summary-row")?.textContent).toBe("12");
  await click("Choose cards");
  await click("Pin Two");
  expect(el.querySelector(".home-summary-row")?.textContent).toBe("21");
  await click("Restore all cards");
  expect(el.querySelector(".home-summary-row")?.textContent).toBe("12");
});
it("exports all matching hours beyond the first 40 receipts, with no refunded bill", async () => {
  const sales = [
    ...Array.from({ length: 51 }, (_, i) => bill(i)),
    bill(52, "2026-12-01T02:00:00Z"),
    { ...bill(53), refunded: true },
  ];
  act(() => root.render(h(HomeBills, { label: "Today", sales })));
  await click("Explore bills");
  expect(document.querySelectorAll("tbody tr")).toHaveLength(40);
  await click("09:00");
  await click("Export 51 bills");
  expect(auth.save.mock.calls[0]![1]).toHaveLength(52);
  await click("10:00");
  await click("Export 52 bills");
  expect(auth.save.mock.calls[1]![1]).toHaveLength(53);
  auth.export = false;
  act(() => root.render(h(HomeBills, { label: "Today", sales })));
  expect(document.body.textContent).not.toContain("Export");
  auth.allow = false;
  act(() => root.render(h(HomeBills, { label: "Today", sales })));
  expect(document.querySelector("tbody")).toBeNull();
  expect(el.textContent).toBe("");
});
