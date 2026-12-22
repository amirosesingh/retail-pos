import { describe, it, expect } from "vitest";
import type { Product, Promotion } from "@/core/types/pos-types";
import { defaultFilters, filterChips, inRange, inventoryReviewCounts, matchesOffer, sortInventory } from "../inventory-filters";
import { inventoryDefaultHidden, visibleInventoryColumns } from "../inventory-excel";

const item = (id: string, price: number, cost = 10) =>
  ({
    id,
    name: "Runner " + id,
    barcode: id,
    category: "Sports",
    reorderLevel: 2,
    taxRate: 0,
    price,
    cost,
    sku: "SKU" + id,
    stockByStore: { shop: 1 },
  }) as Product;
const fixed = { value: 50 } as Promotion;
const discretionary = { value: 50, saleCampaign: { mode: "item_limits" } } as Promotion;
const options = {
  offers: new Map([
    ["28", fixed],
    ["27", discretionary],
  ]),
  quantity: (p: Product) => -Number(p.id),
  other: (p: Product) => Number(p.id),
};

describe("Inventory workspace", () => {
  it("uses the demo defaults only for an unconfigured view and respects hidden columns", () => {
    const view = {
      showMoney: true,
      canEcom: true,
      rules: {},
      staffId: "id",
      role: "admin",
      personalHidden: inventoryDefaultHidden,
    };
    expect(visibleInventoryColumns(view)).toEqual([
      "Product",
      "SKU",
      "Barcode",
      "Total Unit Cost",
      "Price",
      "Margin",
      "Profit / unit",
      "Stock ·",
      "Other stores",
    ]);
    expect(visibleInventoryColumns({ ...view, personalHidden: [] })).toHaveLength(13);
    expect(
      visibleInventoryColumns({
        ...view,
        showMoney: false,
        canEcom: false,
        personalHidden: [],
        rules: { "table:routes/inventory#1:11": ["all"] },
      }),
    ).toEqual([
      "Product",
      "Barcode",
      "Category",
      "Sub-category",
      "Price",
      "Stock ·",
      "Other stores",
    ]);
  });
  it("orders across page boundaries and preserves catalogue order for reset", () => {
    const items = Array.from({ length: 29 }, (_, i) => item(String(i), 100 + i));
    const first = (label: string, direction: "asc" | "desc" = "asc") =>
      sortInventory(items, { label, direction }, options)[0]?.id;
    expect(first("Price")).toBe("28");
    expect(first("Price", "desc")).toBe("27");
    expect(first("Stock · N")).toBe("28");
    expect(first("Other stores")).toBe("0");
    expect(first("SKU", "desc")).toBe("28");
    expect(first("Product", "desc")).toBe("28");
    expect(sortInventory(items, null, options)).toBe(items);
    expect(items[0]?.id).toBe("0");
  });
  it("sorts real losses and leaves unknown margins last in either direction", () => {
    const items = [item("1", 50, 0), item("2", 4), item("3", 100)];
    for (const label of ["Margin", "Profit / unit"]) {
      expect(sortInventory(items, { label, direction: "asc" }, options).map((p) => p.id)).toEqual([
        "2",
        "3",
        "1",
      ]);
      expect(sortInventory(items, { label, direction: "desc" }, options).map((p) => p.id)).toEqual([
        "3",
        "2",
        "1",
      ]);
    }
  });
  it("keeps zero, negative stock and decimals distinct from missing costs", () => {
    expect(inRange(["", "0"], -0.25)).toBe(true);
    expect(inRange(["0", "0"], 0)).toBe(true);
    expect(inRange(["0", "0"], null)).toBe(false);
    expect(inRange(["3.92", "4.00"], 3.919)).toBe(false);
    expect(inRange(["3.92", "4.00"], 4)).toBe(true);
    expect(inRange(defaultFilters().bounds.cost, null)).toBe(true);
  });
  it("counts missing costs and negative unit margins separately across the branch catalogue", () => {
    const products = [
      item("missing", 50, 0), item("invalid", 50, NaN), item("no-price", 0),
      item("28", 20), // 50% fixed price, below 11 including charges
      item("27", 20), // optional 50% discount, still listed at 20
      item("even", 11), item("loss", 10.99),
      { ...item("archived", 30), archived: true, stockByStore: { shop: 0 } },
      { ...item("negative-stock", 40), stockByStore: { shop: -2 } },
    ];
    const settings = {
      defaultRule: { percent: 10, amount: 0 },
      overrides: { archived: { percent: 0, amount: 21 } },
    };
    expect(inventoryReviewCounts(products, options.offers, settings, true)).toEqual({
      costReviewCount: 2, negativeMarginCount: 3,
    });
    expect(inventoryReviewCounts(products, options.offers, settings, false)).toEqual({
      costReviewCount: 2, negativeMarginCount: 0,
    });
    expect(inventoryReviewCounts(products, new Map(), undefined, true).negativeMarginCount).toBe(0);
  });
  it("clears a negative margin review without removing a category filter", () => {
    const filters = { ...defaultFilters(), categories: ["Sports"] };
    const chips = filterChips({ ...filters, review: "negativeMargin" }, []);
    expect(chips.find(chip => chip.label === "Negative margins")?.clear).toEqual(filters);
    expect(chips.some(chip => chip.label === "Review costs")).toBe(false);
  });
  it("separates guaranteed prices from discretionary limits", () => {
    expect(matchesOffer("fixed", fixed)).toBe(true);
    expect(matchesOffer("fixed", discretionary)).toBe(false);
    expect(matchesOffer("clearance", discretionary)).toBe(true);
    expect(matchesOffer("regular", undefined)).toBe(true);
    expect(matchesOffer("sale", undefined)).toBe(false);
  });
});
