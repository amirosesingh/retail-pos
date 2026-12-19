import { beforeEach, expect, it, vi } from "vitest";
import { wholesaleOperation } from "../wholesale.functions";
import { wholesaleCommand, wholesaleRequest } from "../wholesale-input";

const auth = vi.hoisted(() => ({ verify: vi.fn(), rpc: vi.fn(), scope: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    validator: (parse: (v: unknown) => unknown) => ({
      handler: (fn: (v: { data: unknown }) => unknown) => (v: { data: unknown }) =>
        fn({ data: parse(v.data) }),
    }),
  }),
}));
vi.mock("@/core/api/pos-relay.server", () => ({ verifyRelayCaller: auth.verify, serviceRest: auth.rpc }));
vi.mock("@/core/api/relay-policy.server", () => ({ resolveRelayScope: auth.scope }));

const actor = { kind: "staff", role: "admin", appUserId: crypto.randomUUID(), staffUserId: "admin-a", storeId: "A" };
const command = { action: "load" as const, source: "A", query: "", offset: 0 };
const execute = () => wholesaleOperation({ data: { command } });

beforeEach(() => {
  vi.resetAllMocks();
  auth.verify.mockResolvedValue({ kind: "staff" });
  auth.scope.mockResolvedValue(actor);
  auth.rpc.mockResolvedValue(Response.json({ result: { authorized: true } }));
});

it("passes only the verified identity and store to the wholesale RPC", async () => {
  expect(await execute()).toEqual({ ok: true, value: { authorized: true } });
  expect(auth.scope).toHaveBeenCalledWith({ kind: "staff" }, { strictAvailability: true });
  expect(auth.rpc.mock.calls[0][0]).toBe("rpc/pos_wholesale_v1");
  expect(JSON.parse(auth.rpc.mock.calls[0][1].body)).toEqual({ p_actor: actor.appUserId, p_scope: "A", p_command: command });
});

it.each([{ kind: "terminal" }, { stale: true }, { storeId: "B" }, { role: "cashier" }, { managementReplica: true },
  { branchRestricted: true, storeId: null }, { appUserId: null }])("blocks unauthorized access %j", async patch => {
  auth.scope.mockResolvedValue({ ...actor, ...patch });
  expect(await execute()).toMatchObject({ ok: false, retry: false });
  expect(auth.rpc).not.toHaveBeenCalled();
});

it("does not allow a branch administrator to update a cross-cluster default", async () => {
  const result = await wholesaleOperation({ data: { command: { action: "rule", source: "A", from: "X", to: "Y",
    operationId: crypto.randomUUID(), mode: "internal", previous: null } } });
  expect(result).toMatchObject({ ok: false, retry: false });
  expect(auth.rpc).not.toHaveBeenCalled();
});

it("rejects identity injection and unsupported or unconfigured tenders", () => {
  expect(wholesaleRequest.safeParse({ command, actor: "X" }).success).toBe(false);
  for (const method of ["card", "wallet", "bank"]) {
    expect(wholesaleCommand.safeParse({ action: "collect", operationId: crypto.randomUUID(), invoiceId: crypto.randomUUID(),
      source: "A", payment: { method, amount: 1, reference: "" } }).success).toBe(false);
  }
});

it("distinguishes a lost response from a business refusal without disclosing backend errors", async () => {
  auth.rpc.mockRejectedValueOnce(new Error("sensitive"));
  expect(await execute()).toMatchObject({ ok: false, retry: true, error: expect.not.stringContaining("sensitive") });
  auth.rpc.mockResolvedValueOnce(Response.json({ code: "P0001", message: "Wholesale · Check the balance." }, { status: 400 }));
  expect(await execute()).toMatchObject({ ok: false, retry: false, error: "Check the balance." });
});
