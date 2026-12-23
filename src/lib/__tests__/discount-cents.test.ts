import { describe, expect, it } from "vitest";
import { lineDiscountTotal, lineUnitDiscount, type CartLine } from "@/core/types/pos-types";
import { cartTotals } from "../pos-store";
import { itemSalePrice } from "../item-sales";
import { clearanceBreaches } from "../../../electron/shared/clearance-approval.mjs";

const item: CartLine = {productId:"p",name:"Test",price:20.15,qty:1,discountType:"percent",discount:50,taxRate:0};
describe("checkout rounds the discount once in decimal cents", () => {
  it("matches half-up discount amounts across 10,000 cent prices", () => {
    const mismatches = [];
    for (let cents=1; cents<=10000; cents++) {
      const actual = lineDiscountTotal({...item,price:cents / 100});
      if (actual !== Math.round(cents / 2) / 100) mismatches.push(cents);
    }
    expect(mismatches).toHaveLength(0);
  });
  it("matches the unit, bill, register, fixed price and credit", () => {
    expect(lineUnitDiscount(item)).toBe(10.08);
    expect(itemSalePrice(item.price,50)).toBe(10.07);
    expect(cartTotals([item],0,"amount")).toMatchObject({discount:10.08,total:10.07});
    expect(cartTotals([{...item,discount:0}],50,"percent")).toMatchObject({discount:10.08,total:10.07});
    expect(cartTotals([{...item,qty:-1}],0,"amount")).toMatchObject({discount:-10.08,total:-10.07});
  });
  it("rounds after coupons and quantities, without moving values below a tie up", () => {
    expect(lineDiscountTotal({...item,price:21.15,couponDiscount:1})).toBe(11.08);
    expect(lineDiscountTotal({...item,qty:2})).toBe(20.15);
    expect(lineDiscountTotal({...item,qty:3})).toBe(30.23);
    expect(lineDiscountTotal({...item,price:20.14999999})).toBe(10.07);
    expect(lineDiscountTotal({...item,price:1,discount:12.5})).toBe(.13);
  });
  it("permits the advertised clearance cent but holds the next cent", () => {
    const check = (unitPrice:number) => clearanceBreaches({lines:[{unitPrice,sku:"p",qty:1,lineTotal:unitPrice}],subtotal:unitPrice,discount:0},
      [{index:0,sku:"p",base:20.15,limit:50,campaign:"c",revision:"1"}]);
    expect(check(10.07)).toEqual([]);
    expect(check(10.06)).toHaveLength(1);
  });
});
