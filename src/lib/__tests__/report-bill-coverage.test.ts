import { expect, it } from "vitest";
import type { Sale } from "@/core/types/pos-types";
import { reportBillCoverage } from "../report-bill-coverage";

const shop = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const bill = (extra: Partial<Sale> = {}) => ({
  storeId: shop, cashier: "A", total: 10, tax: 0, lines: [{ qty: 1, cost: 0 }], ...extra,
} as Sale);

it("retains every recorded bill in revenue and identifies only unsupported groups", () => {
  const rows = [
    bill({total: 118.2}),
    bill({storeId: "second", cashier: "B", total: 1, lines: []}),
    bill({refunded: true, total: 15, lines: []}),
  ];
  const all = reportBillCoverage(rows);
  expect(all).toMatchObject({ missing: 1, revenue: 119.2, unallocated: 1 });
  expect(all.shops.get(shop)).toMatchObject({revenue:118.2, missing:0});
  expect(all.shops.get("second")).toMatchObject({revenue:1, missing:1});
  expect([...all.affectedCashiers]).toEqual(["B"]);
  expect(reportBillCoverage(rows.slice(0,1)).missing).toBe(0);
  expect(reportBillCoverage(rows.slice(2)).shops.size).toBe(0);
});
it("preserves net revenue after tax and rounding in the original branch", () => {
  const mixed = reportBillCoverage([bill(),bill({
    storeId: shop.toUpperCase(), lines: [], total: 1.07, tax: 0.1, roundingAdjustment: -0.03,
  })]);
  expect(mixed.shops.size).toBe(1);
  expect(mixed.shops.get(shop)).toMatchObject({revenue:10.97, missing:1});
  expect(mixed.affectedCashiers.has("A")).toBe(true);
  expect(mixed.unallocated).toBe(0.97);
});
it("does not infer an item or a cost from a zero value or an unknown cashier", () => {
  expect(reportBillCoverage([])).toMatchObject({revenue:0, missing:0});
  expect(reportBillCoverage([bill({total:0})]).missing).toBe(0);
  const gap = reportBillCoverage([bill({lines:[], total:0, cashier:""})]);
  expect(gap.missing).toBe(1);
  expect(gap.affectedCashiers.has("Unknown")).toBe(true);
});
