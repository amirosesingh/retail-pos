import { beforeEach, expect, it, vi } from "vitest";
const deps = vi.hoisted(() => ({ caller: vi.fn(), rest: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    validator: (validate: (d: unknown) => unknown) => ({
      handler: (handle: (input: unknown) => unknown) => (request: { data: unknown }) =>
        handle({ data: validate(request.data) }),
    }),
  }),
}));
vi.mock("../privileged-caller.server", () => ({ requireCallerScope: deps.caller }));
vi.mock("@/core/api/pos-relay.server", () => ({ serviceRest: deps.rest }));
import { checkClearanceDevices, lookupClearanceItems, saveClearance } from "../clearance.functions";
const id = "10000000-0000-4000-8000-000000000001";
const branch = { scope: "BRANCH" as const, scopeId: "A" };
const input = {
  id,
  previous: null,
  target: branch,
  value: {
    productIds: [id],
    revision: id,
    active: false,
    name: "Clearance",
    percent: 20,
    startsAt: null,
    endsAt: null,
  },
};
const clerk = { appUserId: id, kind: "staff", isSupervisor: false, storeId: "A", terminalId: null };
beforeEach(() => {
  vi.clearAllMocks();
  deps.caller.mockResolvedValue(clerk);
  deps.rest.mockResolvedValue({ ok: true });
});
it("uses the verified manager permission and forwards only an admitted edit", async () => {
  await saveClearance({ data: { sessionToken: "test", edit: input } });
  expect(deps.caller).toHaveBeenCalledWith(expect.anything(), {
    permission: "can_manage_promotions",
  });
  expect(JSON.parse(deps.rest.mock.calls[0][1].body)).toMatchObject({
    p_actor: id,
    p_target: branch,
    p_value: input.value,
  });
});
it("limits both the old and new scope and denies machine and revoked callers", async () => {
  for (const edit of [
    { ...input, target: { scope: "CLUSTER" as const, scopeId: "west" } },
    { ...input, target: { ...branch, scopeId: "B" } },
    { ...input, previous: { ...branch, scopeId: "B", revision: id } },
  ]) {
    await expect(saveClearance({ data: { edit } })).rejects.toThrow(/assigned branch/);
  }
  deps.caller.mockResolvedValueOnce({ ...clerk, kind: "terminal" });
  await expect(saveClearance({ data: { edit: input } })).rejects.toThrow(/Sign in/);
  deps.caller.mockRejectedValueOnce(new Error("Revoked permission"));
  await expect(saveClearance({ data: { edit: input } })).rejects.toThrow(/Revoked/);
  expect(deps.rest).not.toHaveBeenCalled();
});
it("allows unbound supervisors to choose a cluster and preserves service failure", async () => {
  deps.caller.mockResolvedValue({ ...clerk, isSupervisor: true, storeId: null });
  deps.rest.mockResolvedValue({
    ok: false,
    json: async () => ({ message: "Clearance: Campaign changed." }),
  });
  await expect(
    saveClearance({ data: { edit: { ...input, target: { scope: "CLUSTER", scopeId: "west" } } } }),
  ).rejects.toThrow("Campaign changed.");
});

it("uses the manager's authorized location for catalogue lookup and rejects incomplete results", async () => {
  const req = { data: { target: branch, rows: [{ barcode: "00025", name: "Tea" }] } };
  await expect(
    lookupClearanceItems({ data: { ...req.data, target: { scope: "BRANCH", scopeId: "B" } } }),
  ).rejects.toThrow(/assigned branch/);
  expect(deps.rest).not.toHaveBeenCalled();
  deps.rest.mockResolvedValueOnce(Response.json([{ status: "matched", id, name: "Tea" }]));
  deps.rest.mockResolvedValueOnce(
    Response.json([{ id, barcode: "001", sku: "TEA", is_archived: true }]),
  );
  await expect(lookupClearanceItems(req)).resolves.toEqual({
    matches: [{ status: "matched", id, name: "Tea", barcode: "001", sku: "TEA", archived: true }],
  });
  expect(JSON.parse(deps.rest.mock.calls[0][1].body)).toEqual({
    p_scope: "BRANCH",
    p_scope_id: "A",
    p_rows: req.data.rows,
  });
  deps.rest.mockResolvedValueOnce(Response.json([]));
  await expect(lookupClearanceItems(req)).rejects.toThrow();
});

it("restricts version details to authorized fleet managers and rejects client overrides", async () => {
  const report = {
    checkedAt: new Date().toISOString(),
    total: 1,
    sellers: 1,
    pricing: "ready",
    perItem: "ready",
    large: "ready",
    devices: [
      {
        name: "T1",
        location: "A",
        platform: "pc",
        selling: true,
        version: "1.4.95",
        lastSeen: null,
        issue: "ready",
        token: "secret",
      },
    ],
  };
  const check = (view: "settings" | "marketing") =>
    checkClearanceDevices({ data: { view, target: branch } });
  deps.rest.mockResolvedValue({ ok: true, json: async () => report });
  deps.caller.mockResolvedValueOnce({ ...clerk, kind: "terminal" });
  await expect(check("settings")).rejects.toThrow(/Sign in/);
  deps.caller.mockRejectedValueOnce(new Error("Revoked"));
  await expect(check("marketing")).rejects.toThrow(/Revoked/);
  expect(() =>
    checkClearanceDevices({
      data: { view: "marketing", target: branch, p_details: true } as never,
    }),
  ).toThrow();
  expect(deps.rest).not.toHaveBeenCalled();
  expect((await check("settings")).devices).toEqual([]);
  expect(deps.caller).toHaveBeenLastCalledWith(expect.anything(), {
    permission: "can_manage_terminals",
  });
  const owner = { ...clerk, isSupervisor: true, storeId: null };
  deps.caller.mockResolvedValue(owner);
  expect((await check("marketing")).devices).toEqual([]);
  expect(deps.caller).toHaveBeenLastCalledWith(expect.anything(), {
    permission: "can_manage_promotions",
  });
  expect(JSON.parse(deps.rest.mock.calls.at(-1)![1].body)).toEqual({ p_details: false });
  const details = await check("settings");
  expect(details.devices[0].name).toBe("T1");
  expect(details.devices[0]).not.toHaveProperty("token");
  expect(JSON.parse(deps.rest.mock.calls.at(-1)![1].body)).toEqual({ p_details: true });
  deps.caller.mockResolvedValueOnce({ ...owner, terminalId: "till", storeId: "A" });
  expect((await check("settings")).devices).toEqual([]);
  const management = { ...owner, terminalId: "office", managementDevice: true };
  deps.caller.mockResolvedValueOnce(management);
  expect((await check("settings")).devices).toEqual([]);
  deps.caller.mockResolvedValueOnce(management);
  await expect(check("marketing")).rejects.toThrow(/assigned branch/);
  deps.caller.mockResolvedValueOnce({ ...clerk, storeId: null });
  await expect(check("settings")).rejects.toThrow(/assigned branch/);
  deps.rest.mockResolvedValue({ ok: false });
  await expect(check("settings")).rejects.toThrow(/unavailable/);
});

vi.mock("../pos-caller-auth", () => ({
  getPosCallerAuth: async () => ({ sessionToken: "staff" }),
}));
vi.mock("../hosted-function-client", () => ({
  hostedFunction: (_name: string, direct: unknown) => direct,
}));
it("rechecks selected-item support on each write and fails closed on an incompatible, missing or failed report", async () => {
  const { requireItemSaleClientsReady } = await import("../clearance-client");
  let pricing = "ready";
  deps.rest.mockResolvedValue({
    ok: true,
    json: async () => ({
      checkedAt: new Date().toISOString(),
      pricing,
      total: 1,
      sellers: 1,
      perItem: "unverified",
      large: "unverified",
      devices: [],
    }),
  });
  await requireItemSaleClientsReady("A");
  for (pricing of ["update", "unverified"]) {
    await expect(requireItemSaleClientsReady("A")).rejects.toThrow(/Check selling devices/);
  }
  deps.rest.mockResolvedValueOnce({ ok: false });
  await expect(requireItemSaleClientsReady("A")).rejects.toThrow(/unavailable/);
  expect(deps.rest).toHaveBeenCalledTimes(4);
});
