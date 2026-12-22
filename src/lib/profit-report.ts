import { profitOf, profitRevenue } from "@/core/pricing/profit";
import { r2, type Sale } from "@/core/types/pos-types";
import { totalUnitCost, type TotalUnitCostSettings } from "./total-unit-cost";

export type ProfitBasis = "purchase" | "total";
export const DEFAULT_PROFIT_BASIS: ProfitBasis = "total";
export type CostedBills = ReadonlyMap<Sale, Sale>;

// Report-only projection, keyed by the exact source object. Never use the
// projected lines to print, persist, synchronize or correct a receipt.
export function profitReport(
  sales: readonly Sale[], basis: ProfitBasis, rules?: TotalUnitCostSettings,
) {
  const costed = new Map<Sale, Sale>();
  let count = 0, revenue = 0;
  for (const sale of sales) {
    if (sale.refunded) continue;
    count++;
    revenue += profitRevenue(sale);
    if (!sale.lines.length) continue;
    const lines = [];
    for (const line of sale.lines) {
      if (!Number.isFinite(line.qty)) break;
      const purchase = line.cost;
      if (purchase == null || !Number.isFinite(purchase) || purchase <= 0) break;
      if (basis === "total" && !line.productId) break;
      const cost = basis === "purchase" ? purchase : totalUnitCost(purchase, line.productId, rules);
      if (cost === null || !Number.isFinite(cost) || cost <= 0) break;
      lines.push(cost === line.cost ? line : { ...line, cost });
    }
    if (lines.length !== sale.lines.length) continue;
    costed.set(sale, basis === "purchase" ? sale : { ...sale, lines });
  }
  const eligible = [...costed.values()];
  return { count, included: eligible.length, revenue: r2(revenue), costed, eligible,
    totals: profitOf(eligible) };
}

export type ProfitReport = ReturnType<typeof profitReport>;
