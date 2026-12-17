import { describe, expect, it } from "vitest";
import type { Sale, Shift } from "@/core/types/pos-types";
import { dailySales, priorDay } from "../daily-sales";
import { canSeeNavigationItem, navGroups, routePermissionForPath } from "@/platforms/web/components/pos/nav-config";

const shift = { id: "shift", storeId: "A", openedAt: "2026-12-16T14:30:00Z", closedAt: "2026-12-16T17:00:00Z", cashier: "Sam" } as Shift;
const bill = (id: string, createdAt: string, changes: Partial<Sale> = {}) => ({
  id, createdAt, receiptNo: "0001", shiftId: "shift", storeId: "A", subtotal: 12, discount: 2, tax: 0, total: 10,
  lines: [], ...changes,
} as Sale);
const before = bill("1", "2026-12-16T15:59:59Z");
const after = bill("2", "2026-12-16T16:00:00Z");
const run = (sales: Sale[], shifts = [shift]) =>
  dailySales(sales, shifts, "A", "2026-12-16", "2026-12-17", "Asia/Brunei");
describe("Daily Sales", () => {
  it("splits overnight shifts at shop midnight, preserving the original opening and closing", () => {
    const rows = run([before, after, after], [shift, shift]);
    expect(rows.map(d => [d.day, d.totals.collected, d.shifts[0]?.shift?.openedAt, d.shifts[0]?.shift?.closedAt])).toEqual([
      ["2026-12-17", 10, shift.openedAt, shift.closedAt], ["2026-12-16", 10, shift.openedAt, shift.closedAt],
    ]);
    expect(rows.every(d => d.shifts.length === 1 && d.shifts[0]?.totals.bills === 1)).toBe(true);
  });
  it("retains backdated and unlinked bills without assigning them to an unrelated shift", () => {
    const sale = bill("late", before.createdAt, { shiftId: "", receiptNo: "NP-MB01-20261216-0001" });
    const row = run([sale, before], [])[0]!;
    expect(row.totals).toMatchObject({ bills: 2, collected: 20, discounts: 4 });
    expect(row.shifts).toHaveLength(1);
    expect(row.shifts[0]?.shift).toBeUndefined();
  });
  it("keeps receipts with different ids and excludes refunded and foreign records", () => {
    const rows = run([before, bill("other", before.createdAt), bill("refund", before.createdAt, { refunded: true }),
      bill("x", after.createdAt, { storeId: "B" }), bill("y", "2026-12-18T12:00:00Z")], [{...shift, storeId:"B"}]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sales).toHaveLength(3);
    expect(rows[0]?.totals).toMatchObject({ bills: 2, collected: 20 });
    expect(rows[0]?.shifts[0]?.shift).toBeUndefined();
  });
  it("keeps open zero-sale shifts separate and handles calendar boundaries", () => {
    expect(run([], [{ ...shift, closedAt: null }])[0]?.shifts[0]?.shift?.closedAt).toBeNull();
    expect(priorDay("2024-03-01")).toBe("2024-02-29");
    expect(priorDay("2026-01-01")).toBe("2025-12-31");
  });
  it("keeps page and sales permissions independent", () => {
    const item = navGroups.find(g => g.id === "reports")!.items.find(i => i.to === "/reports/daily")!;
    expect(routePermissionForPath(item.to)).toBe("can_view_sales_reports");
    expect(canSeeNavigationItem(item, () => false, false, () => true)).toBe(false);
    expect(canSeeNavigationItem(item, () => true, false, () => false)).toBe(false);
    expect(canSeeNavigationItem(item, key => key === "can_view_sales_reports", false, () => true)).toBe(true);
  });
});
