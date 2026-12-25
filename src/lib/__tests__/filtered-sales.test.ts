import { describe, expect, it } from "vitest";
import type { Sale } from "@/core/types/pos-types";
import { filteredSales, noExclusions, prepareSalesView } from "../filtered-sales";
import { salesReconciliation } from "../sales-reconciliation";

function line(productId: string, price: number, qty = 1, taxRate = 0) {
  return { productId, name: productId, price, qty, discount: 0, taxRate };
}
function sale(patch: Partial<Sale> = {}): Sale {
  return {
    id: "a",
    receiptNo: "001",
    storeId: "A",
    shiftId: "shift",
    cashier: "Pat",
    lines: [line("hat", 30), line("shoes", 70)],
    subtotal: 100,
    discount: 0,
    tax: 0,
    total: 100,
    paid: 120,
    change: 20,
    method: "cash",
    pointsEarned: 0,
    memberId: null,
    createdAt: "2026-12-25T10:00:00Z",
    ...patch,
  };
}
const except = (products: string[] = [], bills: string[] = []) => ({
  products: new Set(products),
  bills: new Set(bills),
});

describe("temporary sales report exclusions", () => {
  it("uses the location of each sale in a combined view and leaves the original amounts intact", () => {
    const bills = prepareSalesView([
      sale(),
      sale({ id: "b", storeId: "B" }),
      sale({ id: "c", storeId: "C" }),
    ]);
    const saved = new Map([
      ["A", new Set(["hat"])],
      ["B", new Set(["shoes"])],
      ["C", new Set<string>()],
    ]);
    expect(filteredSales(bills, noExclusions, new Map([...saved].slice(0, 2))).totals).toBeNull();
    expect(filteredSales(bills, noExclusions, saved).totals).toEqual({
      included: 200,
      excluded: 100,
      quantity: 4,
      count: 3,
    });
    expect(filteredSales(bills, except([], ["b"]), saved).totals?.included).toBe(170);
    expect(filteredSales(bills, noExclusions).totals?.included).toBe(300);
  });
  it("keeps the original mixed bill, supports an independent whole bill choice and restores all lines", () => {
    const input = [sale()];
    const original = structuredClone(input);
    const bills = prepareSalesView(input);
    const shown = filteredSales(bills, except(["hat"]));
    expect(shown.totals).toEqual({ count: 1, included: 70, excluded: 30, quantity: 1 });
    expect(shown.rows.map((row) => row.name)).toEqual(["shoes"]);
    expect(shown.rows[0]!.sale).toBe(input[0]);
    expect(filteredSales(bills, except(["hat"], ["a"]))).toMatchObject({
      rows: [],
      total: 100,
      totals: { count: 0, included: 0, excluded: 100, quantity: 0 },
    });
    expect(filteredSales(bills, noExclusions).totals).toMatchObject({ included: 100, quantity: 2 });
    expect(input).toEqual(original);
  });

  it("uses saved identities across UUID casing and keeps same-number bills from different branches separate", () => {
    const id = "abcdefab-0000-4000-8000-111111111111";
    const input = [
      sale({ id }),
      sale({ id: id.toUpperCase() }),
      sale({ id: "b", storeId: "B" }),
      sale({ id: "c", refunded: true }),
    ];
    const result = filteredSales(prepareSalesView(input), except(["hat"], [id]));
    expect(result.total).toBe(salesReconciliation(input).collected);
    expect(result.total).toBe(200);
    expect(result.rows.map((row) => row.sale.id)).toEqual(["b"]);
    expect(result.totals?.included).toBe(70);
  });

  it("allocates discounts, tax and rounding before any exclusion without reassigning pennies", () => {
    const bills = prepareSalesView([
      sale({
        lines: [line("hat", 30, 1, 10), line("shoes", 70, 1, 10)],
        discount: 10,
        tax: 9,
        total: 98.95,
        roundingAdjustment: -0.05,
      }),
    ]);
    const shoes = filteredSales(bills, except(["hat"]));
    // Existing profit allocation rounds the first -1.5 cents to -1,
    // with the remaining -4 cents on the second item.
    expect(shoes.totals?.included).toBe(69.26);
    expect(shoes.totals?.excluded).toBe(29.69);
    expect(filteredSales(bills, except(["shoes"])).totals?.included).toBe(29.69);
    const inclusive = sale({ lines: [line("hat", 55, 2, 10)], subtotal: 110, tax: 10, total: 110 });
    expect(filteredSales(prepareSalesView([inclusive]), noExclusions).totals?.included).toBe(110);
  });

  it("counts gifts, keeps signed credits and excludes every occurrence of a selected product", () => {
    const bills = prepareSalesView([
      sale({
        lines: [
          line("credit", 60, -1),
          line("shoe", 20, 2),
          line("shoe", 20),
          { ...line("gift", 0), foc: true },
        ],
        subtotal: 0,
        total: 0,
      }),
    ]);
    expect(filteredSales(bills, except(["shoe"])).totals).toMatchObject({
      quantity: 0,
      included: -60,
      excluded: 60,
    });
    expect(filteredSales(bills, except(["credit"])).totals).toMatchObject({
      quantity: 4,
      included: 60,
      excluded: -60,
    });
  });

  it.each([{ lines: [] }, { lines: [line("hat", 30)] }, { total: 150 }, { tax: 5, total: 105 }])(
    "preserves the full amount and withholds unsupported allocations for %o",
    (patch) => {
      const original = sale(patch);
      const bills = prepareSalesView([original]);
      expect(filteredSales(bills, except(["hat"]))).toMatchObject({
        total: original.total,
        totals: null,
        unresolved: [original],
        rows: [],
      });
      expect(filteredSales(bills, except([], ["a"])).totals?.excluded).toBe(original.total);
    },
  );

  it("includes every page and reconciles cents on 10,000 sales", () => {
    const sales = Array.from({ length: 10000 }, (_, i) =>
      sale({
        id: String(i),
        lines: [line("hat", 0.1), line("shoe", 0.25)],
        subtotal: 0.35,
        total: 0.35,
      }),
    );
    const result = filteredSales(prepareSalesView(sales), except(["hat"]));
    expect(result.rows).toHaveLength(10000);
    expect(result.totals).toEqual({
      count: 10000,
      included: 2500,
      excluded: 1000,
      quantity: 10000,
    });
  });
});
