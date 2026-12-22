import { describe, expect, it, vi } from "vitest";
import type { Product } from "@/core/types/pos-types";
import {
  allFields,
  allowedSearch,
  compileInventorySearch,
  emptySearch,
  changeCondition,
  type Comparison,
  type Condition,
  type SearchState,
} from "../inventory-search";

const product = {
  id: "1",
  name: "Tempo Road",
  category: "Shoes",
  subCategory: "Running",
  sku: "SH-002",
  barcode: "0000932",
  barcodes: ["ALT-20"],
  variants: [{ label: "Blue", code: "001234" }],
  price: 32,
  cost: 9.25,
  group: "Outdoor",
  ecomVisible: true,
} as Product;
const ctx = {
  storeCode: "NS",
  quantity: () => -2,
  sources: () => ({ quantity: 7, names: ["West"] }),
  settings: {
    defaultRule: { amount: 0, percent: 0 },
    overrides: { "1": { amount: 0.75, percent: 0 } },
  },
};
const labels = [
  "Product",
  "SKU",
  "Category",
  "Sub-category",
  "Barcode",
  "Price",
  "Purchase Cost",
  "Total Unit Cost",
  "Stock · NS",
  "Other stores",
  "Profit / unit",
  "Margin",
];
const q = (value = "", op: Comparison = "contains", end = ""): Condition => ({ value, op, end });
function build(terms: SearchState["terms"], mode: SearchState["mode"] = "all", fields = labels) {
  return compileInventorySearch({ mode, terms }, fields, ctx);
}

describe("Inventory direct search", () => {
  it("matches all named conditions on the same product and uses the effective price", () => {
    const terms = {
      Product: q("tempo"),
      Category: q("Shoes", "exact"),
      "Sub-category": q("runn", "starts"),
      "Total Unit Cost": q("9.99", "between", "10.00"),
      Price: q("20", "eq"),
      "Profit / unit": q("10", "eq"),
      Margin: q("50", "eq"),
    };
    expect(build(terms).matches(product, 20)).toBe(true);
    expect(build(terms).matches(product, 32)).toBe(false);
    expect(build(terms, "any").matches(product, 32)).toBe(true);
    expect(build({ Product: q("Shoes") }).matches(product, 20)).toBe(false);
  });
  it("preserves compound names, displayed money, percentages and available status labels", () => {
    for (const query of ["Tempo Road 0000932", "50%", "$9.25", "Negative stock", "Custom"]) {
      expect(build({ [allFields]: q(query) }).matches(product, 20)).toBe(true);
    }
    expect(
      build({ [allFields]: q("Tempo Road 0000932") }, "all", ["Product", "SKU"]).matches(
        product,
        20,
      ),
    ).toBe(false);
    expect(
      build({ Price: q("$20.00", "auto"), Margin: q("50%", "auto") }).matches(product, 20),
    ).toBe(true);
  });
  it("keeps leading zeroes, aliases and variant codes searchable separately from SKU", () => {
    for (const code of ["0000932", "ALT-20", "001234"])
      expect(build({ Barcode: q(code, "exact") }).matches(product, 20)).toBe(true);
    expect(build({ Barcode: q("932", "exact") }).matches(product, 20)).toBe(false);
    expect(build({ SKU: q("002", "ends") }).matches(product, 20)).toBe(true);
    expect(build({ Barcode: q("alt", "excludes") }).matches(product, 20)).toBe(false);
    expect(build({ [allFields]: q("00020") }).matches(product, 20)).toBe(false);
  });
  it("uses only authorized columns even with a saved search or global search", () => {
    const restricted = ["Product", "Price"];
    for (const value of ["9.25", "0000932", "SH-002", "Outdoor", "ALT-20", "001234"])
      expect(build({ [allFields]: q(value) }, "all", restricted).matches(product, 20)).toBe(false);
    const search = allowedSearch(
      { mode: "any", terms: { Product: q("other"), "Purchase Cost": q("9.25", "eq") } },
      restricted,
    );
    expect(Object.keys(search.terms)).toEqual(["Product"]);
    expect(compileInventorySearch(search, restricted, ctx).matches(product, 20)).toBe(false);
  });
  it("distinguishes empty margin, zero cost, custom pricing and negative stock", () => {
    expect(
      build({ "Purchase Cost": q("", "zero"), Margin: q("", "empty") }).matches(
        { ...product, cost: 0 },
        20,
      ),
    ).toBe(true);
    expect(build({ Margin: q("", "zero") }).matches({ ...product, cost: 0 }, 20)).toBe(false);
    expect(
      build({
        "Stock · NS": q("", "negative"),
        "Total Unit Cost": q("custom", "auto"),
        "Other stores": q("west", "auto"),
      }).matches(product, 20),
    ).toBe(true);
    expect(
      build({ "Other stores": q("6", "gt"), "Stock · NS": q("-1", "lt") }).matches(product, 20),
    ).toBe(true);
  });
  it("finds sub-percent losses without classifying them as zero margin", () => {
    const loss = build({ Margin: q("", "negative") });
    expect(loss.matches(product, 9.99)).toBe(true);
    expect(loss.matches(product, 10)).toBe(false);
    expect(loss.matches({ ...product, cost: 0 }, 1)).toBe(false);
    expect(build({ Margin: q("", "zero") }).matches(product, 9.99)).toBe(false);
    expect(build({ Margin: q("-0.1%", "auto") }).matches(product, 9.99)).toBe(true);
  });
  it("keeps invalid, incomplete and reversed ranges from silently widening results", () => {
    for (const bad of [
      q("5", "between", "1"),
      q("2", "between"),
      q("2abc", "eq"),
      q("1e3", "lt"),
    ]) {
      const result = build({ Price: bad, Product: q("tempo") }, "any");
      expect(result.error).toBeTruthy();
      expect(result.matches(product, 20)).toBe(false);
    }
  });
  it("crosses archive views for product identifiers and branch quantities only within scope", () => {
    for (const field of ["Product", "SKU", "Barcode", allFields])
      expect(build({ [field]: q("x") }).crossesViews).toBe(true);
    expect(build({ "Stock · NS": q("0", "auto") }).crossesViews).toBe(true);
    expect(build({ "Stock · NS": q("negative", "auto") }).crossesViews).toBe(false);
    expect(
      build({ "Stock · XX": q("0", "auto"), "Other stores": q("0", "eq"), Category: q("Shoes") })
        .crossesViews,
    ).toBe(false);
  });
  it("can remove an individual criterion without reading unrelated branches", () => {
    const sources = vi.fn(ctx.sources);
    const both = changeCondition(
      changeCondition(emptySearch(), "Product", q("tempo")),
      "Other stores",
      q("West", "auto"),
    );
    const search = compileInventorySearch(changeCondition(both, "Other stores", null), labels, {
      ...ctx,
      sources,
    });
    expect(search.matches(product, 20)).toBe(true);
    expect(sources).not.toHaveBeenCalled();
    expect(Object.keys(both.terms)).toHaveLength(2);
  });
});
