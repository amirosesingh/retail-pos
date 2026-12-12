import { describe, expect, it } from "vitest";
import type { Product, Promotion, CartLine } from "@/core/types/pos-types";
import {
  giftCount,
  giftFields,
  giftMatches,
  readGiftFields,
  reconcileGift,
  paidQuantity,
} from "../promotion-gifts";
import { evaluatePromotions, focLine } from "../pos-promotions";

const paid: CartLine = {
  productId: crypto.randomUUID(),
  name: "Tea",
  price: 12,
  qty: 3,
  taxRate: 0,
  discount: 0,
};
const free = { id: crypto.randomUUID(), name: "Cup", cost: 4, price: 10 } as Product;
const buy = { productId: paid.productId, quantity: 3, repeat: true };
const rule: Promotion = {
  id: "gift",
  type: "foc",
  active: true,
  name: "Buy three",
  focPurchase: buy,
  focQty: 2,
  focProductId: free.id,
};
const spend: Promotion = { ...rule, id: "spend", focPurchase: undefined, minBill: 30 };
const evaluate = (lines: CartLine[], promotions = [rule], products = [free], base = 100) =>
  evaluatePromotions({ lines, promotions, products, base, member: null }).foc;

describe("configurable free items", () => {
  it.each([
    [2, 1, 1, 0, 0],
    [2, 1, 4, 1, 2],
    [3, 2, 3, 2, 2],
    [3, 2, 5, 2, 2],
    [3, 2, 6, 2, 4],
    [3, 2, 10, 2, 6],
  ])("buy %i get %i with %i paid", (quantity, focQty, purchased, once, repeat) => {
    for (const flag of [true, false]) {
      const offer = { ...rule, focQty, focPurchase: { ...buy, quantity, repeat: flag } };
      expect(giftCount(offer, purchased)).toBe(flag ? repeat : once);
      expect(evaluate([{ ...paid, qty: purchased }], [offer])?.qty ?? 0).toBe(flag ? repeat : once);
    }
  });
  it("sums paid variants but never uses gifts, fully discounted items, bookings, credits or returns", () => {
    const lines = [
      paid,
      { ...paid, productId: paid.productId.toUpperCase(), variantCode: "pair" },
      ...[
        { credit: true },
        { qty: -3 },
        { foc: true },
        { bookingRef: "ref" },
        { bookingId: "booking" },
        { price: 0 },
        { discountType: "percent" as const, discount: 100 },
        { couponDiscount: 36 },
        { productId: free.id },
      ].map((p) => ({ ...paid, ...p })),
    ];
    expect(paidQuantity(lines, paid.productId)).toEqual(6);
    expect(evaluate(lines)?.qty).toBe(4);
  });
  it("keeps free and paid quantities distinct on a same-product offer, including reduction and removal", () => {
    const tea = { ...free, id: paid.productId, name: paid.name };
    const offer = { ...rule, focProductId: tea.id };
    const gift = focLine(offer, tea, 2);
    const lines = reconcileGift([paid], gift);
    expect(lines).toHaveLength(2);
    expect(evaluate(lines, [offer], [tea])?.qty).toBe(2);
    expect(reconcileGift(lines, gift)).toBe(lines);
    const next = focLine(offer, tea, 4);
    expect(giftMatches(lines, next)).toBe(false);
    expect(reconcileGift([...lines, gift], next)).toEqual([paid, next]);
    expect(reconcileGift(lines, null)).toEqual([paid]);
    expect(gift).toMatchObject({ price: 0, cost: 4, promoId: offer.id });
  });
  it("prioritizes a qualified product gift, falls back to spend and honors availability and schedule", () => {
    expect(evaluate([paid], [spend, rule])?.promo.id).toBe(rule.id);
    const small = { ...rule, id: "first", focQty: 1, focPurchase: { ...buy, quantity: 2 } };
    expect(evaluate([paid], [small, rule])?.qty).toBe(2);
    expect(evaluate([{ ...paid, qty: 2 }], [rule, spend])?.promo.id).toBe(spend.id);
    expect(evaluate([paid], [rule], [], 100)).toBeNull();
    expect(evaluate([paid], [rule], [{ ...free, archived: true }])).toBeNull();
    expect(evaluate([paid], [{ ...rule, active: false }])).toBeNull();
    expect(evaluate([paid], [{ ...rule, endDate: "2020-01-01" }])).toBeNull();
    expect(evaluate([paid], [spend], [free], 29)).toBeNull();
    expect(evaluate([paid], [spend], [free], 30)?.qty).toBe(2);
  });
  it("preserves each new offer on web and native reload without changing old spend rules or tier rows", () => {
    expect(giftFields({ ...spend, focQty: 1 })).toEqual({});
    expect(giftFields({ ...spend, type: "tier" })).toEqual({});
    for (const offer of [rule, spend]) {
      const fields = giftFields(offer);
      expect(fields.promo_type).toBe("foc_offer");
      for (const stored of [fields.tier_rates, JSON.stringify(fields.tier_rates)])
        expect(readGiftFields(stored)).toMatchObject({
          type: "foc",
          focPurchase: offer.focPurchase,
          focQty: 2,
        });
    }
  });
  it("rejects broken stored gifts and fractional, negative or unbounded quantities", () => {
    for (const data of [
      null,
      "bad",
      {},
      { version: 1, free: 1, buy: {} },
      { version: 1, free: -1 },
      { version: 2, free: 1 },
    ]) {
      const invalid = readGiftFields(data);
      expect(invalid.active).toBe(false);
      expect(evaluate([paid], [{ ...rule, ...invalid, active: true }])).toBeNull();
    }
    for (const focQty of [0, -2, 1.2, Infinity, 2147483648]) {
      expect(() => giftFields({ ...rule, focQty })).toThrow();
      expect(giftCount({ ...rule, focQty }, 3)).toBe(0);
    }
  });
});
