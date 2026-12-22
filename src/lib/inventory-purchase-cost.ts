import type { Product } from "@/core/types/pos-types";
import type { CommitTarget } from "@/core/api/pos-db";
import type { SyncOp } from "./sync-outbox";
import { needsCostReview } from "./inventory-metrics";

export type CostMode = "below" | "of" | "amount";
export type CostChange = Pick<Product, "id" | "cost" | "price"> & { next: number };
export type CostProgress = Record<CommitTarget, number>;

// Integer decimal arithmetic. Round just once, half up, at the final cent.
export function percentageCost(price: number, percent: string, mode: CostMode): number | null {
  if (mode === "amount") {
    if (!/^\d{1,9}(?:[.,]\d{1,2})?$/.test(percent.trim())) return null;
    const amount = Number(percent.trim().replace(",", "."));
    return amount > 0 ? amount : null;
  }
  const input = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(percent.trim());
  if (!input || !Number.isFinite(price) || price <= 0) return null;
  const points = Number(input[1]) * 100 + Number((input[2] ?? "").padEnd(2, "0"));
  const factor = mode === "below" ? 10000 - points : points;
  if (factor <= 0 || factor > 10000) return null;
  const [whole, fraction = ""] = String(price).split(".");
  if (!/^\d+$/.test(whole + fraction)) return null;
  const denominator = BigInt(100) * BigInt(10) ** BigInt(fraction.length);
  const cents = Number((BigInt(whole + fraction) * BigInt(factor) + denominator / BigInt(2)) / denominator);
  return Number.isSafeInteger(cents) && cents > 0 ? cents / 100 : null;
}

export function previewCost(product: Product, mode: CostMode, percent: string, replace: boolean, historical = false) {
  if (!replace && !needsCostReview(product.cost)) return { status: "Protected" } as const;
  if (!Number.isFinite(product.cost)) return { status: "Check cost" } as const;
  const next = percentageCost(product.price, percent, mode);
  if (next === null) return { status: mode === "amount" ? "Check amount" : product.price > 0 ? "Check %" : "Check price" } as const;
  if (!historical && next === product.cost) return { status: "Unchanged" } as const;
  const { id, price, cost } = product;
  return { status: "Ready", change: { id, price, cost, next } } as const;
}

export function purchaseCostOp(change: CostChange, current: Product | undefined): SyncOp {
  const { id, price, cost, next } = change;
  if (!current || !id || current.id !== id || current.cost !== cost || current.price !== price)
    throw new Error("The product or price changed. Reopen the preview before continuing.");
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(cost) || next === cost ||
      !Number.isFinite(next) || next <= 0 || next !== Math.round(next * 100) / 100)
    throw new Error("Check the purchase cost before continuing.");
  return { kind: "update", table: "products", match: { id, cost_price: cost },
    values: { cost_price: next }, requireMatch: true };
}

// One durable operation per product. A failed or uncertain row must not
// trigger a replay of earlier rows or submit the rest without a fresh review.
export async function applyCostChanges(
  changes: CostChange[], save: (change: CostChange) => Promise<CommitTarget>,
  progress: (counts: CostProgress) => void,
) {
  if (!changes.length || new Set(changes.map(c => c.id)).size !== changes.length)
    throw new Error("Select distinct products to update.");
  const counts: CostProgress = { cloud: 0, local: 0, offline: 0 };
  for (const change of changes) {
    const target = await save(change);
    counts[target]++;
    progress({ ...counts });
    if (target === "offline") break;
  }
  return counts;
}
