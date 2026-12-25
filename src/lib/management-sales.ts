import { type Sale, r2 } from "@/core/types/pos-types";
import { canonicalBranchId } from "./branch-id";
import { dailySales } from "./daily-sales";
import { dailySelection, type DailyView } from "./daily-sales-visibility";
import { type TradingWindow, withinPeriod } from "./home-trading";
import { profitReport } from "./profit-report";
import type { VisibilityRules } from "./report-visibility";

/** Separate management breakdown. Only actual unmodified receipts leave this
 * function. A selected amount has no tender, payment or drawer equivalent. */
export function managementSales(
  sales: Sale[],
  branches: string[],
  period: TradingWindow,
  zone: string,
  mode: Exclude<DailyView, "all">,
  rules: VisibilityRules,
  pricing?: [
    basis: Parameters<typeof profitReport>[1],
    rules?: Parameters<typeof profitReport>[2],
    evidence?: Parameters<typeof profitReport>[3],
  ],
) {
  const scoped = new Map<string, Sale[]>();
  for (const b of branches) {
    const id = canonicalBranchId(b);
    if (!rules.has(id) || scoped.has(id)) return null;
    scoped.set(id, []);
  }
  for (const sale of withinPeriod(sales, period)) {
    const bucket = scoped.get(canonicalBranchId(sale.storeId));
    if (bucket) bucket.push(sale);
  }
  const rows = [];
  for (const [branch, receipts] of scoped) {
    const selected = dailySelection(
      dailySales(receipts, [], branch, period.from, period.to, zone),
      mode,
      rules,
    );
    if (!selected) return null;
    for (const day of selected.days) rows.push({ branch, day });
  }
  rows.sort((a, b) => b.day.day.localeCompare(a.day.day) || a.branch.localeCompare(b.branch));
  const summary = rows.reduce(
    (totals, { day: { shown } }) => ({
      amount: r2(totals.amount + shown.amount),
      before: r2(totals.before + shown.before),
      excluded: r2(totals.excluded + shown.excluded),
      count: totals.count + shown.count,
      units: totals.units + shown.units,
    }),
    { amount: 0, before: 0, excluded: 0, count: 0, units: 0 },
  );
  // The profit engine uses the original sale day, branch, quantity and cost evidence.
  // Use tax already allocated on the whole bill. Never re-distribute it after filtering.
  const profit = pricing
    ? profitReport(
        rows.flatMap(({ day }) =>
          day.bills.map(({ sale, lines, amount }) => ({
            ...sale,
            lines: lines!.map((l) => l.line),
            total: amount,
            tax: lines!.reduce((n, l) => n + l.tax, 0) / 100,
          })),
        ),
        ...pricing,
      )
    : null;
  return {
    rows,
    summary,
    profit: profit && {
      count: profit.count,
      included: profit.included,
      totals: profit.totals,
      supplemented: profit.supplemented,
      corrected: profit.corrected,
    },
  };
}
