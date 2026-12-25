import { r2, type Sale } from "@/core/types/pos-types";
import { canonicalBranchId } from "./branch-id";
import type { dailySales } from "./daily-sales";
import { prepareSalesView } from "./filtered-sales";
import { hiddenAtSale, type VisibilityRules } from "./report-visibility";

export const dailyViews = { all: "All sales", visible: "Exclude hidden", hidden: "Hidden only" };
export type DailyView = keyof typeof dailyViews;
type Day = ReturnType<typeof dailySales>[number];
type Lines = ReturnType<typeof prepareSalesView>[number]["lines"];
export type DailyBill = { sale: Sale; amount: number; lines?: Lines };
type Totals = { before: number; excluded: number; amount: number; count: number; units: number };
export type SelectedDay = {
  day: string;
  totals: Day["totals"];
  shown: Totals;
  bills: DailyBill[];
  shifts: { shift: Day["shifts"][number]["shift"]; count: number; amount: number }[];
};

const empty = (): Totals => ({ before: 0, excluded: 0, amount: 0, count: 0, units: 0 });

/** Never construct a replacement receipt. Original bills remain the sole source for
 * receipt inspection. A mixed bill contributes once to each view it participates in. */
export function dailySelection(days: Day[], mode: DailyView, rules?: VisibilityRules) {
  if (mode !== "all" && !rules) return null;
  const total = empty();
  const result: SelectedDay[] = [];
  for (const day of days) {
    const shown = empty();
    shown.before = day.totals.collected;
    const bills: DailyBill[] = [];
    if (mode === "all") {
      for (const sale of day.sales) bills.push({ sale, amount: sale.total });
      shown.count = day.totals.bills;
      shown.amount = shown.before;
    } else {
      for (const { sale, lines, valid } of prepareSalesView(day.sales)) {
        const hidden = rules?.get(canonicalBranchId(sale.storeId));
        const at = Date.parse(sale.createdAt);
        if (!valid || !hidden || !Number.isFinite(at)) return null;
        const selected = lines.filter(({ product }) => hiddenAtSale(hidden, product, at) === (mode === "hidden"));
        if (!selected.length) continue;
        const amount = selected.reduce((sum, entry) => sum + entry.amount, 0) / 100;
        bills.push({ sale, amount, lines: selected });
        shown.count++;
        shown.amount = r2(shown.amount + amount);
        for (const { line } of selected) shown.units += line.qty;
      }
    }
    shown.excluded = r2(shown.before - shown.amount);
    const bySale = new Map(mode === "all" ? [] : bills.map((b) => [b.sale, b.amount] as const));
    const shifts = day.shifts.map(({ shift, sales, totals }) => {
      if (mode === "all") return { shift, count: totals.bills, amount: totals.collected };
      let count = 0,
        amount = 0;
      for (const sale of sales) {
        const value = bySale.get(sale);
        if (value === undefined) continue;
        count++;
        amount = r2(amount + value);
      }
      return { shift, count, amount };
    });
    result.push({ day: day.day, totals: day.totals, shown, bills, shifts });
    total.amount = r2(total.amount + shown.amount);
    total.before = r2(total.before + shown.before);
    total.units += shown.units;
    total.count += shown.count;
  }
  total.excluded = r2(total.before - total.amount);
  return { days: result, total };
}

/** Delay item allocation for the unfiltered report until someone asks for it.
 * Incomplete history must not interfere with the original daily totals. */
export function soldProducts(days: SelectedDay[]) {
  const products = new Map<
    string,
    { product: string; name: string; units: number; amount: number }
  >();
  for (const day of days) {
    for (const { sale, lines } of day.bills) {
      if (sale.refunded) continue;
      const full = lines ? undefined : prepareSalesView([sale])[0];
      const items = lines ?? (full?.valid ? full.lines : undefined);
      if (!items) return null;
      for (const { product, line, amount } of items) {
        const row = products.get(product) ?? { product, name: line.name, units: 0, amount: 0 };
        row.units += line.qty;
        row.amount = r2(row.amount + amount / 100);
        products.set(product, row);
      }
    }
  }
  return [...products.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}
