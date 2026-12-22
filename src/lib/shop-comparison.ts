import type { CostedBills } from "./profit-report";
import type { Product, Sale, Store } from "@/core/types/pos-types";
import { indexProducts, lineCost, profitOf, profitRevenue } from "@/core/pricing/profit";
import type { StoreDayRow } from "./analytics-board";
import { canonicalBranchId } from "./branch-id";
import { posDayKey, posHour, shiftCalendarDay } from "./time-zone";

export type ComparisonShop = Pick<Store, "id" | "name">;
export type ComparisonPoint = { label: string; [key: string]: string | number };

/** Keep each shop's receipt order and the original rounding in profitOf. */
export function comparisonFinancials(stores: readonly ComparisonShop[], sales: readonly Sale[], products: readonly Product[]) {
  const groups = new Map<string, Sale[]>();
  for (const sale of sales) {
    const key = canonicalBranchId(sale.storeId);
    const group = groups.get(key);
    if (group) group.push(sale);
    else groups.set(key, [sale]);
  }
  const lookup = indexProducts(sales.length ? products : []);
  return stores.map(({ id, name }) => {
    const totals = profitOf(groups.get(canonicalBranchId(id)) ?? [], lookup);
    return { id, name, revenue: totals.revenue, cost: totals.cogs, profit: totals.profit, marginPct: totals.marginPct };
  });
}

/** Use the full authorized directory, never a filtered/ranked chart slice. */
export function comparisonShopSeries(directory: readonly ComparisonShop[]) {
  const shops = [...new Map(directory.map(shop => [canonicalBranchId(shop.id), shop])).entries()]
    .filter(([id]) => id).sort(([a], [b]) => a.localeCompare(b));
  const names = new Map<string, number>();
  for (const [, shop] of shops) names.set(shop.name, (names.get(shop.name) ?? 0) + 1);
  // Allocate the full authorized directory before filtering. Twelve categorical
  // hue families avoid adjacent hash shades; larger directories retain all
  // series and use labels/dashes. Membership changes can change assignments.
  const hues = [255, 45, 135, 315, 195, 15, 105, 285, 165, 345, 75, 225];
  const color = (index: number) => {
    // Interleave successive sets between the original hues so bars stay distinct too.
    const group = Math.floor(index / hues.length);
    const hue = hues[index % hues.length]! + (360 / hues.length) * group / (group + 1);
    return `oklch(var(--analytics-category-lightness) 0.18 ${hue})`;
  };
  const dash = (index: number) => index < hues.length ? undefined : ["8 3", "2 3", "8 3 2 3", "14 3"][(Math.floor(index / hues.length) - 1) % 4];
  return shops.map(([id, shop], index) => ({ id,
    name: (names.get(shop.name) ?? 0) > 1 ? `${shop.name} · ${id}` : shop.name,
    key: `shop${index}`, color: color(index), profitColor: color(index + (shops.length % hues.length || 1)),
    revenueDash: dash(index), profitDash: dash(index + shops.length),
  }));
}

export type StoreHourRow = { store_id: string; hour: number; bills: number; coveredRevenue?: number; revenue: number; cost: number; profit: number };
export type FinancialShopRow = { id: string; name: string; revenue: number; cost: number; profit: number; marginPct: number };

/** Bill headers prove hourly transaction counts only, never their cost/profit. */
export function comparisonHeaderHours(bills: readonly { store_id: string | null; created_at: string }[]): StoreHourRow[] {
  const hours = new Map<string, StoreHourRow>();
  for (const bill of bills) {
    const store = canonicalBranchId(bill.store_id), hour = posHour(bill.created_at);
    if (!store || !Number.isInteger(hour) || hour < 0 || hour > 23) continue;
    const key = JSON.stringify([store, hour]);
    const row = hours.get(key) ?? { store_id: store, hour, bills: 0, revenue: 0, cost: 0, profit: 0 };
    row.bills++; hours.set(key, row);
  }
  return [...hours.values()];
}

/** The existing receipt/captured-cost formulas, grouped only by actual trading hour. */
export function comparisonSalesHours(sales: readonly Sale[], products: Product[], costed?: CostedBills): StoreHourRow[] {
  const lookup = indexProducts(products), hours = new Map<string, StoreHourRow>();
  for (const sale of sales) {
    if (sale.refunded) continue;
    const hour = posHour(sale.createdAt), store = canonicalBranchId(sale.storeId);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !store) continue;
    const key = JSON.stringify([store, hour]);
    const row = hours.get(key) ?? { store_id: store, hour, bills: 0, revenue: 0, cost: 0, profit: 0 };
    row.bills++; row.revenue += profitRevenue(sale);
    const priced = costed ? costed.get(sale) : sale;
    if (costed) row.coveredRevenue = (row.coveredRevenue ?? 0) + (priced ? profitRevenue(priced) : 0);
    if (priced) row.cost += priced.lines.reduce((sum, line) => sum + lineCost(line, lookup), 0);
    hours.set(key, row);
  }
  return [...hours.values()].map(row => ({ ...row, revenue: Number(row.revenue.toFixed(2)),
    cost: Number(row.cost.toFixed(2)), profit: Number(((row.coveredRevenue ?? row.revenue) - row.cost).toFixed(2)) }));
}

/** Never derive hourly cost from daily values or expose an unselected shop. */
export function comparisonHourPoints(rows: readonly StoreHourRow[], series: ReturnType<typeof comparisonShopSeries>,
  selectedIds: readonly string[], metric: "bills" | "profit") {
  const selected = new Set(selectedIds.map(canonicalBranchId));
  const shown = series.filter(shop => selected.has(shop.id));
  const keys = new Map(shown.map(shop => [shop.id, shop.key]));
  const result: ComparisonPoint[] = Array.from({ length: 24 }, (_, hour) => ({ label: `${hour}:00`,
    ...Object.fromEntries(shown.map(shop => [shop.key, 0])) }));
  for (const row of rows) {
    const key = keys.get(canonicalBranchId(row.store_id));
    if (!key || !Number.isInteger(row.hour) || row.hour < 0 || row.hour > 23) continue;
    const value = metric === "bills" ? row.bills : (row.coveredRevenue ?? row.revenue) - row.cost;
    if (Number.isFinite(value)) result[row.hour]![key] = Number(result[row.hour]![key] ?? 0) + value;
  }
  return result.map(point => Object.fromEntries(Object.entries(point).map(([key, value]) =>
    [key, typeof value === "number" ? Number(value.toFixed(2)) : value])) as ComparisonPoint);
}

/** Calendar arithmetic uses the existing business-date helper, including DST boundaries. */
export function chartRangePreset(today: string, preset: "today" | "7" | "15" | "20" | "30" | "month") {
  return { from: preset === "month" ? `${today.slice(0, 7)}-01`
    : preset === "today" ? today : shiftCalendarDay(today, 1 - Number(preset)), to: today };
}

/** Long ranges aggregate instead of dropping history or rendering thousands of points. */
export function comparisonGrain(rows: readonly StoreDayRow[], requested: "daily" | "monthly", range?: { from: string; to: string }) {
  if (requested === "monthly") return requested;
  if (range && Date.parse(range.to) - Date.parse(range.from) > 730 * 86_400_000) return "monthly";
  const days = new Set<string>();
  for (const row of rows) { days.add(row.sale_day); if (days.size > 731) return "monthly"; }
  return requested;
}

/** Existing bill profit calculation, grouped without changing refund/discount rules. */
export function comparisonSalesDays(sales: readonly Sale[], products: Product[], costed?: CostedBills): StoreDayRow[] {
  const lookup = indexProducts(products), days = new Map<string, StoreDayRow>();
  for (const sale of sales) {
    if (sale.refunded) continue;
    const day = posDayKey(sale.createdAt), store = canonicalBranchId(sale.storeId), key = JSON.stringify([day, store]);
    const row = days.get(key) ?? { sale_day: day, sale_month: day.slice(0, 7), store_id: store,
      bills: 0, revenue: 0, cost: 0, profit: 0, discount: 0, foc_value: 0, units: 0 };
    row.bills++; row.revenue += profitRevenue(sale);
    const priced = costed ? costed.get(sale) : sale;
    if (costed) row.coveredRevenue = (row.coveredRevenue ?? 0) + (priced ? profitRevenue(priced) : 0);
    if (priced) row.cost += priced.lines.reduce((sum, line) => sum + lineCost(line, lookup), 0);
    days.set(key, row);
  }
  return [...days.values()].map(row => ({ ...row, revenue: Number(row.revenue.toFixed(2)),
    cost: Number(row.cost.toFixed(2)), profit: Number(((row.coveredRevenue ?? row.revenue) - row.cost).toFixed(2)) }));
}

/** Aggregate only allowed shop IDs; missing days are zero, never hidden shops. */
export function comparisonPoints(rows: readonly StoreDayRow[], series: ReturnType<typeof comparisonShopSeries>,
  selectedIds: readonly string[], metric: "revenue" | "profit", grain: "daily" | "monthly", range?: { from: string; to: string }) {
  const selected = new Set(selectedIds.map(canonicalBranchId));
  const allowed = series.filter(shop => selected.has(shop.id));
  const byId = new Map(allowed.map(shop => [shop.id, shop.key]));
  const buckets = new Map<string, ComparisonPoint>();
  // This helper is called only with a confirmed complete range. Empty trading
  // days are real zeros; an unconfirmed/incomplete report never reaches it.
  if (allowed.length && range && /^\d{4}-\d{2}-\d{2}$/.test(range.from) && /^\d{4}-\d{2}-\d{2}$/.test(range.to) && range.from <= range.to) {
    let label = grain === "daily" ? range.from : range.from.slice(0, 7);
    const end = grain === "daily" ? range.to : range.to.slice(0, 7);
    const limit = grain === "daily" ? 731 : 2400;
    for (let index = 0; label <= end && index < limit; index++) {
      buckets.set(label, { label, ...Object.fromEntries(allowed.map(shop => [shop.key, 0])) });
      if (grain === "daily") label = shiftCalendarDay(label, 1);
      else { const [year, month] = label.split("-").map(Number); label = month === 12 ? `${year! + 1}-01` : `${year}-${String(month! + 1).padStart(2, "0")}`; }
    }
  }
  for (const row of rows) {
    if (range && (row.sale_day < range.from || row.sale_day > range.to)) continue;
    const key = byId.get(canonicalBranchId(row.store_id));
    if (!key) continue;
    const label = grain === "daily" ? row.sale_day : row.sale_month;
    const point = buckets.get(label) ?? { label, ...Object.fromEntries(allowed.map(shop => [shop.key, 0])) };
    const value = metric === "revenue" ? row.revenue : (row.coveredRevenue ?? row.revenue) - row.cost;
    if (Number.isFinite(value)) point[key] = Number(point[key] ?? 0) + value;
    buckets.set(label, point);
  }
  return [...buckets.values()].sort((a, b) => a.label.localeCompare(b.label)).map(point =>
    Object.fromEntries(Object.entries(point).map(([key, value]) => [key,
      typeof value === "number" ? Number(value.toFixed(2)) : value])) as ComparisonPoint);
}
