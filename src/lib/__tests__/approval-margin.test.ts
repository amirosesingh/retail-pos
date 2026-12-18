import { describe, expect, it } from "vitest";
import type { Product } from "@/core/types/pos-types";
import { approvalBillCost, estimateApprovalMargin, marginColumnsAllowed } from "../approval-margin";
import type { TicketDiscount } from "../authorization";
import type { TicketSnapshot } from "../ticket-snapshot";

const ticket: TicketSnapshot = {
  storeId: "A", terminalId: "01", ticketId: "t", capturedAt: "", cashier: "Pat",
  lines: [{ name: "Pair", sku: "001", qty: 2, unitPrice: 50, discount: 10, lineTotal: 80 }],
  subtotal: 100, discount: 20, tax: 0, serviceCharge: 0, total: 80,
};
const product = { id: "x", sku: "001", cost: 20 } as Product;
const view = () => true;
const items = [{ productId: "x", index: 0 }] as TicketDiscount[];

describe("approval margin is an estimate for the authorized shop", () => {
  it("uses current unit-cost overrides and changes with the draft grant", () => {
    const cost = approvalBillCost(ticket, "A", [product], view, {
      defaultRule: { percent: 0, amount: 0 }, overrides: { x: { percent: 10, amount: 2 } },
    }, items);
    expect(cost).toBe(48);
    expect(estimateApprovalMargin(cost, 80)).toEqual({ profit: 32, percent: 40 });
    expect(estimateApprovalMargin(cost, 96)).toEqual({ profit: 48, percent: 50 });
    expect(estimateApprovalMargin(cost, 0)).toEqual({ profit: -48, percent: null });
    expect(estimateApprovalMargin(null, 80)).toBeNull();
    expect(estimateApprovalMargin(cost, NaN)).toBeNull();
  });

  it("withholds the estimate for mismatched location, catalogue or product identity", () => {
    expect(approvalBillCost(ticket, "B", [product], view, undefined, items)).toBeNull();
    expect(approvalBillCost(ticket, "A", [product], () => false, undefined, items)).toBeNull();
    for (const products of [[], [product, { ...product, id: "y" }], [{ ...product, id: "z" }],
      [{ ...product, cost: 0 }], [{ ...product, sku: "1" }]]) {
      expect(approvalBillCost(ticket, "A", products, view, undefined, items)).toBeNull();
    }
  });

  it("declines unsupported or incomplete totals", () => {
    for (const change of [{ tax: 1 }, { serviceCharge: 1 }, { promoDiscount: 1 },
      { total: 90 }, { subtotal: 99 }, { lines: [] },
      { lines: [{ ...ticket.lines[0]!, variantCode: "blue" }] }]) {
      expect(approvalBillCost({ ...ticket, ...change }, "A", [product], view, undefined, items)).toBeNull();
    }
  });

  it("respects restrictions on any of the related catalogue columns", () => {
    expect(marginColumnsAllowed({}, "manager", "user", {})).toBe(true);
    for (const pos of [4, 5, 7, 13]) {
      const key = "table:routes/inventory#1:" + pos;
      for (const restriction of ["all", "role:manager", "user:user"]) {
        expect(marginColumnsAllowed({ [key]: [restriction] }, "manager", "user", {})).toBe(false);
      }
      expect(marginColumnsAllowed({}, "manager", "user", { ["display:" + key]: false })).toBe(false);
    }
  });
});
