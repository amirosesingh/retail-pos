import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPendingEdit,
  readPendingEdit,
  releaseDecidedHold,
  setPendingEdit,
  writeRecordEdit,
} from "../record-edits.server";

const { serviceRest } = vi.hoisted(() => ({
  serviceRest: vi.fn<(path: string, init?: RequestInit & { prefer?: string }) => Promise<Response>>(),
}));
vi.mock("@/core/api/pos-relay.server", () => ({ serviceRest }));

beforeEach(() => {
  serviceRest.mockReset();
  serviceRest.mockImplementation(async () => new Response(null, { status: 204 }));
});

describe("posted record approval holds", () => {
  it("releases only the existing stock-count and purchase-order holds for a decided request", async () => {
    const requestId = "b14110ba-c548-4017-9df3-9de5fa63d604";
    await releaseDecidedHold(requestId);
    expect(serviceRest.mock.calls.map(([path]) => path)).toEqual([
      `stock_count_drafts?pending_edit_request_id=eq.${requestId}`,
      `purchase_orders?pending_edit_request_id=eq.${requestId}`,
    ]);
    for (const [, init] of serviceRest.mock.calls) {
      expect(init?.method).toBe("PATCH");
      expect(JSON.parse(String(init?.body))).toEqual({
        pending_edit_request_id: null,
        pending_edit_by: null,
        pending_edit_at: null,
      });
    }
  });

  it("records a sale correction through the audit writer without using the approval hold columns", async () => {
    const recordId = "sale-fixture";
    await expect(readPendingEdit("sale", recordId)).resolves.toBeNull();
    await expect(setPendingEdit({ kind: "sale", recordId, requestId: "fixture-request", by: "fixture-admin" })).resolves.toBe(false);
    await clearPendingEdit("sale", recordId);
    expect(serviceRest).not.toHaveBeenCalled();

    await expect(writeRecordEdit({
      recordType: "sale", recordId, actionKey: "PAYMENT_CORRECTED",
      before: { paymentMethod: "card" }, after: { paymentMethod: "cash" },
    })).resolves.toEqual({ ok: true });
    expect(serviceRest).toHaveBeenCalledExactlyOnceWith("record_edits", expect.objectContaining({
      method: "POST",
      prefer: "resolution=ignore-duplicates,return=minimal",
    }));
    expect(JSON.parse(String(serviceRest.mock.calls[0][1]?.body))).toEqual([
      expect.objectContaining({ record_type: "sale", record_id: recordId, action_key: "PAYMENT_CORRECTED" }),
    ]);
  });
});
