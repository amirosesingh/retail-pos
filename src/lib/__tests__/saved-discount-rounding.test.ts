import { describe, expect, it } from "vitest";
import { lineDiscountTotal, r2, type CartLine, type Sale, type Store } from "@/core/types/pos-types";
import { saleReceiptPreview, setPreviewReceiptCfg } from "../pos-print";
import { defaultReceiptSettings, defaultWhatsApp } from "../pos-seed";
import { buildSaleMessage } from "../whatsapp";
import { salesReconciliation } from "../sales-reconciliation";
import { soldLines, savingsOf } from "../sales-analytics";
import { timedBoard } from "../home-timed-board";
import { shopSlices } from "../analytics-board";
import { exchangeUnitCredit } from "../register/use-exchange";

const line: CartLine = { productId: "p", name: "Example", price: 20.15, qty: 1,
  discount: 50, discountType: "percent", cost: 4, taxRate: 0 };
const receipt = (discount: number, total: number, changes: Partial<Sale> = {}): Sale => ({
  id: "b", receiptNo: "R1", storeId: "A", shiftId: "s", createdAt: "2026-12-22T06:00:00Z",
  lines: [line], subtotal: 20.15, discount, total, paid: total, tax: 0, change: 0, method: "cash",
  memberId: null, pointsEarned: 0, cashier: "Fixture", ...changes,
});
const slices = (sale: Sale) => shopSlices(timedBoard([sale], [], [{ id:"A", name:"A" } as Store], true), id => id)[0];

describe("saved checkout rounding", () => {
  it.each([[10.07, 10.08], [10.08, 10.07]])("keeps the recorded %f discount across reports and exchange", (discount, paid) => {
    const sale = receipt(discount, paid);
    const before = structuredClone(sale);
    expect.soft(salesReconciliation([sale])).toMatchObject({itemDiscounts:discount,billDiscounts:0,net:paid});
    const rows = soldLines([sale], []);
    expect.soft(rows[0]).toMatchObject({discount,unitDiscount:discount,revenue:paid});
    expect.soft(savingsOf([sale], rows).total).toBe(discount);
    expect.soft(slices(sale)).toMatchObject({itemDiscount:discount,billDiscount:0,givenAway:discount});
    expect.soft(exchangeUnitCredit(sale, line)).toBe(paid);
    expect(sale).toEqual(before);
    expect(lineDiscountTotal(line)).toBe(10.08);
  });
  it.each([[10.07, 10.08], [10.08, 10.07]])("retains %f off on itemized reprints and message previews", (discount, paid) => {
    const bill = receipt(discount, paid);
    setPreviewReceiptCfg(defaultReceiptSettings, {enabled:false,rate:0,mode:"exclusive"});
    const row = saleReceiptPreview(bill,null,"duplicate").split("Example")[1]?.split("</tr>")[0];
    expect(row).toContain('class="r">'+paid.toFixed(2)+'</td>');
    const message = buildSaleMessage(bill,"Example store",{...defaultWhatsApp,format:"itemized"});
    expect(message.split("\n").find(text=>text.startsWith("• Example ×1"))).toContain(paid.toFixed(2));
  });
  it("preserves the earlier 50% receipts while fresh checkouts round half up across 10,000 prices", () => {
    const mismatches: number[] = [];
    for (let cents = 1; cents <= 10000; cents++) {
      const price = cents / 100;
      const historical = r2((price * 50) / 100);
      const item = {...line, price};
      const saved = receipt(historical, r2(price - historical), {subtotal: price, lines: [item]});
      const totals = salesReconciliation([saved]);
      if (totals.itemDiscounts !== historical || totals.billDiscounts !== 0 ||
          lineDiscountTotal(item) !== Math.ceil(cents / 2) / 100) mismatches.push(cents);
    }
    expect(mismatches).toEqual([]);
  });
  it("keeps the saved discount across multiple lines and a separately evidenced bill coupon", () => {
    const second = {...line, productId: "p2",price:4.27};
    const sale = receipt(13.2, 11.22, { subtotal:24.42, lines:[line,second],couponScope:"bill",couponDiscount:1 });
    expect(soldLines([sale], []).map(row => row.discount)).toEqual([10.07,2.13]);
    expect(slices(sale)).toMatchObject({coupon:1,givenAway:13.2,billDiscount:0});
  });
  it("keeps a valid additional discount and does not infer a negative bill discount from inconsistent data", () => {
    expect(salesReconciliation([receipt(11.08,9.07)])).toMatchObject({itemDiscounts:10.08,billDiscounts:1});
    expect(salesReconciliation([receipt(10.07,10.08,{lines:[{...line,discountType:"amount",discount:10.08}]})]))
      .toMatchObject({discounts:10.07,itemDiscounts:null,billDiscounts:null});
  });
});
