import type { Product, Sale } from "@/core/types/pos-types";
import type { CostChange } from "./inventory-purchase-cost";
import { firstCosts, profitReport } from "./profit-report";
import type { TotalUnitCostSettings } from "./total-unit-cost";
import { effectiveTimeZone, posDateTimeToIso } from "./time-zone";

export type CostTiming = "default" | "now" | "first" | "custom";
export type CostWindow = {
  id: string; source: "now" | "missing" | "created" | "first" | "custom";
  firstBill?: string | null; lastBill?: string | null;
  from: string | null; until: string | null; bills: number; keepCurrent: boolean;
};
export type CostBatch = {
  operation: string;
  branch: string;
  request: { items: CostChange[]; staff: string; mode: CostTiming; at: string | null; zone: string };
  plan: CostWindow[];
};

export function costBatches(items: CostChange[], branch: string, staff: string, mode: CostTiming, input: string) {
  const at = mode === "custom" ? posDateTimeToIso(input) : null;
  if (at && Date.parse(at) > Date.now()) throw new Error("Choose a time up to now.");
  if (!staff || !branch || !items.length || new Set(items.map(c => c.id)).size !== items.length)
    throw new Error("Reopen Inventory and select distinct products.");
  const batches: CostBatch[] = [];
  for (let i = 0; i < items.length; i += 100) {
    batches.push({ operation: crypto.randomUUID(), branch, plan: [],
      request: { items: items.slice(i, i + 100), staff, mode, at, zone: effectiveTimeZone() } });
  }
  return batches;
}

// A refresh may already reflect our commit. Retry its original operation and
// preview so the server can return the saved receipt or revalidate it in full.
// Never allow a changed, unsent group to piggyback on that retry.
export function costGroupReady(batch: CostBatch, retry: string | undefined, selected: readonly Product[]) {
  if (retry === batch.operation) return true;
  const current = new Map(selected.map(item => [item.id, item]));
  return batch.request.items.every(item => {
    const product = current.get(item.id);
    return product?.price === item.price && product.cost === item.cost;
  });
}

export function previewProfit(batches: CostBatch[], products: Product[], sales: Sale[], rules?: TotalUnitCostSettings) {
  const before = firstCosts(products);
  const after = new Map(before);
  const windows = new Map<string, CostWindow>();
  const counts = new Map<string, number>();
  for (const { request, branch, plan } of batches) {
    const proposed = new Map(request.items.map(c => [c.id, c.next]));
    for (const row of plan) {
      if (!row.from || !row.bills) continue;
      windows.set(row.id, row);
      const cost = proposed.get(row.id)!;
      const from = row.from;
      const until = row.until ?? "9999-12-31T23:59:59Z";
      const old = before.get(row.id);
      after.set(row.id, row.source === "missing" ? { ...old, from, until, cost } :
        { ...old, periods: [{ branch, cost, from, until }, ...(old?.periods ?? [])] });
    }
  }
  const affected = sales.filter(s => {
    if (s.refunded || s.storeId !== batches[0]?.branch) return false;
    const at = Date.parse(s.createdAt);
    const matches = new Set<string>();
    for (const line of s.lines) {
      const row = !line.variantCode && windows.get(line.productId);
      if (row && at >= Date.parse(row.from!) && (!row.until || at < Date.parse(row.until))) matches.add(row.id);
    }
    for (const id of matches) counts.set(id, (counts.get(id) ?? 0) + 1);
    return matches.size > 0;
  });
  const complete = [...windows.values()].every(w => w.bills === counts.get(w.id));
  const totals = (basis: "purchase" | "total") => ({
    before: profitReport(affected, basis, rules, before),
    after: profitReport(affected, basis, rules, after),
  });
  return { complete, count: affected.length, purchase: totals("purchase"), total: totals("total") };
}
