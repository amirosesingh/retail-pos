import { describe, expect, it } from "vitest";
import type { Shift } from "@/core/types/pos-types";
import { mayReconcile, reconcileShifts } from "../shift-reconciliation";

const gate = { history: true, expected: true, counted: true, variance: true, hidden: [] };
const base: Shift = {
  id: "a", storeId: "shop", cashier: "Test", openedAt: "2026-12-16T17:00:00Z",
  closedAt: "2026-12-17T17:00:00Z", openingFloat: 10, countedCash: 30.10, expectedCash: 30.10,
  expectedCard: 0, countedCard: 0, expectedDigital: 8.05, countedDigital: 8.05,
  note: "", status: "CLOSED", state: "CLOSED",
};
const compare = (...shifts: Partial<Shift>[]) =>
  reconcileShifts(shifts.map(s => ({...base, ...s})), "shop", "Asia/Brunei");

describe("saved close reconciliation", () => {
  it("requires the whole set of independent rights, even on an open dialog", () => {
    expect(mayReconcile(gate)).toBe(true);
    for (const key of ["history", "expected", "counted", "variance"])
      expect(mayReconcile({...gate, [key]: false})).toBe(false);
    for (const key of ["Opened", "Closing float", "Over / short", "Closed", "Status", "Float"])
      expect(mayReconcile({...gate, hidden: [key]})).toBe(false);
  });
  it("uses the branch opening day and omits other branches and unfinished shifts", () => {
    const result = compare({}, {id: "y", storeId: "foreign"}, {id: "z", status: "OPEN"}, {id: "w", closedAt: null});
    expect(result.pending).toBe(2);
    expect(result.dates).toHaveLength(1);
    expect(result.dates[0]).toMatchObject({day: "2026-12-17", review: 0, incomplete: 0});
    expect(result.dates[0].totals[0].actual).toBe(3010);
  });
  it("distinguishes missing evidence from a zero card count", () => {
    const day = compare({}, {id:"b", countedDigital: null}).dates[0];
    expect(day.totals[1]).toMatchObject({actual: 0, difference: 0});
    expect(day.totals[2]).toMatchObject({actual: null, difference: null, target: 1610});
    expect(day.incomplete).toBe(1);
    expect(compare({expectedCard: undefined}).dates[0].unavailable).toBe(true);
  });
  it("preserves individual overages and shortages even when they net to zero", () => {
    const day = compare({finalCountedCash:30.15}, {id:"b", countedCash:30.05}).dates[0];
    expect(day.review).toBe(2);
    expect(day.totals[0].difference).toBe(0);
    expect(day.rows.map(row => row.entries[0].difference)).toEqual([5,-5]);
  });
  it("flags inconsistent saved amounts and refuses malformed amounts", () => {
    const day = compare({varianceCash: 2}).dates[0];
    expect(day.totals[0].conflict).toBe(true);
    expect(day.review).toBe(1);
    expect(compare({varianceTotal: 1}).dates[0].review).toBe(1);
    for (const amount of [NaN, Infinity, 0.555, 1e18]) {
      expect(compare({countedCard:amount}).dates[0].incomplete).toBe(1);
    }
  });
  it("withholds duplicate and invalid date results", () => {
    expect(compare({},{})).toMatchObject({conflicts:1, dates:[]});
    expect(compare({openedAt:"bad"})).toMatchObject({conflicts:1, dates:[]});
    expect(compare({closedAt:"2025-04-12T00:00:00Z"}).pending).toBe(1);
  });
});
