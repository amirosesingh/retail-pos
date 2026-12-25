import { describe, expect, it } from "vitest";
import { reportSheet } from "../report-columns";
import { catalogColumnPositions } from "../table-column-policy";
import type { Sale, Shift } from "@/core/types/pos-types";
import { dailySales } from "../daily-sales";
import { dailySelection, soldProducts } from "../daily-sales-visibility";
import { filteredSales, noExclusions, prepareSalesView } from "../filtered-sales";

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
