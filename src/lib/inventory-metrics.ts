import type { Product } from "@/core/types/pos-types";
import { canonicalBranchId, canonicalStockMap } from "./branch-id";
import { emptyUnitCostSettings, totalUnitCost, type TotalUnitCostSettings } from "./total-unit-cost";

export const isLowStock = (quantity: number, reorderLevel: number): boolean =>
  quantity > 0 && quantity <= reorderLevel;

/** Legacy empty costs normalize to zero; zero-cost items require review, not automatic edits. */
export const needsCostReview = (cost: number): boolean => !Number.isFinite(cost) || cost <= 0;

export const productMargin = (price: number, cost: number): number | null =>
  price > 0 && Number.isFinite(price) && !needsCostReview(cost) ? ((price - cost) / price) * 100 : null;

/** Preserve the sign of small margins that would otherwise display as 0%. */
export function displayedInventoryMargin(percent: number) {
  return Math.abs(percent) < 1 ? Number(percent.toPrecision(2)) : Math.round(percent);
}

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

/** Share one normalized stock lookup across all three Inventory overview
 * calculations. Branch low stock includes globally archived products. */
export function inventoryOverviewMetrics(
  products: readonly Product[], branchId: string, showValue: boolean,
  rules: TotalUnitCostSettings = emptyUnitCostSettings,
) {
  const id = canonicalBranchId(branchId);
  const tally = inventoryTally("active");
  let lowStockCount = 0;
  let totalUnitCostValue: number | null = showValue ? 0 : null;
  for (const product of products) {
    const quantity = canonicalStockMap(product.stockByStore)[id] ?? 0;
    if (isLowStock(quantity, product.reorderLevel)) lowStockCount++;
    if (product.archived) continue;
    tally.add(product, quantity);
    if (totalUnitCostValue !== null && quantity !== 0) {
      const cost = totalUnitCost(product.cost, product.id, rules);
      totalUnitCostValue = cost === null ? null : totalUnitCostValue + quantity * cost;
    }
  }
  return { metrics: tally.finish(), lowStockCount, totalUnitCostValue };
}

export function inventoryMetrics(
  products: readonly Product[], branchId: string, scope: "active" | "home" = "active",
): InventoryMetrics {
  const id = canonicalBranchId(branchId);
  const tally = inventoryTally(scope);
  for (const product of products) {
    if (product.archived && scope !== "home") continue;
    tally.add(product, canonicalStockMap(product.stockByStore)[id] ?? 0);
  }
  return tally.finish();
}

/** One stock-map normalization per product for this render. Never share
 * quantities across snapshots or skip per-location catalogue checks. */
export function homeShopMetrics(
  products: readonly Product[], stores: readonly { id: string }[], stockStoreIds: ReadonlySet<string>,
  visibleAt: (product: Product, storeId: string) => boolean,
): Map<string, InventoryMetrics> {
  const shops = new Map<string, { storeId: string; tally: ReturnType<typeof inventoryTally> }>();
  for (const store of stores) {
    const id = canonicalBranchId(store.id);
    if (stockStoreIds.has(id) && !shops.has(id)) shops.set(id, { storeId: store.id, tally: inventoryTally("home") });
  }
  if (!shops.size) return new Map();
  for (const product of products) {
    let stock: Record<string, number> | undefined;
    for (const [id, shop] of shops) {
      if (!visibleAt(product, shop.storeId)) continue;
      stock ??= canonicalStockMap(product.stockByStore);
      shop.tally.add(product, stock[id] ?? 0);
    }
  }
  return new Map(Array.from(shops, ([id, shop]) => [id, shop.tally.finish()]));
}

function inventoryTally(scope: "active" | "home") {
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

  function add(product: Product, quantity: number) {
    metrics.products++;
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
  function finish() {
    metrics.categories = categories.size;
    metrics.potentialProfit = metrics.retailValue - metrics.costValue;
    return metrics;
  }
  return { add, finish };
}
