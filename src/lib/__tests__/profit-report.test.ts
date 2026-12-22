import { describe, expect, it } from "vitest";
import type { Product, Sale, Store } from "@/core/types/pos-types";
import { chartShowsProfit, dashboardFinancials, firstCosts, hasHomeProfitCard, profitReport } from "../profit-report";
import { comparisonSalesDays, comparisonSalesHours } from "../shop-comparison";
import { timedBoard } from "../home-timed-board";
import { soldLines, sumLines } from "../sales-analytics";

const sale = (total: number, cost: number, qty = 1): Sale => ({
  id: "a", storeId: "shop", createdAt: "2026-12-01T04:00:00Z",
  subtotal: total + 0.25, tax: 0, total, discount: 0, roundingAdjustment: -0.25,
  lines: [{ productId: "item", price: (total + 0.25) / qty, discount: 0, cost, qty, taxRate: 0 }],
} as Sale);
const rules = { defaultRule: { percent: 35, amount: 0 }, overrides: {} };

describe("gross profit from costed receipts", () => {
  it("reverses exactly the same half-cent cost for a credit and rounds charges before multiplying", () => {
    const sold = sale(10, 1.005, 3);
    const credit = sale(-10, 1.005, -3);
    expect(profitReport([sold], "purchase").totals.cogs).toBe(3.02);
    expect(profitReport([credit], "purchase").totals.cogs).toBe(-3.02);
    expect(profitReport([sold, credit], "purchase").totals.profit).toBe(0);
    expect(profitReport([sale(10, 1.9, 3)], "total", {
      defaultRule: { percent: 15, amount: 0 }, overrides: {},
    }).totals.cogs).toBe(6.57);
  });

  it("uses final collections less tax, and a ratio of totals rather than an average", () => {
    const taxed = { ...sale(80, 20, 2), tax: 10, paid: 100, change: 20 };
    const sales = [taxed, sale(30, 20), { ...sale(500, 400), refunded: true }];
    const before = structuredClone(sales);
    const purchase = profitReport(sales, "purchase", rules);
    expect(purchase.totals).toEqual({ revenue: 100, cogs: 60, profit: 40, marginPct: 40 });
    const total = profitReport(sales, "total", rules);
    expect(total.totals).toEqual({ revenue: 100, cogs: 81, profit: 19, marginPct: 19 });
    expect(sales).toEqual(before);
    expect(purchase.count).toBe(2);
  });

  it("keeps each sale's original cost when a supplier price changes and the catalogue changes again", () => {
    const early = { ...sale(100, 60), id: "early" };
    const late = { ...sale(100, 70), id: "late", createdAt: "2026-12-02T04:00:00Z" };
    const unknown = { ...sale(100, 0), id: "unknown" };
    const bills = [early, late, unknown];
    const purchase = profitReport(bills, "purchase", rules);
    expect(purchase).toMatchObject({ revenue: 300, included: 2,
      totals: { revenue: 200, cogs: 130, profit: 70, marginPct: 35 } });
    const catalogue = [{ id: "item", cost: 85 } as Product];
    const rows = soldLines(bills, catalogue, purchase.costed);
    expect(rows.slice(0, 2).map(row => row.marginPct)).toEqual([40, 30]);
    expect(rows[2]?.profitExcluded).toBe(true);
    expect(profitReport(bills, "total", rules).totals).toEqual({
      revenue: 200, cogs: 175.5, profit: 24.5, marginPct: 12.25,
    });
    expect(bills.map(bill => bill.lines[0]?.cost)).toEqual([60, 70, 0]);
  });

  it("fills only missing base costs in the original interval and never re-prices an earlier receipt", () => {
    const first = { cost: 10, from: "2026-10-01T00:00:00Z", until: "2026-12-10T00:00:00Z" };
    const item = { id: "item", cost: 20, initialPurchaseCost: first } as Product;
    const missing = { ...sale(50, 0), id: "missing" };
    const saved = { ...sale(50, 8), id: "known" };
    const newer = { ...sale(50, 20), id: "new", createdAt: first.until };
    const old = { ...missing, id: "too-early", createdAt: "2026-09-30T23:59:59Z" };
    const gap = { ...missing, id: "late-gap", createdAt: first.until };
    const variant = { ...missing, id: "variant", lines: [{ ...missing.lines[0]!, variantCode: "other" }] };
    const rows = [missing, saved, newer, old, gap, variant];
    const before = structuredClone(rows);
    for (const cost of [20, 30]) {
      const evidence = firstCosts([{ ...item, cost }]);
      const report = profitReport(rows, "purchase", rules, evidence);
      expect(report.supplemented).toEqual(new Set(["missing"]));
      expect(report.included).toBe(3);
      expect(report.totals).toMatchObject({ revenue: 150, cogs: 38, profit: 112 });
      expect(profitReport(rows, "total", rules, evidence).totals.cogs).toBe(51.3);
      expect(soldLines(rows, [item], report.costed).slice(0, 3).map(row => row.cost)).toEqual([10, 8, 20]);
    }
    expect(rows).toEqual(before);
  });

  it("applies overrides and cents per unit before signed quantities, including gifts and credits", () => {
    const gift = sale(0, 5);
    gift.lines[0]!.foc = true;
    const sales = [sale(60, 1.11, 3), gift, sale(-5, 2, -1)];
    const report = profitReport(sales, "total", { ...rules, overrides: { item: { percent: 10, amount: 1 } } });
    expect(report.totals.cogs).toBe(9.96);
    expect(report.totals.profit).toBe(45.04);
  });

  it("keeps both sides of an even exchange when the bill nets to zero", () => {
    const exchange = { ...sale(0, 30), subtotal: 0, roundingAdjustment: 0, lines: [
      { ...sale(50, 30).lines[0]!, price: 50 },
      { ...sale(-50, 20, -1).lines[0]!, price: 50, productId: "returned", credit: true },
    ] };
    for (const basis of ["purchase", "total"] as const) {
      const report = profitReport([exchange], basis, rules);
      const lines = soldLines([exchange], [], report.costed);
      expect(lines.map(row => row.revenue)).toEqual([50, -50]);
      expect(lines.map(row => row.profit)).toEqual(basis === "purchase" ? [20, -30] : [9.5, -23]);
      expect(sumLines(lines).profit).toEqual(report.totals.profit);
    }
  });

  it("reconciles item, hourly and daily profit under both bases after rounding and tax", () => {
    const bill = { ...sale(100, 20, 2), subtotal: 95.25, tax: 5, lines: [
      { ...sale(60, 20, 2).lines[0]!, price: 30 },
      { ...sale(35, 10).lines[0]!, productId: "special", price: 35.25 },
    ] };
    const settings = { ...rules, overrides: { special: { percent: 10, amount: 2 } } };
    for (const basis of ["purchase", "total"] as const) {
      const report = profitReport([bill], basis, settings);
      const cost = basis === "purchase" ? 50 : 67;
      const expected = { revenue: 95, profit: 95 - cost, cost };
      expect(report.totals).toMatchObject({ revenue: 95, cogs: cost, profit: 95 - cost });
      expect(sumLines(soldLines([bill], [], report.costed))).toMatchObject(expected);
      expect(comparisonSalesDays([bill], [], report.costed)[0]).toMatchObject(expected);
      expect(comparisonSalesHours([bill], [], report.costed)[0]).toMatchObject(expected);
    }
  });

  it("keeps full sales and bill counts, withholds whole mixed bills everywhere and preserves all records", () => {
    const mixed = sale(200, 40);
    mixed.lines.push(sale(10, 0).lines[0]!);
    const rows = [sale(50, 30), mixed, { ...sale(15, 1), lines: [] }];
    const report = profitReport(rows, "total", rules);
    expect(report).toMatchObject({ count: 3, included: 1, revenue: 265,
      totals: { revenue: 50, cogs: 40.5, profit: 9.5, marginPct: 19 } });
    const figures = { bills: 3, revenue: 265, cost: 40.5, profit: 9.5 };
    expect(comparisonSalesDays(rows, [], report.costed)[0]).toMatchObject(figures);
    expect(comparisonSalesHours(rows, [], report.costed)[0]).toMatchObject(figures);
    const board = timedBoard(rows, [], [{ id: "shop", name: "Shop" } as Store], true, report.costed);
    expect(board.storeDays[0]).toMatchObject(figures);
    expect(board.hourlyRows?.[0]).toMatchObject(figures);
    expect(board.bills).toHaveLength(3);
    const lines = soldLines(rows, [], report.costed);
    expect(lines.filter(l => l.profitExcluded)).toHaveLength(2);
    expect(sumLines(lines.filter(l => !l.profitExcluded)).profit).toBe(9.5);
  });

  it("never replaces original unknown costs with current catalogue values or invalid charges", () => {
    const rows = [sale(25, 0), sale(25, NaN), sale(25, -1), sale(25, 10)];
    delete rows[3]!.lines[0]!.cost;
    expect(profitReport(rows, "purchase").included).toBe(0);
    expect(profitReport([sale(50, 22)], "total", { defaultRule: { percent: -1, amount: 0 }, overrides: {} }).included).toBe(0);
  });
});

it("withholds historical supplements until the authorized catalogue is available", () => {
  expect(firstCosts(undefined).size).toBe(0);
  expect(firstCosts(null).size).toBe(0);
});

describe("Home chart and basis visibility", () => {
  it.each(["total", "purchase"] as const)("retains the switch and all revenue for unpriced %s bills", basis => {
    const report = profitReport([sale(100, 0)], basis, rules);
    expect(hasHomeProfitCard(report)).toBe(true);
    expect(chartShowsProfit(true, report)).toBe(false);
    expect(dashboardFinancials(report, chartShowsProfit(true, report)).revenue).toBe(100);
    expect(hasHomeProfitCard(profitReport([], basis))).toBe(false);
  });

  it("keeps missing-cost sales in revenue-only charts and compares like-for-like when authorized", () => {
    const report = profitReport([sale(100, 0), sale(40, 10), { ...sale(60, 25), refunded: true }], "purchase");
    expect(dashboardFinancials(report, chartShowsProfit(false, report))).toEqual({
      revenue: 140, cost: 0, profit: 0, marginPct: 0,
    });
    expect(dashboardFinancials(report, chartShowsProfit(true, report))).toEqual({
      revenue: 40, cost: 10, profit: 30, marginPct: 75,
    });
    expect(chartShowsProfit(true, undefined)).toBe(false);
  });
});
