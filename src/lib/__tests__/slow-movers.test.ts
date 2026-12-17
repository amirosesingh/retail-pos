import { expect, it } from "vitest";
import { slowMovers } from "../slow-movers";

const shop = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const sku = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const item = (id: string, qty: number) => ({
  id, name: id, archived: true, stockByStore: {[shop.toUpperCase()]: qty, elsewhere: 5},
});
const noSales = ({id}: {id: string}, onHand: number) => ({id, onHand, daysCover: 0});
const catalogue = [item("a",0), item("b",-2), item("c",2), item("c",2), item(sku,4)];

it("includes unsold stock once, excludes zero and negative stock, and scopes UUIDs", () => {
  expect(slowMovers([], catalogue, [shop, shop.toUpperCase()], noSales)).toEqual([
    {id:sku, onHand:4, daysCover:0}, {id:"c", onHand:2, daysCover:0},
  ]);
  expect(slowMovers([], catalogue, [], noSales)).toEqual([]);
  expect(slowMovers([], catalogue, ["another"], noSales)).toEqual([]);
});
it("combines the selected branches only and preserves the existing strict cover threshold", () => {
  const sold = [
    {id:sku.toUpperCase(), onHand:4, daysCover:60}, {id:"c", onHand:2, daysCover:60.1},
    {id:"z", onHand:0, daysCover:80},
  ];
  expect(slowMovers(sold, catalogue, [shop], noSales)).toEqual([sold[1]]);
  expect(slowMovers([], catalogue, [shop,"elsewhere"], noSales).map(row=>row.onHand)).toEqual([9,7,5,3]);
  expect(sold.map(row=>row.daysCover)).toEqual([60,60.1,80]);
});
