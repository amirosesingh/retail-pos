import type { Product, Promotion } from "@/core/types/pos-types";
import type { TotalUnitCostSettings } from "./total-unit-cost";
import { totalUnitCost } from "./total-unit-cost";
import { inventoryUnitMargin, needsCostReview } from "./inventory-metrics";
import { itemSalePrice, upToOffer } from "./item-sales";
import { unitProfit } from "./inventory-excel";

export const rangeLabels = {
  quantity: "Stock quantity",
  price: "Selling price",
  cost: "Purchase cost",
  margin: "Margin %",
  profit: "Profit / unit",
};
export type RangeKey = keyof typeof rangeLabels;
export const rangeKeys = Object.keys(rangeLabels) as RangeKey[];
export type InventoryFilters = {
  categories: string[];
  groups: string[];
  subs: string[];
  sku: string;
  stock: "all" | "in" | "low" | "out" | "negative";
  promotion: "any" | "sale" | "fixed" | "clearance" | "regular";
  review: false | "cost" | "negativeMargin";
  location: string;
  bounds: Record<RangeKey, [string, string]>;
};
export const defaultFilters = (): InventoryFilters => ({
  categories: [],
  groups: [],
  subs: [],
  sku: "",
  stock: "all",
  promotion: "any",
  review: false,
  location: "",
  bounds: {
    quantity: ["", ""],
    price: ["", ""],
    cost: ["", ""],
    margin: ["", ""],
    profit: ["", ""],
  },
});
export function inRange([lo, hi]: [string, string], value: number | null) {
  if (!lo && !hi) return true;
  return (
    value !== null &&
    Number.isFinite(value) &&
    (!lo || value >= Number(lo)) &&
    (!hi || value <= Number(hi))
  );
}
export const stockOptions = {
  all: "Any stock",
  in: "In stock",
  low: "Low stock",
  out: "Out of stock",
  negative: "Negative stock",
};
export const promoOptions = {
  any: "Any promotion",
  sale: "On sale",
  fixed: "Fixed discount",
  clearance: "Up to / clearance",
  regular: "Regular price",
};
export function matchesOffer(choice: InventoryFilters["promotion"], offer: Promotion | undefined) {
  switch (choice) {
    case "any":
      return true;
    case "sale":
      return !!offer;
    case "regular":
      return !offer;
    case "fixed":
      return !!offer && !upToOffer(offer);
    case "clearance":
      return !!offer && !!upToOffer(offer);
  }
}

/** Only guaranteed discounts change the catalogue price before checkout. */
export function inventorySellingPrice(product: Product, offer?: Promotion) {
  return offer && !upToOffer(offer) ? itemSalePrice(product.price, offer.value!) : product.price;
}

export function inventoryReviewCounts(
  products: readonly Product[], offers: ReadonlyMap<string, Promotion>,
  settings: TotalUnitCostSettings | undefined, canReviewMargins: boolean,
) {
  let costReviewCount = 0, negativeMarginCount = 0;
  for (const product of products) {
    if (needsCostReview(product.cost)) {
      costReviewCount++;
    } else if (canReviewMargins) {
      const price = inventorySellingPrice(product, offers.get(product.id));
      const margin = inventoryUnitMargin(product, settings, price);
      if (margin !== null && margin < 0) negativeMarginCount++;
    }
  }
  return { costReviewCount, negativeMarginCount };
}

export type InventorySort = { label: string; direction: "asc" | "desc" };
type SortContext = {
  settings?: TotalUnitCostSettings;
  offers: ReadonlyMap<string, Promotion>;
  quantity: (p: Product) => number;
  other: (p: Product) => number;
};
export function sortInventory(rows: Product[], sort: InventorySort | null, context: SortContext) {
  if (!sort) return rows;
  const { settings, offers, quantity, other } = context;
  const key = (p: Product) => {
    switch (sort.label) {
      case "Product":
        return p.name;
      case "SKU":
        return p.sku;
      case "Barcode":
        return p.barcode;
      case "Category":
        return p.category;
      case "Sub-category":
        return p.subCategory ?? "";
      case "Purchase Cost":
        return p.cost;
      case "Total Unit Cost":
        return totalUnitCost(p.cost, p.id, settings);
      case "Other stores":
        return other(p);
      case "On web":
        return Number(!!p.ecomVisible);
    }
    if (sort.label.startsWith("Stock ·")) return quantity(p);
    const price = inventorySellingPrice(p, offers.get(p.id));
    if (sort.label === "Margin") return inventoryUnitMargin(p, settings, price);
    if (sort.label === "Profit / unit") return unitProfit(p, price, settings);
    return price;
  };
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const sign = sort.direction === "asc" ? 1 : -1;
  return rows
    .map((p) => ({ p, v: key(p) }))
    .sort(({ v: a }, { v: b }) => {
      if (a == null || b == null) return Number(a == null) - Number(b == null);
      return (
        sign *
        (typeof a === "number" && typeof b === "number"
          ? a - b
          : collator.compare(String(a), String(b)))
      );
    })
    .map((row) => row.p);
}

export function filterChips(f: InventoryFilters, locations: { id: string; name: string }[]) {
  const chips: { label: string; clear: InventoryFilters }[] = [];
  for (const key of ["categories", "groups", "subs"] as const) {
    for (const value of f[key])
      chips.push({ label: value, clear: { ...f, [key]: f[key].filter((v) => v !== value) } });
  }
  if (f.stock !== "all")
    chips.push({ label: stockOptions[f.stock], clear: { ...f, stock: "all" } });
  if (f.promotion !== "any")
    chips.push({ label: promoOptions[f.promotion], clear: { ...f, promotion: "any" } });
  if (f.location)
    chips.push({
      label: locations.find((s) => s.id === f.location)?.name ?? "Available elsewhere",
      clear: { ...f, location: "" },
    });
  if (f.sku) chips.push({ label: `Code · ${f.sku}`, clear: { ...f, sku: "" } });
  if (f.review) chips.push({
    label: f.review === "negativeMargin" ? "Negative margins" : "Review costs",
    clear: { ...f, review: false },
  });
  for (const key of rangeKeys) {
    const [lo, hi] = f.bounds[key];
    if (lo || hi)
      chips.push({
        label: `${rangeLabels[key]} · ${lo || "…"} – ${hi || "…"}`,
        clear: { ...f, bounds: { ...f.bounds, [key]: ["", ""] } },
      });
  }
  return chips;
}
