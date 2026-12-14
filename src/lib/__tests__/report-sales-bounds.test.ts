import { describe, expect, it } from "vitest";
import { reportSalesBounds } from "../report-sales-bounds";
import { inPosDayRange, reportScanEnd, reportScanStart, TIME_ZONES } from "../time-zone";

describe("sales report database bounds", () => {
  it.each([
    ["Asia/Brunei", "2026-12-12", "2026-12-11T16:00:00.000Z", 24],
    ["America/New_York", "2026-03-08", "2026-03-08T05:00:00.000Z", 23],
    ["America/New_York", "2026-11-01", "2026-11-01T04:00:00.000Z", 25],
    ["Asia/Kolkata", "2026-12-12", "2026-12-11T18:30:00.000Z", 24],
  ] as const)("bounds %s %s by the local day", (zone, day, first, hours) => {
    const { start, end } = reportSalesBounds(day, day, zone);
    expect(new Date(start).toISOString()).toBe(first);
    expect(end - start).toBe(hours * 3_600_000);
    expect(inPosDayRange(start - 1, day, day, zone)).toBe(false);
    expect(inPosDayRange(start, day, day, zone)).toBe(true);
    expect(inPosDayRange(new Date(end - 1).toISOString().replace(".999Z", ".999999Z"), day, day, zone)).toBe(true);
    expect(inPosDayRange(end, day, day, zone)).toBe(false);
  });

  it("returns the same ordered rows as wide scans for every configured region", () => {
    const from = "2026-10-24", to = "2026-10-26";
    const stamps = Array.from({ length: 480 }, (_, i) => reportScanStart(from) + i * 900_000);
    for (const zone of TIME_ZONES) {
      const { start, end } = reportSalesBounds(from, to, zone);
      const matches = (ms: number) => inPosDayRange(ms, from, to, zone);
      expect(stamps.filter(ms => ms >= start && ms <= end).filter(matches), zone).toEqual(stamps.filter(matches));
    }
  });

  it("keeps broad bounds for unknown zones and historical dates", () => {
    for (const [zone, day] of [["unknown", "2026-10-30"], ["Asia/Brunei", "1970-01-01"]]) {
      expect(reportSalesBounds(day, day, zone)).toEqual({ start: reportScanStart(day), end: reportScanEnd(day) });
    }
  });
});
