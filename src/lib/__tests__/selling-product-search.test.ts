import { describe, expect, it } from "vitest";
import type { Product } from "@/core/types/pos-types";
import { createSellingLookup, searchSellingProducts, sellingCodeMatches } from "@/lib/register/product-search";

const product = (id: string, extras: Partial<Product> = {}): Product => ({
  id, name: "Shuttle", sku: `SKU-${id}`, barcode: `BAR-${id}`, category: "Sport",
  price: 10, cost: 5, stockByStore: {}, reorderLevel: 0, taxRate: 0, ...extras,
});
const barcode = "552533608-5B2500053000174";
describe("selling product lookup", () => {
  it("keeps duplicate scans explicit and resets the lookup when branch, alias or archive policy changes", () => {
    const a = product("alpha", { barcode, barcodes: [barcode], name: "Blue" });
    const b = product("beta", { sku: barcode, name: "Blue bag" });
    const old = product("archive", { barcode, archived: true });
    const lookup = createSellingLookup([b, old, a]);
    expect(lookup.search("blue")).toEqual([a, b]);
    expect(lookup.search("sport", "category")).toEqual([b, a]);
    expect(lookup.search("sport", "name")).toEqual([]);
    expect(lookup.search("blue")).toEqual([a, b]);
    expect(lookup.scan(barcode)).toEqual([b, a]);
    lookup.scan(barcode).pop();
    expect(lookup.scan(barcode)).toEqual([b, a]);
    expect(createSellingLookup([old], true).scan(barcode)).toEqual([old]);
    expect(createSellingLookup([old]).scan(barcode)).toEqual([]);
    expect(createSellingLookup([{ ...a, barcode: "000001", barcodes: [] }]).scan(barcode)).toEqual([]);
  });
  it("searches beyond both former result limits and ranks an exact code first", () => {
    const catalogue = Array.from({length: 150}, (_, i) => product(String(i), {name: `Shuttle ${barcode} ${i}`}));
    const target = product("target", {barcode}); catalogue.push(target);
    expect(searchSellingProducts(catalogue, barcode)).toHaveLength(151);
    expect(searchSellingProducts(catalogue, barcode)[0]).toBe(target);
    expect(sellingCodeMatches(catalogue, ` ${barcode.toLowerCase()} `)).toEqual([target]);
    expect(sellingCodeMatches(catalogue, "5B2500053000174")).toEqual([]);
  });
  it("finds variants, aliases, labels and groups in the same catalogue as inventory", () => {
    const target = product("a", {barcodes: ["ALIAS"], group: "Rackets", variants: [{code: barcode, label: "Blue grip"}]});
    for (const query of ["alias", "blue grip", "rackets", "Shuttle"]) expect(searchSellingProducts([target], query)).toEqual([target]);
    expect(searchSellingProducts([target], barcode, "barcode")).toEqual([target]);
    expect(searchSellingProducts([target], "rackets", "name")).toEqual([]);
  });
  it("finds an imported product name containing a line break without changing exact scans", () => {
    const target = product("line-break", {name: "Women's\n Slipper", barcode: "AB  12"});
    expect(searchSellingProducts([target], "Women's Slipper")).toEqual([target]);
    expect(sellingCodeMatches([target], "AB 12")).toEqual([]);
    expect(sellingCodeMatches([target], "AB  12")).toEqual([target]);
  });
  it("returns every duplicate owner for explicit selection and excludes archived products", () => {
    const a = product("a", {barcode}); const b = product("b", {sku: barcode});
    const archived = product("old", {barcode, archived: true});
    expect(sellingCodeMatches([archived, a, b], barcode)).toEqual([a, b]);
    expect(searchSellingProducts([archived, a, b], "")).toEqual([a, b]);
  });
});

it("includes zero-stock automatic archives only when explicitly enabled for selling", () => {
  const zero = product("zero", { archived: true, stockByStore: { branch: 0 } });
  const stocked = product("manual", { archived: true, stockByStore: { branch: 2 } });
  expect(searchSellingProducts([zero, stocked], "", "all", true)).toEqual([zero]);
  expect(searchSellingProducts([zero], "", "all", false)).toEqual([]);
  expect(sellingCodeMatches([zero], zero.barcode, true)).toEqual([zero]);
  expect(sellingCodeMatches([zero], zero.barcode, false)).toEqual([]);
  expect(zero.archived).toBe(true);
});
