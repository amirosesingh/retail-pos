import { describe, expect, it } from "vitest";
import { previewDecision } from "../approval-decision-preview";
import type { TicketDiscount } from "../authorization";
import type { TicketSnapshot } from "../ticket-snapshot";

const entries: TicketDiscount[] = [
  {
    index: 0,
    productId: "a",
    name: "Backpack",
    qty: 2,
    price: 40,
    type: "percent",
    value: 20,
    base: 40,
    requiresApproval: true,
  },
  {
    index: 1,
    productId: "b",
    name: "Cap",
    qty: 1,
    price: 60,
    type: "percent",
    value: 15,
    base: 60,
    requiresApproval: true,
  },
  {
    index: -1,
    productId: "",
    name: "Whole bill",
    qty: 1,
    price: 0,
    type: "percent",
    value: 5,
    base: 115,
    requiresApproval: true,
  },
];
const ticket: TicketSnapshot = {
  ticketId: "test",
  storeId: "store",
  terminalId: "test",
  capturedAt: "",
  cashier: "Test",
  subtotal: 140,
  discount: 30.75,
  total: 109.25,
  tax: 0,
  serviceCharge: 0,
  lines: [
    { name: "Backpack", sku: "A", unitPrice: 40, qty: 2, lineTotal: 64, discount: 20 },
    { name: "Cap", sku: "B", unitPrice: 60, qty: 1, lineTotal: 51, discount: 15 },
  ],
};

describe("Approval decision display", () => {
  it("recalculates a partial grant against the remaining bill without changing the request", () => {
    const result = previewDecision(entries, { 0: "15", 1: "0" }, ticket);
    expect(result?.totals).toEqual({ gross: 140, saving: 18.4, total: 121.6 });
    expect(result?.highest).toBeCloseTo(19.25);
    expect(result?.billSaving).toBe(6.4);
    expect(previewDecision(entries, {}, ticket)?.totals?.total).toBe(109.25);
    expect(entries[0].value).toBe(20);
  });
  it("keeps an explicit zero distinct from a missing or invalid grant", () => {
    for (const value of ["", " ", "x", "-1", "20.01", "Infinity"])
      expect(previewDecision(entries, { 0: value }, ticket)).toBeNull();
    expect(previewDecision(entries, { 0: "0", 1: "0", [-1]: "0" }, ticket)?.totals?.total).toBe(
      140,
    );
  });
  it("does not claim a payable amount for a missing or inconsistent snapshot or other charges", () => {
    expect(previewDecision(entries, {})?.totals).toBeNull();
    for (const change of [
      { tax: 1 },
      { serviceCharge: 1 },
      { promoDiscount: 1 },
      { total: 110 },
      { lines: [] },
      { subtotal: 142 },
    ]) {
      expect(previewDecision(entries, {}, { ...ticket, ...change })?.totals).toBeNull();
    }
  });
  it("accounts for coupons and per-unit amounts when displaying the remaining item price", () => {
    const result = previewDecision(
      [{ ...entries[0], type: "amount", base: 35, value: 5 }],
      { 0: "3.50" },
      {
        ...ticket,
        subtotal: 80,
        discount: 20,
        total: 60,
        lines: [{ ...ticket.lines[0], lineTotal: 60, discount: 5, couponDiscount: 10 }],
      },
    );
    expect(result?.totals).toEqual({ gross: 80, saving: 17, total: 63 });
  });
});
