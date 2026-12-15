import { posDayKey, reportScanStart, reportScanEnd, shiftCalendarDay, TIME_ZONES } from "./time-zone";

const dayMs = 86_400_000;

// Resolve each local midnight independently. A trading day may be 23 or 25 hours.
// Fall back for historical or unconfigured zones, skipped dates and ambiguous boundaries.
function midnight(day: string, zone: string, fmt: Intl.DateTimeFormat): number | null {
  const utc = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(utc) || utc < Date.UTC(2000, 0, 1)) return null;
  let candidate = utc;
  for (let n = 0; n < 3; n++) {
    const parts = fmt.formatToParts(candidate);
    const part = (kind: string) => parts.find(p => p.type === kind)?.value;
    const offset = Date.UTC(Number(part("year")), Number(part("month")) - 1,
      Number(part("day")), Number(part("hour")), Number(part("minute"))) - candidate;
    const instant = utc - offset;
    if (!Number.isFinite(instant) || Math.abs(offset) >= dayMs) return null;
    if (candidate === instant) {
      return posDayKey(instant, zone) === day && posDayKey(instant - 1, zone) === shiftCalendarDay(day, -1)
        ? instant : null;
    }
    candidate = instant;
  }
  return null;
}

/** Inclusive bounds for the existing SQL and hosted readers. Keep the exact day check afterward. */
export function reportSalesBounds(from: string, to: string, zone: string) {
  const fallback = { start: reportScanStart(from), end: reportScanEnd(to) };
  if (!TIME_ZONES.includes(zone) || !from || !to || from > to) return fallback;
  try {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    const start = midnight(from, zone, fmt);
    const end = midnight(shiftCalendarDay(to, 1), zone, fmt);
    // Read up to the next midnight. Stopping at .999 would miss sub-millisecond SQL values.
    if (start !== null && end !== null && end > start && posDayKey(end - 1, zone) === to) {
      return { start, end };
    }
  } catch {
    // Some terminals have a limited set of time zones. Never shrink an uncertain read.
  }
  return fallback;
}
