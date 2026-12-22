import { profitOf, profitRevenue } from "@/core/pricing/profit";
import { r2, type Product, type Sale } from "@/core/types/pos-types";
import { totalUnitCost, type TotalUnitCostSettings } from "./total-unit-cost";

export type ProfitBasis = "purchase" | "total";
export const DEFAULT_PROFIT_BASIS: ProfitBasis = "total";
export type CostedBills = ReadonlyMap<Sale, Sale>;

type InitialCost = NonNullable<Product["initialPurchaseCost"]>;
export function firstCosts(products: readonly Product[] | null | undefined) {
  const evidence = new Map<string, InitialCost>();
  // A summary can load before its authorized catalogue. Withhold supplements until evidence arrives.
  if (!products) return evidence;
  for (const product of products) {
    const first = product.initialPurchaseCost;
    if (first && (first.periods?.length || (first.cost && first.cost > 0 && Number.isFinite(first.cost)))) evidence.set(product.id, first);
  }
  return evidence;
}

// Report-only projection, keyed by the exact source object. Never use the
// projected lines to print, persist, synchronize or correct a receipt.
export function profitReport(
  sales: readonly Sale[], basis: ProfitBasis, rules?: TotalUnitCostSettings,
  evidence?: ReadonlyMap<string, InitialCost>,
) {
  const costed = new Map<Sale, Sale>();
  const corrected = new Set<string>();
  const supplemented = new Set<string>();
  let count = 0, revenue = 0;
  for (const sale of sales) {
    if (sale.refunded) continue;
    count++;
    revenue += profitRevenue(sale);
    if (!sale.lines.length) continue;
    const lines = [];
    let filled = false, revised = false;
    for (const line of sale.lines) {
      if (!Number.isFinite(line.qty)) break;
      let purchase = line.cost;
      // Explicit, newest-first branch decisions are report-only. The automatic
      // first-cost fallback still never replaces a positive captured price.
      if (!line.variantCode) {
        const first = evidence?.get(line.productId);
        const at = Date.parse(sale.createdAt);
        const period = first?.periods?.find(p => p.branch === sale.storeId &&
          at >= Date.parse(p.from) && at < Date.parse(p.until));
        if (period) {
          purchase = period.cost;
          revised = true;
        } else if ((purchase == null || purchase === 0) && first?.from && first.until &&
            at >= Date.parse(first.from) && at < Date.parse(first.until)) {
          purchase = first.cost;
          filled = true;
        }
      }
      if (purchase == null || !Number.isFinite(purchase) || purchase <= 0) break;
      if (basis === "total" && !line.productId) break;
      const cost = basis === "purchase" ? purchase : totalUnitCost(purchase, line.productId, rules);
      if (cost === null || !Number.isFinite(cost) || cost <= 0) break;
      lines.push(cost === line.cost ? line : { ...line, cost });
    }
    if (lines.length !== sale.lines.length) continue;
    if (filled) supplemented.add(sale.id);
    if (revised) corrected.add(sale.id);
    costed.set(sale, basis === "purchase" && !filled && !revised ? sale : { ...sale, lines });
  }
  const eligible = [...costed.values()];
  return { count, included: eligible.length, revenue: r2(revenue), costed, eligible, supplemented, corrected,
    totals: profitOf(eligible) };
}

export type ProfitReport = ReturnType<typeof profitReport>;

// Revenue-only charts cover every sale. Only comparisons with profit and
// margin need the smaller set of bills with complete cost evidence.
export function chartShowsProfit(canViewCost: boolean, report?: Pick<ProfitReport, "included">) {
  return canViewCost && !!report && report.included > 0;
}

export function dashboardFinancials(report: ProfitReport, showProfit: boolean) {
  const { revenue, cogs, profit, marginPct } = report.totals;
  return showProfit
    ? { revenue, cost: cogs, profit, marginPct }
    : { revenue: report.revenue, cost: 0, profit: 0, marginPct: 0 };
}

// Keep the switch available even when neither basis can yet show profit.
export function hasHomeProfitCard(report: ProfitReport) {
  return report.revenue > 0 || report.totals.revenue > 0 || report.totals.profit >= 0.005;
}
