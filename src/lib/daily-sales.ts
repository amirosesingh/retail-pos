import type { Sale, Shift } from "@/core/types/pos-types";
import { sameBranchId } from "./branch-id";
import { recordId, uniqueSales } from "./sale-identity";
import { salesReconciliation } from "./sales-reconciliation";
import { posDayKey } from "./time-zone";

type Day = { day: string; sales: Sale[]; shifts: Shift[] };

export function priorDay(day: string) {
  const since = Date.parse(day + "T12:00:00Z");
  return Number.isFinite(since) ? new Date(since - 86400000).toISOString().slice(0, 10) : "";
}

/** A sale belongs to its local receipt day, regardless of when its shift opened.
 * A linked shift can appear on two days. Each day's breakdown uses only its own bills. */
export function dailySales(sales: Sale[], shifts: Shift[], branch: string, from: string, to: string, zone: string) {
  const days = new Map<string, Day>();
  const bucket = (day: string) => {
    let entry = days.get(day);
    if (!entry) {
      entry = { day, sales: [], shifts: [] };
      days.set(day, entry);
    }
    return entry;
  };
  const linked = new Map<string, Shift>();
  const within = (day: string) => !!day && day >= from && day <= to;
  for (const shift of shifts) {
    if (shift.id && sameBranchId(shift.storeId, branch)) linked.set(recordId(shift.id), shift);
  }
  for (const shift of linked.values()) {
    const day = posDayKey(shift.openedAt, zone);
    if (within(day)) bucket(day).shifts.push(shift);
    if (shift.closedAt) {
      const end = posDayKey(shift.closedAt, zone);
      if (day !== end && within(end)) bucket(end).shifts.push(shift);
    }
  }
  for (const sale of uniqueSales(sales.filter(row => sameBranchId(row.storeId, branch)))) {
    const day = posDayKey(sale.createdAt, zone);
    if (within(day)) bucket(day).sales.push(sale);
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day)).map(entry => {
    const groups = new Map<string, { shift?: Shift; sales: Sale[] }>();
    for (const shift of entry.shifts) groups.set(recordId(shift.id), { shift, sales: [] });
    for (const sale of entry.sales) {
      const shift = sale.shiftId && linked.get(recordId(sale.shiftId));
      const id = shift ? recordId(shift.id) : "";
      const group = groups.get(id) ?? { shift: shift || undefined, sales: [] as Sale[] };
      group.sales.push(sale);
      groups.set(id, group);
    }
    return { day: entry.day, sales: entry.sales, totals: salesReconciliation(entry.sales),
      shifts: [...groups.values()].map(group => ({ shift: group.shift, totals: salesReconciliation(group.sales) })),
    };
  });
}
