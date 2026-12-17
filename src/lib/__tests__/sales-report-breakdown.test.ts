import { describe, expect, it } from "vitest";
import type { Product, Sale } from "@/core/types/pos-types";
import { breakdownId, breakdowns, salesBreakdown, type Breakdown } from "../sales-breakdown";
import { TABLE_CATALOG } from "../table-catalog";

const range = { from: "2026-12-17", to: "2026-12-17", branches: ["A"], zone: "Asia/Brunei" };
const bill = (id: string, changes: Partial<Sale> = {}) => ({
  id, receiptNo: id, createdAt: "2026-12-16T16:01:00Z", cashier: "Asha", storeId: "A",
  subtotal: 30, discount: 5, tax: 0, total: 25, change: 5, paid: 30, method: "cash",
  payments: [{ id: "1", method: "cash", amount: 20 }, { id: "2", method: "card", amount: 10, bankName: "Demo 1" }],
  lines: ["a", "b", "c"].map(productId => ({ productId, price: 10, qty: 1, discount: 0, taxRate: 0 })),
  ...changes,
} as Sale);
const products = ["a", "b", "c"].map((id, i) => ({ id, category: i === 2 ? "Bags" : "Shoes" } as Product));
const sales = [bill("1"), bill("1"), bill("2", { refunded: true }), bill("3", { storeId: "B" }),
  bill("4", { createdAt: "2026-12-17T16:00:00Z" })];
const run = (group: Breakdown, rows = sales) => salesBreakdown(group, rows, products, range);
describe("sales breakdowns", () => {
  it("matches column settings for every group", () => {
    for (const key of Object.keys(breakdowns) as Breakdown[]) {
      expect(TABLE_CATALOG.find(t => t.id === breakdownId(key))?.columns).toEqual(breakdowns[key].columns);
    }
  });
  it("uses the trading hour and weekday, deduplicates and excludes refunds and unrelated branches", () => {
    expect(run("hour").rows).toEqual([["00:00 – 00:59", 1, 3, 25, 25, 5, 0]]);
    expect(run("weekday").rows[0]?.[0]).toBe("Thursday");
    expect(run("discounts").rows).toEqual([["Asha", 1, 1, 5, 25]]);
    expect(salesBreakdown("hour", sales, products, { ...range, branches: [] }).rows).toEqual([]);
  });
  it("attributes retained cash and card machine once and preserves the original payment", () => {
    expect(run("method")).toEqual({ rows: [["Cash", "—", 1, 15], ["Card", "Demo 1", 1, 10]], total: 25, bills: 1, incomplete: 0 });
    expect(sales[0]?.payments?.[0]?.amount).toBe(20);
    expect(run("method", [bill("x", { payments: undefined })]).rows).toEqual([["Cash", "—", 1, 25]]);
    expect(run("method", [bill("x", { total: 14 })]).incomplete).toBe(1);
  });
  it("keeps each category bill count unique and accounts for discounts to the cent", () => {
    const result = run("category");
    expect(result.rows).toEqual([["Shoes", 1, 2, 16.66], ["Bags", 1, 1, 8.34]]);
    expect(result.incomplete).toBe(0);
    expect(run("category", [bill("missing", {lines: []})]).incomplete).toBe(1);
  });
});
