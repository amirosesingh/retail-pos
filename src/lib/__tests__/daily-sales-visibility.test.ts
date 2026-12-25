import { describe, expect, it } from "vitest";
import { reportSheet } from "../report-columns";
import { catalogColumnPositions } from "../table-column-policy";
import type { Sale, Shift } from "@/core/types/pos-types";
import { dailySales } from "../daily-sales";
import { dailySelection, soldProducts } from "../daily-sales-visibility";
import { filteredSales, noExclusions, prepareSalesView } from "../filtered-sales";
import { readVisibility } from "../report-visibility";
import { managementSales } from "../management-sales";
import { fullDays } from "../home-trading";

const line = (productId: string, price: number, qty = 1, taxRate = 0) => ({
  productId,
  name: productId,
  price,
  qty,
  discount: 0,
  taxRate,
});
const bill = (id: string, patch: Partial<Sale> = {}) =>
  ({
    id,
    receiptNo: "001",
    shiftId: "s",
    storeId: "A",
    cashier: "Pat",
    createdAt: "2026-12-25T15:59:59Z",
    lines: [line("hat", 30), line("bag", 70)],
    subtotal: 100,
    total: 100,
    discount: 0,
    tax: 0,
    ...patch,
  }) as Sale;
const shift = { id: "s", storeId: "A", openedAt: "2026-12-25T12:00:00Z" } as Shift;
const days = (...sales: Sale[]) =>
  dailySales(sales, [shift], "A", "2026-12-25", "2026-12-26", "Asia/Brunei");
const saved = new Map([
  ["A", new Set(["hat"])],
  ["B", new Set(["bag"])],
]);

describe("daily selection from saved product rules", () => {
  it("reconciles multi-shop management sales and profit without changing the original receipt", () => {
    const period = fullDays("2026-12-25", "2026-12-26");
    const first = bill("one", {
      lines: [
        { ...line("hat", 30, 1, 10), cost: 10 },
        { ...line("bag", 70, 1, 10), cost: 20 },
      ],
      tax: 9,
      total: 98.95,
      discount: 10,
      roundingAdjustment: -0.05,
    });
    const receipts = [
      first,
      { ...first, id: "second", storeId: "B" },
      bill("refund", { refunded: true }),
      bill("foreign", { storeId: "C" }),
    ];
    const snapshot = structuredClone(receipts);
    const read = (which: "visible" | "hidden") =>
      managementSales(receipts, ["A", "B"], period, "Asia/Brunei", which, saved, ["purchase"])!;
    const shown = read("visible");
    expect(shown.summary).toMatchObject({
      count: 2,
      units: 2,
      before: 197.9,
      amount: 98.95,
      excluded: 98.95,
    });
    expect(shown.profit?.totals).toMatchObject({ cogs: 30, revenue: 89.95, profit: 59.95 });
    expect(shown.profit?.totals.marginPct).toBeCloseTo((100 * 59.95) / 89.95);
    expect(shown.rows[0]?.day.bills[0]?.sale).toBe(first);
    expect(read("hidden").summary.amount).toBe(98.95);
    expect(
      managementSales(receipts, ["A", "B", "C"], period, "Asia/Brunei", "visible", saved),
    ).toBeNull();
    expect(
      managementSales(receipts, ["A"], period, "Asia/Brunei", "visible", saved)?.profit,
    ).toBeNull();
    expect(receipts).toEqual(snapshot);
  });
  it("uses original sale instants, including both sides of restore, and rejects overlapping rules", () => {
    const from = "2026-12-25T15:59:59Z",
      until = "2026-12-25T16:00:00Z";
    const period = { product: "hat", from, until, operation: "history" };
    const settings = { branch: "A", products: [], asOf: until, periods: [period] };
    const rules = readVisibility([settings], ["A"], true);
    expect(rules.get("A")?.has("hat")).toBe(false);
    const receipts = [
      bill("before", { createdAt: "2026-12-25T15:59:58.999Z" }),
      bill("at"),
      bill("after", { createdAt: until }),
    ];
    expect(dailySelection(days(...receipts), "visible", rules)?.total.amount).toBe(270);
    expect(dailySelection(days(...receipts), "hidden", rules)?.total.amount).toBe(30);
    expect(
      filteredSales(prepareSalesView(receipts), noExclusions, rules, true).rows.map(
        (r) => r.sale.id,
      ),
    ).toEqual(["at"]);
    expect(() => readVisibility([{ ...settings, periods: [period, period] }], ["A"], true)).toThrow(
      /verify/,
    );
    expect(() => readVisibility([{ branch: "A", products: [] }], ["A"], true)).toThrow(/database/);
  });
  it("preserves saved column restrictions for filtered daily and mixed bill downloads", () => {
    const view = { hidden: [2], rules: {}, role: "admin", userId: "test" };
    const day = dailySelection(days(bill("a")), "visible", saved)!.days[0]!;
    const id = "routes/reports.daily#1";
    expect(
      catalogColumnPositions(id, [
        "Date",
        "Bills",
        "Total sales",
        "Before filter",
        "Excluded amount",
        "Net units",
        "Details",
      ]),
    ).toEqual([0, 1, 2, 8, 9, 10, 7]);
    expect(
      reportSheet(
        id,
        [day],
        {
          Date: (d) => d.day,
          "Total sales": (d) => d.shown.amount,
          "Before filter": (d) => d.shown.before,
        },
        view,
      ),
    ).toEqual([
      ["Date", "Before filter"],
      ["2026-12-25", 100],
    ]);
    expect(
      reportSheet(
        "routes/reports.daily#3",
        day.bills,
        {
          Receipt: (b) => b.sale.receiptNo,
          Payment: false,
          Cashier: (b) => b.sale.cashier,
          Total: (b) => b.amount,
        },
        view,
      ),
    ).toEqual([
      ["Receipt", "Total"],
      ["001", 70],
    ]);
  });
  it("keeps mixed bills once, drops fully excluded bills and reconciles days and shifts", () => {
    const mixed = bill("mixed");
    const hidden = bill("hidden", { lines: [line("hat", 50, 2)], shiftId: "other" });
    const next = bill("next", { createdAt: "2026-12-25T16:00:00Z", lines: [line("bag", 100)] });
    const data = days(
      mixed,
      mixed,
      hidden,
      next,
      bill("other", { storeId: "B" }),
      bill("refund", { refunded: true }),
    );
    const snapshot = structuredClone(data);
    const all = dailySelection(data, "all")!;
    const visible = dailySelection(data, "visible", saved)!;
    const only = dailySelection(data, "hidden", saved)!;
    expect(all.total).toMatchObject({ before: 300, amount: 300, count: 3 });
    expect(all.days[1]!.bills).toHaveLength(3);
    expect(visible.total).toMatchObject({
      before: 300,
      amount: 170,
      excluded: 130,
      count: 2,
      units: 2,
    });
    expect(only.total).toMatchObject({
      before: 300,
      amount: 130,
      excluded: 170,
      count: 2,
      units: 3,
    });
    expect(visible.days[1]!.bills.map((b) => b.amount)).toEqual([70]);
    expect(visible.days[1]!.bills[0]!.sale).toBe(mixed);
    expect(only.days[0]!.bills).toHaveLength(0);
    expect(only.days[1]!.shifts.map((s) => [s.count, s.amount])).toEqual([
      [1, 30],
      [1, 100],
    ]);
    expect(soldProducts(only.days)).toEqual([
      { product: "hat", name: "hat", units: 3, amount: 130 },
    ]);
    expect(soldProducts(visible.days)).toEqual([
      { product: "bag", name: "bag", units: 2, amount: 170 },
    ]);
    expect(data).toEqual(snapshot);
  });
  it("matches Filtered sales on exact cents after tax, discounts and rounding", () => {
    const mixed = bill("tax", {
      lines: [line("hat", 30, 1, 10), line("bag", 70, 1, 10)],
      discount: 10,
      tax: 9,
      total: 98.95,
      roundingAdjustment: -0.05,
    });
    const included = dailySelection(days(mixed), "visible", saved)!;
    const excluded = dailySelection(days(mixed), "hidden", saved)!;
    expect(included.total.amount).toBe(69.26);
    expect(excluded.total.amount).toBe(29.69);
    expect(filteredSales(prepareSalesView([mixed]), noExclusions, saved).totals?.included).toBe(
      included.total.amount,
    );
  });
  it("counts zero-value items, signed credits and repeated lines", () => {
    const data = days(
      bill("swap", {
        lines: [line("hat", 30, -1), line("bag", 15), line("bag", 15), line("gift", 0)],
        subtotal: 0,
        total: 0,
      }),
    );
    expect(dailySelection(data, "hidden", saved)!.total).toMatchObject({ amount: -30, units: -1 });
    expect(dailySelection(data, "visible", saved)!.total).toMatchObject({ amount: 30, units: 3 });
    const giftOnly = dailySelection(data, "hidden", new Map([["A", new Set(["gift"])]]))!;
    expect(giftOnly.total).toMatchObject({ amount: 0, count: 1, units: 1 });
  });
  it("never substitutes empty rules for missing scope, or invents detail on a partial receipt", () => {
    const data = days(bill("gap", { lines: [] }));
    expect(dailySelection(data, "visible")).toBeNull();
    expect(dailySelection(data, "hidden", new Map([["B", new Set<string>()]]))).toBeNull();
    expect(dailySelection(data, "hidden", saved)).toBeNull();
    expect(dailySelection(data, "all")!.total.amount).toBe(100);
    expect(soldProducts(dailySelection(data, "all")!.days)).toBeNull();
    expect(
      dailySelection(days(bill("a")), "hidden", new Map([["A", new Set<string>()]]))!.total.count,
    ).toBe(0);
  });
});
