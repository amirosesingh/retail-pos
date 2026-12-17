import type { Shift } from "@/core/types/pos-types";
import { sameBranchId } from "./branch-id";
import { recordId } from "./sale-identity";
import { posDayKey } from "./time-zone";

export type ReconciliationAccess = {
  history: boolean;
  expected: boolean;
  counted: boolean;
  variance: boolean;
  hidden: readonly string[];
};
export const mayReconcile = (access: ReconciliationAccess) =>
  access.history && access.expected && access.counted && access.variance &&
  !access.hidden.some(name => ["Opened", "Status", "Closed", "Float", "Closing float", "Over / short"].includes(name));

function cents(value?: number | null) {
  if (value == null || !Number.isFinite(value)) return null;
  const result = Math.round(value * 100);
  return Number.isSafeInteger(result) && Math.abs(result - value * 100) < 1e-5 ? result : null;
}

function tender(label: string, expected?: number | null, counted?: number | null, saved?: number | null) {
  const target = cents(expected);
  const actual = cents(counted);
  const difference = target === null || actual === null || !Number.isSafeInteger(actual - target) ? null : actual - target;
  const conflict = saved != null && difference != null && difference !== cents(saved);
  return { label, target, actual, difference, conflict };
}

function closing(shift: Shift) {
  if (!shift.closedAt || !Number.isFinite(Date.parse(shift.closedAt)) || shift.status === "OPEN" ||
      (shift.state && shift.state !== "CLOSED") || Date.parse(shift.closedAt) < Date.parse(shift.openedAt)) return null;
  const entries = [
    tender("Cash", shift.expectedCash, shift.finalCountedCash ?? shift.countedCash, shift.varianceCash),
    tender("Card", shift.expectedCard, shift.countedCard, shift.varianceCard),
    tender("Digital", shift.expectedDigital, shift.countedDigital, shift.varianceDigital),
  ];
  const incomplete = entries.some(row => row.difference === null);
  const mismatch = entries.some(row => row.conflict || (row.difference !== null && row.difference !== 0)) ||
    (!incomplete && shift.varianceTotal != null && cents(shift.varianceTotal) !== 0);
  return { shift, entries, incomplete, mismatch };
}

/** Group saved closes using the same opening date as Shift history. Never net away an exception. */
export function reconcileShifts(shifts: readonly Shift[], branch: string, zone: string) {
  type Closed = NonNullable<ReturnType<typeof closing>>;
  const days = new Map<string, Closed[]>();
  const seen = new Set<string>();
  let pending = 0;
  let conflicts = 0;
  for (const shift of shifts) {
    if (!branch.trim() || !sameBranchId(shift.storeId, branch)) continue;
    if (!shift.id?.trim() || !Number.isFinite(Date.parse(shift.openedAt)) || seen.has(recordId(shift.id))) {
      conflicts++;
      continue;
    }
    seen.add(recordId(shift.id));
    const row = closing(shift);
    if (!row) { pending++; continue; }
    const key = posDayKey(shift.openedAt, zone);
    if (!days.has(key)) days.set(key, []);
    days.get(key)!.push(row);
  }
  const dates = [...days.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([day, rows]) => {
    const totals = rows[0]!.entries.map(({ label }, index) => {
      const entries = rows.map(row => row.entries[index]!);
      const sum = (key: "target" | "actual" | "difference") => {
        const value = entries.reduce((acc, e) => acc + (e[key] ?? NaN), 0);
        return Number.isSafeInteger(value) ? value : null;
      };
      return { label, target: sum("target"), actual: sum("actual"), difference: sum("difference"),
        conflict: entries.some(e => e.conflict) };
    });
    return { day, rows, totals, review: rows.filter(row => row.mismatch).length,
      incomplete: rows.filter(row => row.incomplete).length, unavailable: totals.some(row => row.difference === null) };
  });
  return { pending, conflicts, dates: conflicts ? [] : dates };
}
