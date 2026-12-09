import { expect, it } from "vitest";
import { itemSaleOffers, priceItemSales, itemSalePrice } from "../item-sales";
import type { CartLine, Promotion } from "@/core/types/pos-types";

const sale: Promotion = { id: "rule", type: "item_sale", saleProductId: "a", value: 40,
  valueType: "percent", codeClusterId: "west", name: "Clearance", active: true,
  startDate: "2026-12-01", endDate: "2026-12-10" };
const line: CartLine = { productId: "a", name: "Tea", qty: 2, price: 10, discount: 0, taxRate: 0 };

it("prices only eligible units at the register with independent manual discounts", () => {
  const offers = itemSaleOffers([sale, { ...sale, id: "less", value: 15 }], "2026-12-10", "west");
  const lines = priceItemSales([line, { ...line, productId: "b" }], offers);
  expect(lines[0]).toMatchObject({ price: 6, discount: 0, promoId: "rule" });
  expect(lines[1].price).toBe(10);
  expect(priceItemSales(lines, offers)).toEqual(lines);
  expect(itemSalePrice(10, 40)).toBe(lines[0].price);
  expect(priceItemSales(lines, new Map())).toEqual([line, { ...line, productId: "b" }]);
  expect(priceItemSales([{ ...line, discount: 15, discountType: "percent" }], offers)[0].discount).toBe(15);
});
it("honours both date boundaries, cluster, validity and explicit exceptions", () => {
  for (const [day, cluster] of [["2026-11-30","west"], ["2026-12-11","west"], ["2026-12-10","east"]]) {
    expect(itemSaleOffers([sale], day, cluster).size).toBe(0);
  }
  expect(itemSaleOffers([{ ...sale, active:false }, { ...sale, value:101 }], "2026-12-01", "west").size).toBe(0);
  const offers = itemSaleOffers([sale], "2026-12-01", "west");
  for (const patch of [{ qty:-1, credit:true }, { foc:true }, { priceOverridden:true }, { bookingId:"job" }]) {
    const excluded = { ...line, ...patch };
    expect(priceItemSales([excluded], offers)).toEqual([excluded]);
  }
});

it("uses the actual paid unit price when returning or collecting discounted goods", () => {
  const [sold] = priceItemSales([line], itemSaleOffers([sale], "2026-12-01", "west"));
  for (const patch of [{ qty: -1, credit: true }, { bookingId: "job" }]) {
    const [settled] = priceItemSales([{ ...sold, ...patch }], new Map());
    expect(settled.price).toBe(6);
    expect(settled.promoId).toBe(sale.id);
    expect(settled).not.toHaveProperty("itemSaleBasePrice");
  }
});
