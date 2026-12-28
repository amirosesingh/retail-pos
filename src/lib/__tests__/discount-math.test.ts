import { describe, expect, it } from "vitest";

import { lineDiscountTotal, lineUnitDiscount } from "@/core/types/pos-types";
import { cartTotals } from "@/lib/pos-store";
import { registerLineAmounts } from "@/lib/register/line-amounts";
import { applyRounding } from "@/core/pricing/rounding";
import type { CartLine } from "@/core/types/pos-types";

const line = (patch: Partial<CartLine>): CartLine =>
  ({
    id: "l1",
    productId: "p1",
    name: "Item",
    price: 100,
    qty: 1,
    taxRate: 0,
    discount: 0,
    ...patch,
  }) as CartLine;

const noTax = { enabled: false, rate: 0, inclusive: false } as never;

describe("line discounts", () => {
  it("takes a coupon off first, then the percentage off what is left", () => {
    const l = line({ price: 100, qty: 1, discount: 10, discountType: "percent", couponDiscount: 20 });
    expect(lineUnitDiscount(l)).toBeCloseTo(28, 2);
    expect(lineDiscountTotal(l)).toBeCloseTo(28, 2);
  });

  it("never takes off more than the item is worth", () => {
    const l = line({ price: 50, qty: 2, discount: 999, discountType: "amount" });
    expect(lineDiscountTotal(l)).toBeCloseTo(100, 2);
  });
});

describe("register line amounts", () => {
  it("uses the same full-line rounding as checkout on both screens", () => {
    const item = line({ price: 33.33, qty: 3, discount: 10, discountType: "percent" });
    const amounts = registerLineAmounts(item);
    expect(amounts).toEqual({ original: 99.99, total: 89.99, saving: 10, offerSaving: 0 });
    expect(amounts.total).toBe(cartTotals([item], 0, "amount", noTax).total);
  });

  it("shows the same prices for an offer or a manual discount without deducting the offer twice", () => {
    for (const item of [
      line({ price: 89, discount: 15, discountType: "percent" }),
      line({ itemSaleBasePrice: 89, price: 75.65 }),
    ]) {
      const amounts = registerLineAmounts(item);
      const bill = cartTotals([item], 0, "amount", noTax);
      expect(amounts).toMatchObject({ original: 89, total: 75.65, saving: 13.35 });
      expect(bill.total).toBe(75.65);
      expect(bill.subtotal + amounts.offerSaving).toBe(89);
      expect(bill.discount + amounts.offerSaving).toBe(13.35);
      const cash = { enabled: true, unit: 1, appliesTo: "cash" } as const;
      expect(applyRounding(bill.total, { ...cash, direction: "down" }, "cash")).toEqual({ total: 75, adjustment: -0.65 });
      expect(applyRounding(bill.total, { ...cash, direction: "up" }, "cash")).toEqual({ total: 76, adjustment: 0.35 });
      expect(applyRounding(bill.total, cash, "card").total).toBe(75.65);
    }
  });

  it("includes coupons and extra discounts once on a multi-unit offer", () => {
    const item = line({ itemSaleBasePrice: 50, price: 40, qty: 2, couponDiscount: 10, discountType: "percent", discount: 10 });
    expect(registerLineAmounts(item)).toEqual({ original: 100, total: 63, saving: 37, offerSaving: 20 });
    expect(cartTotals([item], 0, "amount", noTax).total).toBe(63);
  });

  it("keeps signed exchange credits, free gifts and overrides out of offer savings", () => {
    const credit = line({ itemSaleBasePrice: 20, price: 12, qty: -2, credit: true, discount: 2 });
    expect(registerLineAmounts(credit)).toMatchObject({ total: -20, saving: 0, offerSaving: 0 });
    for (const item of [
      line({ itemSaleBasePrice: 20, price: 0, foc: true }),
      line({ itemSaleBasePrice: 20, price: 14, priceOverridden: true }),
      line({ itemSaleBasePrice: 20, price: 14, bookingId: "booking" }),
    ]) {
      expect(registerLineAmounts(item)).toMatchObject({ total: item.price, saving: 0, offerSaving: 0 });
    }
  });
});

describe("cart totals", () => {
  it("keeps a promotion and a bill discount from cancelling each other out", () => {
    const totals = cartTotals([line({ price: 100 })], 10, "percent", noTax, 20);
    expect(totals.subtotal).toBeCloseTo(100, 2);
    expect(totals.billDiscount).toBeCloseTo(30, 2);
    expect(totals.total).toBeCloseTo(70, 2);
  });

  it("never lets a bill discount push the total below zero", () => {
    const totals = cartTotals([line({ price: 100 })], 500, "amount", noTax, 0);
    expect(totals.billDiscount).toBeCloseTo(100, 2);
    expect(totals.total).toBeCloseTo(0, 2);
  });

  it("ignores a negative promotion value", () => {
    const totals = cartTotals([line({ price: 100 })], 0, "amount", noTax, -50);
    expect(totals.total).toBeCloseTo(100, 2);
  });
});
