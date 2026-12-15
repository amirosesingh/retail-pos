import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sale } from "@/core/types/pos-types";
import { comparisonShopSeries } from "../shop-comparison";
import { fullDays, receiptsForHours } from "../home-trading";
import { displayTick, homeReadings, scopeBills, shopGroups, totalFigures } from "../home-explorer";
import { effectiveTimeZone, setPosTimeZone } from "../time-zone";

const zone = effectiveTimeZone();
beforeAll(() => setPosTimeZone("Asia/Brunei"));
afterAll(() => setPosTimeZone(zone));

const shops = comparisonShopSeries([
  { id: "B", name: "South" },
  { id: "A", name: "North" },
  { id: "C", name: "West" },
]).map((s, i) => ({ ...s, groupId: i < 2 ? "East" : "West" }));
const day = "2026-12-02";
const sale = (id: string, storeId: string, createdAt: string, total: number, refunded = false) =>
  ({ id, storeId, createdAt, total, refunded }) as Sale;
const receipts = [
  sale("before", "A", "2026-12-01T15:59:59Z", 100),
  sale("midnight", "A", "2026-12-01T16:00:00Z", 10.05),
  sale("last", "B", "2026-12-02T15:59:59Z", 8.1),
  sale("refund", "B", "2026-12-02T15:59:59Z", 25, true),
  sale("other", "D", "2026-12-02T15:59:59Z", 45),
];
const input = {
  period: fullDays(day, day),
  grain: "daily" as const,
  shown: shops,
  showProfit: true,
  collections: receipts,
  revenue: [{ label: day, shop0: 10, shop1: 8 }],
  profit: [{ label: day, shop0: 4, shop1: -1 }],
  hours: [
    { store_id: "A", hour: 0, bills: 1, revenue: 10, cost: 6, profit: 4 },
    { store_id: "B", hour: 23, bills: 1, revenue: 8, cost: 9, profit: -1 },
  ],
};

it("uses local midnight, real losses, refunds, empty shops and separate receipt totals", () => {
  const data = homeReadings(input);
  expect(totalFigures(data.totals)).toEqual({ net: 18, profit: 3, collected: 18.15, bills: 2 });
  expect(data.totals[2]).toEqual({ net: 0, profit: 0, collected: 0, bills: 0 });
  expect(data.hourCosts).toBe(true);
  expect(data.hourly[0]!.values[0]!.profit).toBe(4);
  expect(data.hourly[23]!.values[1]!.profit).toBe(-1);
  expect(displayTick("0", "hourly")).toBe("12am");
  expect(displayTick("12", "hourly")).toBe("12pm");
});
it("only offers hourly profit with complete matching cost coverage for every location", () => {
  for (const hours of [
    undefined,
    [],
    input.hours.slice(1),
    input.hours.map((h) => ({ ...h, store_id: "B" })),
  ]) {
    const data = homeReadings({ ...input, hours });
    expect(data.hourCosts).toBe(false);
    expect(data.hourly[0]!.values[0]!.bills).toBe(1);
  }
  const denied = homeReadings({ ...input, showProfit: false });
  expect(denied.hourCosts).toBe(false);
  expect(denied.totals.every((t) => !t.profit)).toBe(true);
});
it("keeps partial hours and both boundary minutes across branches", () => {
  const data = homeReadings({
    ...input,
    period: { from: day, to: day, start: "12:30", end: "13:01" },
    hours: undefined,
    collections: ["04:29:59", "04:30:00", "05:01:59", "05:02:00"].map((t) => ({
      store_id: "A",
      created_at: day + "T" + t + "Z",
      total: 1.55,
    })),
  });
  expect(data.hourly.map((h) => [h.label, h.values[0]!.bills])).toEqual([
    ["12", 1],
    ["13", 1],
  ]);
  expect(data.totals[0]!.collected).toBe(3.1);
});
it("allows month and day drilling, then hour changes within the same receipt scope", () => {
  const selected = scopeBills(receipts, { ids: ["A", "B"], day, hour: 23 });
  expect(receiptsForHours(selected, [23]).map((r) => r.id)).toEqual(["last"]);
  expect(receiptsForHours(selected, []).map((r) => r.id)).toEqual(["midnight", "last"]);
  expect(scopeBills(receipts, { ids: ["A"], day: "2026-12" }).map((r) => r.id)).toEqual([
    "before",
    "midnight",
  ]);
  expect(shopGroups(shops, false).map((g) => g.indices)).toEqual([[0], [1], [2]]);
  expect(shopGroups(shops, true).map((g) => g.indices)).toEqual([[0, 1], [2]]);
  const monthly = homeReadings({
    ...input,
    grain: "monthly",
    revenue: [{ label: "2026-12", shop0: 10, shop1: 8 }],
  });
  expect(monthly.days[0]!.values[0]!.collected).toBe(10.05);
});
