import { beforeEach, expect, it, vi } from "vitest";

const relay = vi.hoisted(() => ({ verifyRelayCaller: vi.fn(), serviceRest: vi.fn() }));
vi.mock("@/core/api/pos-relay.server", () => relay);
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    validator: (validate: (value: unknown) => unknown) => ({
      handler: (handle: (input: unknown) => unknown) => (request: { data: unknown }) =>
        handle({ data: validate(request.data) }),
    }),
  }),
}));

import { checkClearanceDevices, lookupClearanceItems, saveClearance } from "../clearance.functions";
import { campaignSupport } from "../clearance-devices";

const branch = { scope: "BRANCH" as const, scopeId: "A" };
const other = { ...branch, scopeId: "B" };
const cluster = { scope: "CLUSTER" as const, scopeId: "group" };
const id = "10000000-0000-4000-8000-000000000001";
const auth = { accessToken: "synthetic-web-session" };
const edit = {
  id,
  previous: null,
  target: branch,
  value: {
    name: "Summer",
    active: true,
    percent: 30,
    revision: id,
    startsAt: null,
    endsAt: null,
    productIds: [id],
  },
};
const user = {
  id,
  is_active: true,
  role: "cashier",
  store_id: "A",
  permissions: { can_manage_promotions: true },
};
const summary = {
  checkedAt: new Date().toISOString(),
  devices: [],
  sellers: 0,
  total: 0,
  pricing: "not_required",
  perItem: "not_required",
  large: "not_required",
};
const check = () => checkClearanceDevices({ data: { ...auth, view: "marketing", target: branch } });
const save = () => saveClearance({ data: { ...auth, edit } });
const operations = () => relay.serviceRest.mock.calls.filter(([url]) => url.startsWith("rpc/"));

beforeEach(() => {
  vi.resetAllMocks();
  relay.verifyRelayCaller.mockResolvedValue({
    kind: "staff",
    authUserId: "verified-staff",
    label: "staff",
  });
  relay.serviceRest.mockImplementation(async (url: string) => {
    if (url.startsWith("app_users?auth_user_id=eq.verified-staff&")) return Response.json([user]);
    if (url === "rpc/pos_clearance_device_status_v1") return Response.json(summary);
    if (url === "rpc/pos_save_clearance_campaign_v3") return Response.json(true);
    throw new Error("Unexpected web request");
  });
});

it("uses account and branch authority without a terminal token for a web-only shop", async () => {
  const status = await check();
  expect(campaignSupport(status, "item_limits", 1001).canEnable).toBe(true);
  await expect(save()).resolves.toEqual({ ok: true });
  expect(operations()).toHaveLength(2);
  expect(JSON.parse(operations()[1][1].body)).toMatchObject({ p_actor: id, p_target: branch });
  for (const [request] of relay.verifyRelayCaller.mock.calls) {
    expect(request.accessToken).toBe(auth.accessToken);
    expect(request.terminalToken).toBeUndefined();
    expect(request.deviceBindingProof).toBeUndefined();
  }
  await expect(
    checkClearanceDevices({ data: { ...auth, view: "settings", target: branch } }),
  ).rejects.toThrow(/permission/);
});
it("rejects unassigned branches, cluster selection and moves before accessing campaign data", async () => {
  for (const target of [other, cluster]) {
    await expect(
      checkClearanceDevices({ data: { ...auth, view: "marketing", target } }),
    ).rejects.toThrow(/assigned branch/);
    await expect(
      lookupClearanceItems({ data: { ...auth, target, rows: [{ name: "Tea" }] } }),
    ).rejects.toThrow(/assigned branch/);
    await expect(saveClearance({ data: { ...auth, edit: { ...edit, target } } })).rejects.toThrow(
      /assigned branch/,
    );
    await expect(
      saveClearance({
        data: { ...auth, edit: { ...edit, previous: { ...target, revision: id } } },
      }),
    ).rejects.toThrow(/assigned branch/);
  }
  expect(operations()).toEqual([]);
});
it("checks the active account again at save even if compatibility already passed", async () => {
  await check();
  for (const row of [
    { ...user, is_active: false },
    { ...user, permissions: {} },
    { ...user, store_id: "B" },
  ]) {
    relay.serviceRest.mockResolvedValueOnce(Response.json([row]));
    await expect(save()).rejects.toThrow(/account|permission|assigned branch/);
  }
  relay.verifyRelayCaller.mockRejectedValueOnce(new Error("Session expired"));
  await expect(save()).rejects.toThrow(/expired/);
  expect(operations()).toHaveLength(1);
});
it("does not let the web path override a bound till's location", async () => {
  relay.verifyRelayCaller.mockResolvedValue({
    kind: "staff",
    authUserId: "verified-staff",
    terminalId: "registered-pc",
    storeId: "B",
  });
  await expect(check()).rejects.toThrow(/different branch/);
  await expect(save()).rejects.toThrow(/different branch/);
  expect(operations()).toEqual([]);
});
