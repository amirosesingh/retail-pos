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
import { lookupClearanceItems, saveClearance } from "../clearance.functions";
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
