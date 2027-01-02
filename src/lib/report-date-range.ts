import { formatDateTime as posDisplayDateTime, posDayKey, inPosDayRange } from "@/lib/time-zone";

/** Shared date-range state helpers for every report page. */
export const isoDay = posDayKey;

export function defaultRange(days = 30) {
  const to = posDayKey();
  const from = new Date(`${to}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - Math.max(0, Math.trunc(days) - 1));
  return { from: from.toISOString().slice(0, 10), to };
}

export const inRange = inPosDayRange;

export const stamp = (iso: string) =>
  posDisplayDateTime(iso);
