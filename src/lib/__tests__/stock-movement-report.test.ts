import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { movementActivityWithinRange, stockMovementDisplayPage, stockMovementRange, verifiedMovementBalances, verifiedMovementBreakdown, verifiedMovementSummary,
  verifiedMovementTimeline } from "../stock-movement-report";
import type { StockActivityPage } from "../stock-activity-query";
import type { StockHistoryMovementPage } from "../stock-history-movements";
import type { StockHistoryPage } from "../stock-history-report";

const timeZone = "Asia/Brunei", branchId = "branch-a";
const productId = "4cbe2fb4-2247-4d69-aa80-33d8eb087364";
const from = "2026-11-21", now = new Date("2026-11-23T02:30:00.000Z");
const day = stockMovementRange({ from, to: from }, branchId, timeZone, now);
const { stockHistoryPeriod } = createRequire(import.meta.url)("../../../electron/db/stock-history-period.cjs");

describe("inventory movement report dates and evidence", () => {
  it("resolves exact business dates and pins the same start and inclusive cutoff for one or several dates", () => {
    expect(day).toEqual({ opening: "2026-11-20T16:00:00.0000000Z", cutoff: "2026-11-21T15:59:59.9999999Z",
      aggregateRequest: { branchId, timeZone, periodStart: "2026-11-20T16:00:00.0000000Z", cutoff: "2026-11-21T15:59:59.9999999Z" } });
    expect(stockMovementRange({ from, to: "2026-11-23" }, branchId, timeZone, now)).toEqual({ opening: day.opening,
      cutoff: "2026-11-23T02:30:00.0000000Z", aggregateRequest: { branchId, timeZone, periodStart: day.opening,
        cutoff: "2026-11-23T02:30:00.0000000Z" } });
    expect(() => stockMovementRange({ from, to: "2026-11-24" }, branchId, timeZone, now)).toThrow("already started");
    expect(() => stockMovementRange({ from: "2026-11-22", to: from }, branchId, timeZone, now)).toThrow("valid start and end date");
  });

  it("uses the exact last-day boundary across DST and keeps wider recorded activity available", () => {
    const zone = "America/New_York", now = new Date("2026-04-08T12:00:00Z");
    const range = stockMovementRange({ from: "2026-03-07", to: "2026-04-06" }, branchId, zone, now);
    expect(range).toMatchObject({ opening: "2026-03-07T05:00:00.0000000Z", cutoff: "2026-04-07T03:59:59.9999999Z" });
    expect(stockHistoryPeriod(range.opening, range.cutoff, zone)).toEqual({
      start: range.opening, through: range.cutoff, endExclusive: "2026-04-07T04:00:00.0000000Z", fullDay: true,
    });
    expect(stockMovementRange({ from: "2026-03-07", to: "2026-04-07" }, branchId, zone, now)).toMatchObject({
      opening: range.opening, cutoff: "2026-04-08T03:59:59.9999999Z", aggregateRequest: null,
    });
    for (const [start, cutoff] of [
      [range.opening, "2026-04-07T04:00:00.0000000Z"],
      ["2026-03-07T05:00:00.0000001Z", range.cutoff],
      [range.opening, "2026-03-07T04:59:59.9999999Z"],
    ]) expect(() => stockHistoryPeriod(start, cutoff, zone)).toThrowError(expect.objectContaining({ code: "ESTOCK_HISTORY_PERIOD_INVALID" }));
  });

  it("preserves the exclusive activity paging stop without dropping records on the opening boundary", () => {
    const record = { id: productId, productId, branchId, kind: "stock", reference: null, delta: 1, before: 1, after: 2 };
    const prior = "2026-11-20T15:59:59.9999999Z";
    const activity: StockActivityPage = { branchId, cutoff: day.cutoff, side: "through-cutoff", rows: [
      { ...record, occurredAt: day.opening }, { ...record, occurredAt: prior },
    ], next: { id: productId, occurredAt: prior } };
    expect(movementActivityWithinRange(activity, day)).toEqual({ rows: [activity.rows[0]], hasEarlierPage: false });
    expect(movementActivityWithinRange({ ...activity, next: { id: productId, occurredAt: day.opening } }, day).hasEarlierPage).toBe(true);
  });

  it("exposes branch totals only on one complete verified page and preserves exact integer arithmetic", () => {
    const page: StockHistoryPage = { branchId, timeZone, cutoff: day.cutoff, status: "complete", reasons: [], next: null,
      period: { start: day.opening, endExclusive: "2026-11-21T16:00:00.0000000Z", through: day.cutoff, fullDay: true },
      rows: [{ productId, locationId: branchId, name: "Item", sku: null, barcode: null, quantity: "10000000000000000", negative: false,
        openingQuantity: "1", inQuantity: "10000000000000000", outQuantity: "1" }] };
    expect(verifiedMovementSummary(page, null)).toEqual({ incoming: 10000000000000000n, outgoing: 1n });
    expect(verifiedMovementSummary({ ...page, status: "incomplete" }, null)).toBeNull();
    expect(verifiedMovementSummary({ ...page, next: productId }, null)).toBeNull();
    expect(verifiedMovementSummary(page, productId)).toBeNull();
  });

  it("coalesces same-time movements and never charts an incomplete last group or an unreconciled balance", () => {
    const time = "2026-11-21T04:00:00.0000000Z";
    const movement: StockHistoryMovementPage = { branchId, timeZone, productId, cutoff: day.cutoff, periodStart: day.opening,
      sourceRevision: "verified", status: "complete", reasons: [], next: null, rows: [
        { id: productId, effectiveAt: time, recordedAt: time, kind: "sale", delta: "-1" },
        { id: "ef03b975-fe64-4b9e-ae29-43625711ac4b", effectiveAt: time, recordedAt: time, kind: "sale", delta: "-1" },
      ] };
    expect(verifiedMovementTimeline("2", "0", movement)).toEqual([
      { label: day.opening, quantity: 2 }, { label: time, quantity: 0 }, { label: day.cutoff, quantity: 0 },
    ]);
    expect(verifiedMovementTimeline("2", "1", movement)).toBeNull();
    expect(verifiedMovementTimeline("2", "0", { ...movement, next: { id: productId, effectiveAt: time } })).toBeNull();
    const product = { productId, locationId: branchId, name: "Item", sku: null, barcode: null, quantity: "0", negative: false,
      openingQuantity: "2", inQuantity: "0", outQuantity: "2" };
    expect(verifiedMovementBreakdown(product, movement)).toEqual([{ kind: "sale", incoming: 0n, outgoing: 2n }]);
    expect(verifiedMovementBreakdown({ ...product, outQuantity: "1" }, movement)).toBeNull();
    expect(verifiedMovementBreakdown(product, { ...movement, next: { id: productId, effectiveAt: time } })).toBeNull();
  });

  it("keeps exact before and after quantities across pages without assigning an order to simultaneous movements", () => {
    const opening = 9007199254740993n;
    const rows = Array.from({ length: 52 }, (_, index) => {
      const second = index === 50 ? 49 : index;
      const time = `2026-11-21T04:00:${String(second).padStart(2, "0")}.0000000Z`;
      return { id: String(index), effectiveAt: time, recordedAt: time, delta: "-1", kind: "sale" as const };
    });
    const source: StockHistoryMovementPage = { branchId, timeZone, productId, cutoff: day.cutoff,
      periodStart: day.opening, sourceRevision: "verified", status: "complete", reasons: [], rows: rows.slice(0, 51), next: rows[50]! };
    const product = { productId, locationId: branchId, name: "Item", sku: null, barcode: null, negative: false,
      openingQuantity: opening.toString(), quantity: (opening - 52n).toString() };
    const first = stockMovementDisplayPage(source);
    expect(first.page.rows).toHaveLength(50);
    expect(first.page.next?.id).toBe("49");
    const balances = verifiedMovementBalances(product, first.page, null, undefined, first.followingEffectiveAt);
    expect(balances?.rows.get("0")).toEqual({ before: opening, after: opening - 1n });
    expect(balances?.rows.has("49")).toBe(false);
    const last = { ...source, rows: rows.slice(50), next: null };
    expect(verifiedMovementBalances(product, last, first.page.next)).toBeNull();
    const remainder = verifiedMovementBalances(product, last, first.page.next, balances?.endingQuantity);
    expect(remainder?.rows.has("50")).toBe(false);
    expect(remainder?.rows.get("51")).toEqual({ before: opening - 51n, after: opening - 52n });
    expect(verifiedMovementBalances({ ...product, quantity: "0" }, last, first.page.next, balances?.endingQuantity)).toBeNull();
  });

  it("shows an exact zero at both sides of separate movements", () => {
    const time = "2026-11-21T04:00:00.0000000Z";
    const later = "2026-11-21T04:00:00.0000001Z";
    const page: StockHistoryMovementPage = { branchId, timeZone, productId, cutoff: day.cutoff, periodStart: day.opening,
      sourceRevision: "verified", status: "complete", reasons: [], next: null, rows: [
        { id: "in", effectiveAt: time, recordedAt: time, kind: "receiving", delta: "1" },
        { id: "out", effectiveAt: later, recordedAt: later, kind: "sale", delta: "-1" },
      ] };
    const product = { productId, locationId: branchId, name: "Item", sku: null, barcode: null, quantity: "0", negative: false, openingQuantity: "0" };
    expect(verifiedMovementBalances(product, page, null)?.rows).toEqual(new Map([
      ["in", { before: 0n, after: 1n }], ["out", { before: 1n, after: 0n }],
    ]));
    expect(verifiedMovementBalances(product, { ...page, status: "incomplete" }, null)).toBeNull();
  });
});
