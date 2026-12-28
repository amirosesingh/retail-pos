import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClearanceCartOffer } from "@/platforms/web/components/pos/ClearanceCartOffer";
import { expect, it } from "vitest";
import { applyRounding } from "@/core/pricing/rounding";
import type { CartLine, Promotion } from "@/core/types/pos-types";
import { lineDiscountTotal, r2 } from "@/core/types/pos-types";
import { cartTotals } from "../pos-store";
import { clearanceAtSale, clearanceTerms, itemSaleOffers, priceItemSales } from "../item-sales";
import {
  clearanceApprovalPercent,
  clearanceBreaches,
} from "../../../electron/shared/clearance-approval.mjs";

const item: CartLine = {
  productId: "sku",
  name: "Shoes",
  price: 100,
  qty: 1,
  discount: 0,
  taxRate: 0,
};
function offers(mode: "up_to" | "fixed", limit = 40, revision = "revision") {
  const rule: Promotion = {
    id: "campaign",
    name: "Clearance",
    type: "item_sale",
    valueType: "percent",
    value: limit,
    active: true,
    saleCampaign: {
      mode,
      scope: "BRANCH",
      scopeId: "A",
      productIds: ["sku"],
      revision,
      startsAt: null,
      endsAt: null,
    },
  };
  return itemSaleOffers([rule], "2026-12-10", "west", "A");
}
const chosen = (percent: number): CartLine => ({
  ...item,
  clearanceChoice: { campaignId: "campaign", revision: "revision", percent },
});
function bill(lines: CartLine[], billCoupon = 0) {
  const totals = cartTotals(lines, 0, "amount", undefined, billCoupon);
  return {
    ...totals,
    cartDiscount: 0,
    cartDiscountType: "amount",
    promoDiscount: billCoupon,
    lines: lines.map((l) => ({
      sku: l.productId,
      qty: l.qty,
      unitPrice: l.price,
      discount: l.discount || 0,
      discountType: l.discountType ?? "amount",
      couponDiscount: l.couponDiscount || 0,
      lineTotal: r2(l.price * l.qty - Math.sign(l.qty) * lineDiscountTotal(l)),
    })),
  };
}
it("applies fixed prices, clamps upward overrides, and gives a discretionary cashier the full range", () => {
  const fixed = offers("fixed", 20),
    upTo = offers("up_to", 42);
  expect(
    priceItemSales(
      [chosen(10), { ...item, priceOverridden: true, originalPrice: 100, price: 90 }],
      fixed,
    ).map((l) => l.price),
  ).toEqual([80, 80]);
  expect(
    priceItemSales([item, chosen(10), chosen(42), chosen(43)], upTo).map((l) => l.price),
  ).toEqual([100, 90, 58, 57]);
  const previous = priceItemSales([chosen(10)], upTo);
  expect(priceItemSales(previous, offers("up_to", 35, "new"))[0]).toMatchObject({ price: 100 });
  expect(priceItemSales(previous, new Map())).toEqual([item]);
});
it("shows each scanned item's approval limit and chosen percentage on its cart control", () => {
  const rule = offers("up_to", 90).get("sku")!;
  const scoped = itemSaleOffers([{
    ...rule,
    saleCampaign: {
      ...rule.saleCampaign!, mode: "item_limits", productIds: ["tea", "mug"],
      itemLimits: { tea: 30, mug: 50 },
    },
  }], "2026-12-10", "west", "A");
  const lines = priceItemSales([
    { ...item, productId: "tea", name: "Tea" },
    { ...chosen(25), productId: "mug", name: "Mug" },
  ], scoped);
  const labels = lines.map(line => renderToStaticMarkup(createElement(ClearanceCartOffer, {
    line, offer: scoped.get(line.productId)!, onChoose: () => {},
  })));
  expect(labels[0]).toContain("Choose clearance discount for Tea, up to 30% without approval, 0% chosen");
  expect(labels[1]).toContain("Choose clearance discount for Mug, up to 50% without approval, 25% chosen");
  expect(labels.map(label => label.replace(/<[^>]+>/g, ""))).toEqual(["Up to 30%", "Up to 50%"]);
});
it.each([
  [0, 0, 0, null],
  [30, 10, 0, null],
  [30, 10.01, 0, 40.01],
  [30, 0, 10, null],
  [30, 0, 12, 42],
  [40, 0, 0, null],
  [41, 0, 0, 41],
])(
  "checks chosen %s, item coupon %s, bill coupon %s",
  (choice, itemCoupon, billCoupon, expected) => {
    const active = offers("up_to");
    const lines = priceItemSales([{ ...chosen(choice!), couponDiscount: itemCoupon! }], active);
    const terms = clearanceTerms(lines, active);
    const snapshot = bill(lines, billCoupon!);
    expect(clearanceApprovalPercent(snapshot, JSON.stringify(terms))).toBe(expected);
    expect(
      clearanceBreaches({ ...snapshot, total: 0, roundingAdjustment: -snapshot.total }, terms),
    ).toHaveLength(expected === null ? 0 : 1);
  },
);
it.each(["fixed", "up_to"] as const)(
  "counts a one-cent bill coupon once across multiple %s items at the limit",
  (mode) => {
    const active = offers(mode, 20);
    for (const count of [2, 3, 4, 25]) {
      const lines = priceItemSales(
        Array.from({ length: count }, () => chosen(20)),
        active,
      );
      const terms = clearanceTerms(lines, active);
      expect(clearanceBreaches(bill(lines), terms)).toEqual([]);
      const snapshot = bill(lines, 0.01);
      expect(clearanceBreaches(snapshot, terms)).toHaveLength(1);
      expect(clearanceApprovalPercent(snapshot, JSON.stringify(terms))).toBe(20.01);
    }
  },
);
it("checks the item that actually receives the residual cent on a mixed bill", () => {
  const active = offers("fixed", 20);
  const ordinary = { ...item, productId: "other", price: 80 };
  for (const eligibleFirst of [true, false]) {
    const lines = priceItemSales(eligibleFirst ? [item, ordinary] : [ordinary, item], active);
    const terms = clearanceTerms(lines, active);
    const snapshot = bill(lines, 0.01);
    expect(clearanceBreaches(snapshot, terms)).toEqual(
      eligibleFirst ? [] : [{ index: 1, limit: 20, percent: 20.01 }],
    );
  }
});
it("allocates a bill coupon across eligible and ordinary items, and shows the affected item", () => {
  const active = offers("fixed", 20);
  const lines = priceItemSales([item, { ...item, productId: "other", price: 20 }], active);
  const terms = clearanceTerms(lines, active);
  expect(clearanceBreaches(bill(lines, 5), terms)).toEqual([{ index: 0, limit: 20, percent: 24 }]);
  lines[1].couponDiscount = 10;
  expect(clearanceBreaches(bill(lines), terms)).toEqual([]);
});
it("rechecks ordinary and variant prices and coupon allocation at the common sale writer", () => {
  const active = offers("fixed", 20);
  const products = [
    { id: "sku", price: 100, variants: [{ code: "pair", price: 150 }] },
  ] as Parameters<typeof clearanceAtSale>[2];
  const lines = [{ ...item, variantCode: "pair", price: 120, couponDiscount: 1 }];
  const snapshot = bill(lines);
  expect(
    clearanceAtSale(
      { lines, subtotal: snapshot.subtotal, discount: snapshot.discount },
      active,
      products,
    ).breaches,
  ).toEqual([{ index: 0, limit: 20, percent: 20.67 }]);
  expect(() =>
    clearanceAtSale(
      { lines: [{ ...item, price: 90 }], subtotal: 90, discount: 0 },
      active,
      products,
    ),
  ).toThrow(/fixed clearance price/);
});
it("uses the advertised unit-price precision even when rounding the payment down to zero", () => {
  const active = offers("fixed", 42);
  const lines = priceItemSales([{ ...item, price: 0.03, qty: 2 }], active);
  const snapshot = bill(lines);
  expect(snapshot.total).toBe(0.04);
  const rounded = applyRounding(
    snapshot.total,
    { enabled: true, appliesTo: "cash", direction: "down", unit: 0.05 },
    "cash",
  );
  expect(rounded).toEqual({ total: 0, adjustment: -0.04 });
  expect(
    clearanceBreaches(
      { ...snapshot, total: rounded.total, roundingAdjustment: rounded.adjustment },
      clearanceTerms(lines, active),
    ),
  ).toEqual([]);
  const optional = offers("up_to", 42);
  const above = priceItemSales([{ ...chosen(43), price: 0.03 }], optional);
  expect(
    clearanceApprovalPercent(bill(above), JSON.stringify(clearanceTerms(above, optional))),
  ).toBe(43);
});

it("checks gift items on clearance consistently at the register and sale commit", () => {
  const active = offers("up_to", 30);
  const products = [{ id: "sku", price: 100 }] as Parameters<typeof clearanceAtSale>[2];
  const gift: Promotion = {
    type: "foc", id: "gift", name: "Gift", active: true, focProductId: "sku",
    focPurchase: { productId: "paid", quantity: 2, repeat: false }, focQty: 1,
  };
  const lines = [
    { ...item, productId: "paid", qty: 2 },
    { ...item, price: 0, foc: true, promoId: "gift" },
  ];
  const sale = { lines, subtotal: 200, discount: 0 };
  const terms = clearanceTerms(lines, active, [gift], products);
  const review = clearanceAtSale(sale, active, products, [gift]);
  expect(review.terms).toEqual(terms);
  expect(review.breaches).toEqual([{ index: 1, limit: 30, percent: 100 }]);
  const singleSpend = { ...gift, focPurchase: undefined, minBill: 50 };
  expect(clearanceAtSale(sale,active,products,[singleSpend]).terms).toEqual([]);
  expect(clearanceTerms(lines,active,[singleSpend],products)).toEqual([]);
});
