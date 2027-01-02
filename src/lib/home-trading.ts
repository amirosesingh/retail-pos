import type { Sale, Store } from "@/core/types/pos-types";
import { canonicalBranchId } from "./branch-id";
import { posDayKey, posHour, posDateTimeToIso, shiftCalendarDay } from "./time-zone";
import type { BillRow, StoreDayRow } from "./analytics-board";

// Display policy for Home summary cards only. Reports and receipts retain signed amounts.
export const positiveHomeAmount = (value: number) => Number.isFinite(value) && value >= 0.005;

export type CollectedBill =
  | Pick<BillRow, "store_id" | "created_at" | "total">
  | Pick<Sale, "storeId" | "createdAt" | "total" | "refunded">;
export function collectionDays(bills: readonly CollectedBill[]) {
  const days = new Map<string, StoreDayRow>();
  for (const b of bills) {
    if ("refunded" in b && b.refunded) continue;
    const store_id = canonicalBranchId("storeId" in b ? b.storeId : b.store_id);
    const sale_day = posDayKey("createdAt" in b ? b.createdAt : b.created_at);
    const key = JSON.stringify([store_id, sale_day]);
    const day = days.get(key) ?? {
      store_id,
      sale_day,
      sale_month: sale_day.slice(0, 7),
      revenue: 0,
      bills: 0,
      profit: 0,
      cost: 0,
      units: 0,
      discount: 0,
      foc_value: 0,
    };
    day.revenue = Math.round((day.revenue + b.total) * 100) / 100;
    day.bills++;
    days.set(key, day);
  }
  return [...days.values()];
}

export type TradingWindow = { from: string; to: string; start: string; end: string };
export function fullDays(from: string, to: string): TradingWindow {
  return { from, to, start: "00:00", end: "23:59" };
}
const display = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
export function periodLabel(p: TradingWindow) {
  if (wholeDays(p))
    return p.from === p.to ? display(p.from) : display(p.from) + " – " + display(p.to);
  return (
    display(p.from) + " " + p.start + " – " + (p.from === p.to ? "" : display(p.to) + " ") + p.end
  );
}
export function wholeDays(range: TradingWindow) {
  return range.start === "00:00" && range.end === "23:59";
}
export function windowBounds(range: TradingWindow) {
  const start = Date.parse(posDateTimeToIso(range.from + "T" + range.start));
  const end = Date.parse(posDateTimeToIso(range.to + "T" + range.end)) + 60000;
  if (end <= start) throw new Error("Choose an end time at or after the start.");
  return { start, end };
}
export function monthStart(day: string, delta = 0) {
  const d = new Date(day.slice(0, 7) + "-01T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + delta);
  return d.toISOString().slice(0, 10);
}
/** Home defaults follow the POS trading day, including month and year rollover. */
export function monthToDate(today: string): TradingWindow {
  return fullDays(monthStart(today), today);
}
/** Monthly graph history is separate from summary filters. The default is the
 * current month plus up to twelve preceding calendar months; an explicit date
 * filter is never widened, and a longer selected range is bounded to 13 months. */
export function monthlyGraphWindow(period: TradingWindow, expandDefault: boolean): TradingWindow {
  const floor = monthStart(period.to, -12);
  const from = expandDefault ? floor : period.from < floor ? floor : period.from;
  return { from, to: period.to, start: from === period.from ? period.start : "00:00", end: period.end };
}

/** Only after completeness is confirmed: trim leading no-trading months in the
 * default history. Keep internal zero months, and keep at least the final month. */
export function monthlyGraphDisplayWindow(period: TradingWindow, days: readonly string[], trimLeading: boolean): TradingWindow {
  if (!trimLeading) return period;
  const first = days.filter(day => day >= period.from && day <= period.to).sort()[0];
  const from = monthStart(first ?? period.to);
  return { ...period, from: from < period.from ? period.from : from };
}

export function periodOptions(today: string) {
  const quarter = (Number(today.slice(5, 7)) - 1) % 3;
  const yesterday = shiftCalendarDay(today, -1);
  return [
    { label: "Today", value: fullDays(today, today) },
    { label: "Yesterday", value: fullDays(yesterday, yesterday) },
    ...[7, 14, 15, 20, 30, 90].map((n) => ({
      label: n + " days",
      value: fullDays(shiftCalendarDay(today, 1 - n), today),
    })),
    { label: "This month", value: monthToDate(today) },
    {
      label: "Last month",
      value: fullDays(monthStart(today, -1), shiftCalendarDay(monthStart(today), -1)),
    },
    ...[1, 2, 3, 6].map((n) => {
      const first = monthStart(today, -n);
      const last = shiftCalendarDay(monthStart(today, 1 - n), -1);
      const day = first.slice(0, 8) + today.slice(8);
      return {
        label: n + (n === 1 ? " month" : " months"),
        value: fullDays(shiftCalendarDay(day > last ? last : day, 1), today),
      };
    }),
    { label: "This quarter", value: fullDays(monthStart(today, -quarter), today) },
    {
      label: "Last quarter",
      value: fullDays(
        monthStart(today, -quarter - 3),
        shiftCalendarDay(monthStart(today, -quarter), -1),
      ),
    },
  ];
}

/** Narrow the already-authorized directory. Empty manual selection resets the view. */
export function homeStores(stores: Store[], picked: readonly string[]) {
  if (!picked.length) return stores;
  const ids = new Set(picked.map(canonicalBranchId));
  return stores.filter((store) => ids.has(canonicalBranchId(store.id)));
}
// Stable, readable fallback for a cluster identifier when its display name
// isn't available from the authorized report directory.
export function clusterLabel(groupId: string, firstShop: string) {
  return /^[a-f\d]{8}-[a-f\d-]{27}$/i.test(groupId)
    ? "Cluster · " + firstShop
    : "Cluster " + groupId;
}
export function storeGroups(stores: Store[]) {
  const groups = new Map<string, Store[]>();
  for (const store of stores) {
    const id = canonicalBranchId(store.groupId);
    if (!id) continue;
    const group = groups.get(id) ?? [];
    group.push(store);
    groups.set(id, group);
  }
  return Array.from(groups, ([id, list]) => ({
    id,
    stores: list,
    label: clusterLabel(
      list[0]!.groupId!,
      [...list].sort((a, b) => canonicalBranchId(a.id).localeCompare(canonicalBranchId(b.id)))[0]!
        .name,
    ),
  }));
}

export function receiptsForHours(sales: readonly Sale[], hours: readonly number[]) {
  const selected = new Set(hours);
  return sales.filter(
    (sale) => !sale.refunded && (!selected.size || selected.has(posHour(sale.createdAt))),
  );
}
export function withinPeriod(sales: Sale[], period: TradingWindow) {
  if (wholeDays(period)) return sales;
  const { start, end } = windowBounds(period);
  return sales.filter((sale) => {
    const time = Date.parse(sale.createdAt);
    return time >= start && time < end;
  });
}
