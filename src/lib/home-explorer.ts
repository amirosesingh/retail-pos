import type { Sale, Store } from "@/core/types/pos-types";
import { canonicalBranchId } from "./branch-id";
import { posDayKey, posHour } from "./time-zone";
import {
  clusterLabel,
  wholeDays,
  windowBounds,
  type CollectedBill,
  type TradingWindow,
} from "./home-trading";
import type { ComparisonPoint, comparisonShopSeries, StoreHourRow } from "./shop-comparison";

export type Branch = ReturnType<typeof comparisonShopSeries>[number] & { groupId?: string };
export type Figures = { collected: number; bills: number; net: number; profit: number };
export type Reading = { label: string; values: Figures[] };
export type Bucket = "daily" | "monthly" | "hourly";
export type BillSelection = { ids: string[]; day?: string; hour?: number };
export type HomeReportOptions = {
  period: TradingWindow;
  stores: readonly Pick<Store, "id" | "groupId">[];
  receipts?: Sale[];
  loadReceipts?: () => void;
  receiptError?: string;
};
const empty = (): Figures => ({ collected: 0, bills: 0, net: 0, profit: 0 });
const cents = (value: number) => Math.round(value * 100) / 100;

export function totalFigures(rows: readonly Figures[]) {
  const result = empty();
  for (const value of rows) {
    result.collected += value.collected;
    result.bills += value.bills;
    result.net += value.net;
    result.profit += value.profit;
  }
  return {
    ...result,
    collected: cents(result.collected),
    net: cents(result.net),
    profit: cents(result.profit),
  };
}

// The authorized directory and confirmed, time-bounded report are the only inputs.
// Day keys are POS calendar dates. An hour means that hour across the selected dates.
export function homeReadings(options: {
  shown: Branch[];
  period: TradingWindow;
  grain: "daily" | "monthly";
  collections: readonly CollectedBill[];
  revenue: ComparisonPoint[];
  profit: ComparisonPoint[];
  hours?: readonly StoreHourRow[] | null;
  showProfit: boolean;
}) {
  const { shown, period, grain, revenue, profit, collections, hours, showProfit } = options;
  const index = new Map(shown.map((shop, i) => [shop.id, i]));
  const days = revenue.map((point, i) => ({
    label: point.label,
    values: shown.map((shop) => ({
      collected: 0,
      bills: 0,
      net: Number(point[shop.key] ?? 0),
      profit: showProfit ? Number(profit[i]?.[shop.key] ?? 0) : 0,
    })),
  }));
  const sameDate = period.from === period.to;
  const first = sameDate ? Number(period.start.slice(0, 2)) : 0;
  const last = sameDate ? Number(period.end.slice(0, 2)) : 23;
  const hourly = Array.from({ length: last - first + 1 }, (_, i) => ({
    label: String(i + first),
    values: shown.map(empty),
  }));
  const dates = new Map(days.map((row) => [row.label, row]));
  const bounds = wholeDays(period) ? null : windowBounds(period);
  for (const bill of collections) {
    if ("refunded" in bill && bill.refunded) continue;
    const i = index.get(canonicalBranchId("storeId" in bill ? bill.storeId : bill.store_id));
    if (i === undefined) continue;
    const time = "createdAt" in bill ? bill.createdAt : bill.created_at;
    if (bounds) {
      const timestamp = Date.parse(time);
      if (!Number.isFinite(timestamp) || timestamp < bounds.start || timestamp >= bounds.end)
        continue;
    }
    const date = posDayKey(time);
    if (date < period.from || date > period.to) continue;
    const day = dates.get(grain === "monthly" ? date.slice(0, 7) : date);
    const hour = hourly[posHour(time) - first];
    if (!day || !hour) continue;
    for (const point of [day, hour]) {
      const value = point.values[i]!;
      value.bills++;
      value.collected = cents(value.collected + bill.total);
    }
  }
  const verified = hourly.map(() => shown.map(() => 0));
  if (showProfit && hours)
    for (const row of hours) {
      const i = index.get(canonicalBranchId(row.store_id)),
        h = row.hour - first;
      if (i === undefined || !hourly[h]) continue;
      const value = hourly[h]!.values[i]!;
      value.net = cents(value.net + row.revenue);
      value.profit = cents(value.profit + row.profit);
      verified[h]![i]! += row.bills;
    }
  const hourCosts =
    showProfit &&
    !!hours &&
    hourly.every((point, h) =>
      point.values.every(
        (v, i) =>
          v.bills === verified[h]![i] && Number.isFinite(v.net) && Number.isFinite(v.profit),
      ),
    );
  const totals = shown.map((_, i) => totalFigures(days.map((day) => day.values[i]!)));
  return { days, hourly, totals, hourCosts };
}

export function shopGroups(shops: Branch[], byCluster: boolean) {
  const groups = new Map<string, { id: string; label: string; indices: number[]; color: string }>();
  shops.forEach((shop, i) => {
    const group = canonicalBranchId(shop.groupId);
    const combined = byCluster && !!group;
    const id = combined ? "group:" + group : "shop:" + shop.id;
    const name = combined ? clusterLabel(shop.groupId!, shop.name) : shop.name;
    if (!groups.has(id)) groups.set(id, { id, label: name, indices: [], color: shop.color });
    groups.get(id)!.indices.push(i);
  });
  return [...groups.values()];
}

export function scopeBills(sales: Sale[], selection: BillSelection) {
  const ids = new Set(selection.ids.map(canonicalBranchId));
  return sales.filter(
    (sale) =>
      !sale.refunded &&
      ids.has(canonicalBranchId(sale.storeId)) &&
      (!selection.day || posDayKey(sale.createdAt).startsWith(selection.day)),
  );
}
export function displayTick(label: string, bucket: Bucket) {
  if (bucket === "hourly") {
    const h = Number(label);
    return (h % 12 || 12) + (h < 12 ? "am" : "pm");
  }
  return new Date(label + (bucket === "monthly" ? "-01" : "") + "T00:00:00Z").toLocaleDateString(
    "en-GB",
    {
      timeZone: "UTC",
      month: "short",
      ...(bucket === "monthly" ? { year: "2-digit" } : { day: "numeric" }),
    },
  );
}
