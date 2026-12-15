import { expect, it } from "vitest";
import { approvalHistorySummary, approvalTicketReference } from "../approval-history";
it("shows the verified approver, token method and bill for cloud and offline SQL JSON", () => {
  const detail = {
    credential_method: "totp",
    approved_by_name: "Test Approver",
    ticket_reference: "B-123",
    offline: true,
  };
  for (const value of [detail, JSON.stringify(detail)]) {
    expect(
      approvalHistorySummary({ mode_used: "offline_pin", authorized_by: "manager", detail: value }),
    ).toEqual({
      name: "Test Approver",
      method: "soft token",
      reference: "B-123",
      label: "Approved by Test Approver using soft token",
      offline: true,
    });
  }
});
it("keeps legacy PIN/request attribution without inventing a token method", () => {
  expect(
    approvalHistorySummary({ authorized_by: "manager", mode_used: "pin", detail: "{}" }).label,
  ).toBe("Approved by manager using approval PIN");
  expect(
    approvalHistorySummary({ mode_used: "request", detail: { bill_no: "B-2" } }).reference,
  ).toBe("B-2");
});

it("preserves the receipt number for refunds, without changing the original authorization payload", () => {
  const payload = Object.freeze({ sale_id: "internal", receipt_no: "0007-A", total: 19.99 });
  expect(approvalTicketReference(null, payload, {})).toBe("0007-A");
  expect(approvalTicketReference("B-2", payload, { bill_no: "other" })).toBe("B-2");
  expect(approvalTicketReference(null, { bill_no: "B-1" }, { bill_no: "B-2" })).toBe("B-2");
  expect(approvalTicketReference(null, { receipt_no: " ", transaction: "T-1" })).toBe("T-1");
  expect(approvalTicketReference(null, { receipt_no: false, sale_id: "internal" })).toBeNull();
  for (const detail of [payload, JSON.stringify({context:payload}), {ticket_reference: "0007-A"}]) {
    expect(approvalHistorySummary({ detail }).reference).toBe("0007-A");
  }
  expect(approvalHistorySummary({ detail: { sale_id: "internal" } }).reference).toBe("—");
});

it("only exposes recorded request decision fields, including a zero grant, for local and hosted rows", () => {
  const detail = {
    requested_by_name: "Casey", requested_amount: 30, approved_amount: 0,
    requester_direct_limit: 12, value_unit: "percent", note: "Verified",
    credential: "private", context: { other: "private" }, approval_route: ["private"],
  };
  for (const value of [detail, JSON.stringify(detail)]) {
    const result = approvalHistorySummary({mode_used: "request", detail: value});
    expect(result.decision).toEqual({requester:"Casey", requested:30, granted:0, limit:12, unit:"percent", note:"Verified"});
    expect(JSON.stringify(result)).not.toContain("private");
    expect(approvalHistorySummary({mode_used:"pin", detail:value}).decision).toBeUndefined();
  }
  expect(approvalHistorySummary({ mode_used: "request", detail: {} }).decision?.granted).toBeNull();
});
