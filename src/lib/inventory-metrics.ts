import type { Product } from "@/core/types/pos-types";
import { canonicalBranchId, canonicalStockMap } from "./branch-id";
import { emptyUnitCostSettings, totalUnitCost, type TotalUnitCostSettings } from "./total-unit-cost";

export const isLowStock = (quantity: number, reorderLevel: number): boolean =>
  quantity > 0 && quantity <= reorderLevel;

/** Legacy empty costs normalize to zero; zero-cost items require review, not automatic edits. */
export const needsCostReview = (cost: number): boolean => !Number.isFinite(cost) || cost <= 0;

export const productMargin = (price: number, cost: number): number | null =>
  price > 0 && Number.isFinite(price) && !needsCostReview(cost) ? ((price - cost) / price) * 100 : null;

/** Catalog margin includes the configured per-unit charges and overhead. */
export const inventoryUnitMargin = (product: Product, settings: TotalUnitCostSettings = emptyUnitCostSettings, sellingPrice = product.price): number | null => {
  if (needsCostReview(product.cost)) return null;
  const cost = totalUnitCost(product.cost, product.id, settings);
  return cost === null ? null : productMargin(sellingPrice, cost);
};

export type InventoryMetrics = {
  products: number;
  categories: number;
  units: number;
  lowStock: number;
  outOfStock: number;
  negativeStock: number;
  costValue: number;
  retailValue: number;
  potentialProfit: number;
  /** Home counts the whole scoped catalogue. Money retains the active product basis. */
  archived?: { products: number; units: number; lowStock: number; outOfStock: number; negativeStock: number };
};

/** The value is unavailable if even one stocked product lacks a valid cost rule. */
export function onHandUnitCost(
  products: readonly Product[], branchId: string, rules: TotalUnitCostSettings = emptyUnitCostSettings,
): number | null {
  const branch = canonicalBranchId(branchId);
  let value = 0;
  for (const product of products) {
    if (product.archived) continue;
    const quantity = canonicalStockMap(product.stockByStore)[branch] ?? 0;
    if (!quantity) continue;
    const cost = totalUnitCost(product.cost, product.id, rules);
    if (cost === null) return null;
    value += quantity * cost;
  }
  return value;
}

export function inventoryMetrics(
  products: readonly Product[], branchId: string, scope: "active" | "home" = "active",
): InventoryMetrics {
  const id = canonicalBranchId(branchId);
  const archived = scope === "home"
    ? { products: 0, units: 0, lowStock: 0, outOfStock: 0, negativeStock: 0 }
    : undefined;
  const categories = new Set<string>();
  const metrics: InventoryMetrics = {
    products: 0,
    ...(archived && { archived }),
    categories: 0,
    units: 0,
    lowStock: 0,
    outOfStock: 0,
    negativeStock: 0,
    costValue: 0,
    retailValue: 0,
    potentialProfit: 0,
  };

  for (const product of products) {
    if (product.archived && !archived) continue;
    metrics.products++;
    const quantity = canonicalStockMap(product.stockByStore)[id] ?? 0;
    if (product.category.trim()) categories.add(product.category.trim().toLowerCase());
    metrics.units += quantity;
    if (product.archived && archived) {
      archived.products++;
      archived.units += quantity;
      if (quantity < 0) archived.negativeStock++;
      if (quantity === 0) archived.outOfStock++;
      if (isLowStock(quantity, product.reorderLevel)) archived.lowStock++;
    } else {
      metrics.costValue += product.cost * quantity;
      metrics.retailValue += product.price * quantity;
    }
    if (quantity < 0) metrics.negativeStock += 1;
    if (quantity === 0) metrics.outOfStock += 1;
    if (isLowStock(quantity, product.reorderLevel)) metrics.lowStock += 1;
  }
  metrics.categories = categories.size;
  metrics.potentialProfit = metrics.retailValue - metrics.costValue;
  return metrics;
}
