import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetSessionEpoch, bumpSessionEpoch } from "../session-epoch";
import { readHeldOrders, rowToHeldOrder, setHeldOrders } from "../held-orders";
import { useCancelHeldBill } from "../register/use-cancel-held-bill";

const h = vi.hoisted(() => ({
  can: vi.fn(), permission: vi.fn(), read: vi.fn(), write: vi.fn(),
  approval: vi.fn(), audit: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({ can: h.can }) }));
vi.mock("@/lib/pos-permissions", () => ({ useUserPermissions: () => ({ requirePermission: h.permission }) }));
vi.mock("@/lib/pos-caller-auth", () => ({ getPosCallerAuth: async () => ({}) }));
vi.mock("@/lib/authorization-client", () => ({ cancelAuthorizationRequest: h.approval }));
vi.mock("@/lib/ticket-audit", () => ({ logTicketEvent: h.audit, TICKET_ACTIONS: { discarded: "discard" } }));
vi.mock("@/core/api/pos-db", () => ({ db: { getHeldOrder: h.read, removeHeldOrder: h.write } }));
vi.mock("sonner", () => ({ toast: { success: h.success, error: h.error } }));

const row = {
  id: "held", store_id: "shop", bill_no: "B1", status: "waiting", pending_request_id: "request",
  lines: [], held_at: "2026-12-25T04:17:00Z", total: 34,
};
const ticket = rowToHeldOrder(row);
const other = rowToHeldOrder({ ...row, id: "other", bill_no: "B2" });

function register(available = () => true) {
  let result!: ReturnType<typeof useCancelHeldBill>;
  function Probe() {
    result = useCancelHeldBill("shop", available);
    return null;
  }
  renderToString(createElement(Probe));
  return result;
}

beforeEach(() => {
  vi.resetAllMocks();
  __resetSessionEpoch();
  vi.stubGlobal("window", { pos: {}, dispatchEvent: vi.fn() });
  setHeldOrders(() => [ticket, other]);
  h.can.mockReturnValue(true);
  h.permission.mockResolvedValue(true);
  h.read.mockResolvedValueOnce(row).mockResolvedValue({ ...row, status: "cancelled" });
  h.write.mockResolvedValue("local");
  h.approval.mockResolvedValue({ ok: true });
});
afterEach(() => { vi.unstubAllGlobals(); __resetSessionEpoch(); });

it("voids the bound approval first, confirms the branch write and removes only that ticket once", async () => {
  const { cancel } = register();
  const first = cancel(ticket);
  expect(await cancel(ticket)).toBe(false);
  expect(await first).toBe(true);
  expect(h.permission).toHaveBeenCalledWith("can_discard_held_order");
  expect(h.approval).toHaveBeenCalledWith({ data: expect.objectContaining({ id: "request" }) });
  expect(h.approval.mock.invocationCallOrder[0]).toBeLessThan(h.write.mock.invocationCallOrder[0]);
  expect(h.write).toHaveBeenCalledExactlyOnceWith("held", { storeId: "shop", status: "waiting" });
  expect(h.read).toHaveBeenCalledTimes(2);
  expect(h.read).toHaveBeenLastCalledWith("held", "shop");
  expect(h.audit).toHaveBeenCalledExactlyOnceWith("discard", expect.objectContaining({ holdRef: "held", storeId: "shop", value: 34 }));
  expect(readHeldOrders()).toEqual([other]);
});

it.each(["can_view_held_orders", "can_discard_held_order"])("blocks without %s", async denied => {
  h.can.mockImplementation(flag => flag !== denied);
  const { canCancel, cancel } = register();
  expect(canCancel).toBe(false);
  expect(await cancel(ticket)).toBe(false);
  expect(h.read).not.toHaveBeenCalled();
  expect(h.write).not.toHaveBeenCalled();
});

it("rechecks the branch, selected ticket, permission and session before cancelling", async () => {
  const { cancel } = register();
  expect(await cancel({ ...ticket, storeId: "other" })).toBe(false);
  expect(await register(() => false).cancel(ticket)).toBe(false);
  h.permission.mockResolvedValueOnce(false);
  expect(await cancel(ticket)).toBe(false);
  const stale = cancel(ticket);
  bumpSessionEpoch();
  expect(await stale).toBe(false);
  expect(h.read).not.toHaveBeenCalled();
  expect(h.write).not.toHaveBeenCalled();
});

it.each([{ status: "completed" }, { status: "draft" }, { store_id: "other" }, { pending_request_id: "different" }, { total: 19 }])(
  "does not discard a changed or paid bill %j", async change => {
    h.read.mockReset().mockResolvedValue({ ...row, ...change });
    expect(await register().cancel(ticket)).toBe(false);
    expect(h.approval).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  },
);

it("keeps a bill if approval cancellation fails or another register wins the update", async () => {
  h.approval.mockResolvedValueOnce({ ok: false, error: "Denied" });
  expect(await register().cancel(ticket)).toBe(false);
  expect(h.write).not.toHaveBeenCalled();
  h.read.mockReset().mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, status: "completed" });
  expect(await register().cancel(ticket)).toBe(false);
  expect(h.success).not.toHaveBeenCalled();
  expect(h.audit).not.toHaveBeenCalled();
  expect(readHeldOrders()).toEqual([ticket, other]);
});

it("distinguishes a queued cancellation from a confirmed one", async () => {
  h.write.mockResolvedValue("offline");
  expect(await register().cancel(ticket)).toBe(true);
  expect(h.success).toHaveBeenCalledWith("Bill cancellation queued for sync");
  expect(h.read).toHaveBeenCalledOnce();
  expect(readHeldOrders()).toEqual([other]);
});
