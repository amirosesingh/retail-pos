import { describe, expect, it } from "vitest";
import type { CartLine, Sale, Store } from "@/core/types/pos-types";
import { profitLineRevenues, saleLineRevenues } from "@/core/pricing/profit";
import { salesBreakdown } from "../sales-breakdown";
import { salesReconciliation } from "../sales-reconciliation";
import { timedBoard } from "../home-timed-board";
import { shopSlices } from "../analytics-board";
import { savingsOf, soldLines } from "../sales-analytics";
import { dailyPaymentSummary } from "../daily-payment-summary";

const line = (price: number, i: number): CartLine => ({
  productId: "p" + i, name: "Example", cost: 1, price, qty: 1, taxRate: 0, discount: 0,
});
const sale = (changes: Partial<Sale>) => ({
  id: "b", receiptNo: "B", storeId: "A", createdAt: "2026-12-04T06:00:00Z",
  subtotal: 100, tax: 0, discount: 0, total: 100, change: 0, method: "cash",
  payments: [], lines: [line(100, 0)], ...changes,
} as Sale);
const group = (s: Sale, type: "category" | "method") => salesBreakdown(type, [s], [], {
  from: "2026-12-01", to: "2026-12-31", zone: "Asia/Brunei", branches: ["A"],
});

describe("saved receipt reporting", () => {
  it.each([0, 40, 100])("keeps recorded cash of %i separate from sale revenue", paid => {
    const bill = sale({paid});
    const summary = group(bill, "method");
    expect(summary.rows.reduce((n, row) => n + Number(row[3]), 0)).toBe(paid);
    expect(summary.incomplete).toBe(Number(paid !== 100));
    expect(dailyPaymentSummary([bill])[0]?.amount ?? 0).toBe(paid);
    expect(bill.total).toBe(100);
  });
  it("flags missing method evidence without assuming a cash sale", () => {
    const missing = sale({paid:100,paymentMethodMissing:true});
    expect(group(missing, "method")).toMatchObject({rows:[],incomplete:1});
    expect(dailyPaymentSummary([missing])).toEqual([]);
  });
  it("does not double-count cash change or split machine payments", () => {
    expect(group(sale({paid:110, change:10}),"method").rows[0]?.[3]).toBe(100);
    expect(group(sale({paid:100, change:10}),"method").rows[0]?.[3]).toBe(100);
  });
  it("reconciles discounted positive items without assigning a negative remainder", () => {
    for (const prices of [[1.01,1.01,1.01,.01],[.01,1.01,1.01,1.01],[1.01,1.01,.01,1.01]]) {
      const bill = sale({lines:prices.map(line), subtotal:3.04, discount:1.52, total:1.52});
      const amounts = profitLineRevenues(bill);
      expect(amounts.every((v,i) => v >= 0 && v <= prices[i]!)).toBe(true);
      expect(amounts.reduce((n,v) => n+Math.round(v*100),0)).toBe(152);
    }
  });
  it.each([.01,.02])("recognizes exclusive tax of %f and retains inclusive tax on the same base", tax => {
    const lines = [.05,.05].map(line).map(l => ({...l,taxRate:tax*10}));
    const bill = sale({lines, subtotal:.1, tax, total:.1+tax});
    expect(saleLineRevenues(bill)).toEqual([.05,.05]);
    expect(salesReconciliation([bill]).includedTax).toBe(0);
    expect(group(bill,"category").incomplete).toBe(0);
    const included = {...bill,total:.10};
    expect(salesReconciliation([included]).includedTax).toBe(tax);
    expect(group(included,"category").incomplete).toBe(0);
  });
  it("matches the item and category totals after settlement rounding", () => {
    const bill = sale({lines:[line(12.75,0)], subtotal:12.75, total:12, roundingAdjustment:-.75});
    expect(group(bill,"category")).toMatchObject({rows:[["Uncategorised",1,1,12]],incomplete:0});
  });
  it("separates coupon, manual discount, bill promotion and free units", () => {
    const lines: CartLine[] = [{...line(100,0), couponDiscount:10, discount:20, discountType:"percent"},
      {...line(0,1),foc:true,qty:2}];
    const bill = sale({lines, couponDiscount:10, discount:31,total:69});
    const board = timedBoard([bill],[],[{id:"A",name:"Shop A"} as Store],true);
    expect(shopSlices(board,id=>id)[0]).toMatchObject({itemDiscount:18,billDiscount:3,coupon:10,givenAway:31});
    expect(savingsOf([bill],soldLines([bill],[]))).toMatchObject({total:31, unpricedGifts:2});
  });
});
