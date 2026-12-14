/**
 * A refused approvals reply must never crash the screens that read it.
 * The server drops empty arrays from the wire, so callers can receive a reply
 * with no `requests` key at all.
 */
import { describe, expect, it, vi } from "vitest";

const { markReadyMock } = vi.hoisted(() => ({ markReadyMock: vi.fn() }));

vi.mock("@/integrations/supabase/external-client", () => ({
  supabaseExternal: { channel: () => ({ on() {}, subscribe() {} }), removeChannel: () => {} },
}));
vi.mock("../pos-caller-auth", () => ({ getPosCallerAuth: async () => ({}) }));
vi.mock("../held-orders", () => ({
  markHeldReady: markReadyMock,
  heldOrderForRequest: (id: string) => (id === "rejected-request" ? { id: "held-1" } : undefined),
}));

const listMock = vi.fn();
vi.mock("../authorization.functions", () => ({
  listAuthorizationRequests: (...a: unknown[]) => listMock(...a),
  claimAuthorizationRequest: vi.fn(),
}));

import { loadApprovalCentre, loadRoleApprovalBadge, splitRequests } from "../approval-centre";

describe("approvals resilience", () => {
  it("keeps the verified badge subscription when an empty ID list is omitted", async () => {
    const me = { id: "admin", canAccessAllBranches: true, branchId: "" };
    listMock.mockResolvedValueOnce({ ok: true, me, badgeOnly: true });
    expect(await loadRoleApprovalBadge("home")).toEqual({ staffId: "admin", ids: [], allBranches: true, branchId: "" });
    expect(listMock).toHaveBeenLastCalledWith({ data: expect.objectContaining({
      storeId: "home", status: "pending", badgeOnly: true, allBranches: false,
    }) });
    listMock.mockResolvedValueOnce({ ok: true, me, requests: [{ id: "legacy-row" }] });
    expect(await loadRoleApprovalBadge("home")).toBeNull();
  });
  it("loads only the requested approval when resuming one parked bill", async () => {
    listMock.mockResolvedValue({ ok: true, me: { id: "me" }, requests: [] });
    await loadApprovalCentre("s1", "11111111-1111-4111-8111-111111111111");
    expect(listMock).toHaveBeenLastCalledWith({ data: expect.objectContaining({
      storeId: "s1", requestId: "11111111-1111-4111-8111-111111111111",
    }) });
  });
  it("returns an empty view when the reply carries no requests", async () => {
    listMock.mockResolvedValue({ ok: false, error: "Not signed in" });
    const view = await loadApprovalCentre("s1");
    expect(view.toDecide).toEqual([]);
    expect(view.waiting).toEqual([]);
  });

  it("returns an empty view when ok but the list is missing", async () => {
    listMock.mockResolvedValue({ ok: true, me: { id: "a" } });
    const view = await loadApprovalCentre();
    expect(view.ready).toEqual([]);
  });

  it("splits a normal list without touching missing fields", () => {
    const rows = [
      { id: "1", requestedBy: "bob", status: "pending" },
      { id: "2", requestedBy: "me", status: "pending" },
    ] as never;
    const out = splitRequests(rows, "me");
    expect(out.toDecide).toHaveLength(1);
    expect(out.waiting).toHaveLength(1);
  });

  it("releases a locally linked parked ticket after rejection or expiry", async () => {
    markReadyMock.mockClear();
    listMock.mockResolvedValue({
      ok: true,
      me: { id: "me" },
      requests: [
        { id: "rejected-request", requestedBy: "me", status: "rejected" },
        { id: "expired-request", requestedBy: "me", status: "expired", heldOrderId: "held-2" },
      ],
    });

    await loadApprovalCentre();

    expect(markReadyMock).toHaveBeenCalledWith("held-1");
    expect(markReadyMock).toHaveBeenCalledWith("held-2");
  });
});
