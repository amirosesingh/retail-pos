import type { Product } from "@/core/types/pos-types";
import { canonicalBranchId, canonicalStockMap } from "./branch-id";
import { recordId } from "./sale-identity";

export const SLOW_COVER_DAYS = 60;
export const SLOW_PERIODS = [60, 90, 180, 365] as const;

type CatalogueItem = Pick<Product, "id" | "name" | "stockByStore">;
type Movement = { id: string; daysCover: number; onHand: number };

/** Use the same net branch quantities as the stock report, including archived stock. */
export function slowMovers<T extends Movement>(
  sold: readonly T[], catalogue: readonly CatalogueItem[], branchIds: readonly string[],
  unsold: (product: CatalogueItem, onHand: number) => T,
) {
  const branches = new Set(branchIds.map(canonicalBranchId).filter(Boolean));
  if (!branches.size) return [];
  const seen = new Set(sold.map(row => recordId(row.id)));
  const rows: T[] = [];
  for (const product of catalogue) {
    const key = recordId(product.id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    let onHand = 0;
    for (const [branch, qty] of Object.entries(canonicalStockMap(product.stockByStore))) {
      if (branches.has(branch)) onHand += qty;
    }
    if (onHand > 0) rows.push(unsold(product, onHand));
  }
  rows.sort((a, b) => b.onHand - a.onHand);
  const covered = sold.filter(row => row.onHand > 0 && row.daysCover > SLOW_COVER_DAYS);
  return rows.concat(covered.sort((a, b) => b.daysCover - a.daysCover));
}
