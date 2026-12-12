import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rest: vi.fn(), fetch: vi.fn() }));
vi.mock("../external-supabase-config", () => ({ supabaseConfig: () => ({ url: "https://example.supabase.co" }) }));
vi.mock("@/core/api/pos-relay.server", () => ({ serviceKey: () => "sb_secret_test", serviceRest: mocks.rest }));

import { staffAuthIdentityStatuses } from "../staff-admin.server";

const linked = "f1000010-0000-4000-8000-000000000001";
const missing = "f1000010-0000-4000-8000-000000000002";
const login = "2026-10-19T00:00:00Z";
const missingRpc = () => Response.json({
  code: "PGRST202", message: "Could not find the function public.staff_auth_identity_status(p_auth_user_ids) in the schema cache",
}, { status: 404 });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => vi.unstubAllGlobals());

it("looks up exactly the requested IDs in one call without per-user Auth requests", async () => {
  mocks.rest.mockResolvedValue(Response.json([
    { auth_user_id: linked, present: true, last_sign_in_at: login, email_confirmed: false, raw_user_meta_data: "must not leak" },
    { auth_user_id: missing, present: false, last_sign_in_at: null, email_confirmed: null },
  ]));
  expect(await staffAuthIdentityStatuses([linked.toUpperCase(), missing, linked])).toEqual(new Map<string, unknown>([
    [linked, { status: "linked", lastSignInAt: login, emailConfirmed: false }],
    [missing, { status: "missing" }],
  ]));
  expect(mocks.rest).toHaveBeenCalledTimes(1);
  expect(mocks.rest).toHaveBeenCalledWith("rpc/staff_auth_identity_status", expect.objectContaining({
    method: "POST", body: JSON.stringify({ p_auth_user_ids: [linked, missing] }),
  }));
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("bounds a larger lookup while sharing one deadline", async () => {
  const ids = Array.from({ length: 101 }, (_, index) => `f1000010-0000-4000-8000-${String(index).padStart(12, "0")}`);
  mocks.rest.mockImplementation(async () => Response.json([]));
  await staffAuthIdentityStatuses(ids);
  const calls = mocks.rest.mock.calls;
  expect(calls.map(([, options]) => JSON.parse(options.body).p_auth_user_ids)).toEqual([ids.slice(0, 100), ids.slice(100)]);
  expect(calls[0][1].signal).toBe(calls[1][1].signal);
});

it("falls back on a definite older schema and preserves exact Auth outcomes", async () => {
  mocks.rest.mockResolvedValue(missingRpc());
  mocks.fetch.mockImplementation(async (url: string) => url.endsWith(linked)
    ? Response.json({ id: linked, last_sign_in_at: login, email_confirmed_at: login })
    : Response.json({ error_code: "user_not_found" }, { status: 404 }));
  expect(await staffAuthIdentityStatuses([linked, missing])).toEqual(new Map<string, unknown>([
    [linked, { status: "linked", lastSignInAt: login, emailConfirmed: true }],
    [missing, { status: "missing" }],
  ]));
  expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual([
    `https://example.supabase.co/auth/v1/admin/users/${linked}`,
    `https://example.supabase.co/auth/v1/admin/users/${missing}`,
  ]);
});

it.each([
  { status: 403, code: "42501", message: "Permission denied" },
  { status: 503, code: "PGRST000", message: "Could not connect" },
  { status: 404, code: "PGRST202", message: "Could not find the function public.other_rpc() in the schema cache" },
])("treats a provider failure as unverified without probing the Auth API", async ({ status, code, message }) => {
  mocks.rest.mockResolvedValue(Response.json({ code, message }, { status }));
  expect(await staffAuthIdentityStatuses([linked])).toEqual(new Map());
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("keeps an ambiguous lookup unverified and skips requests for an empty list", async () => {
  expect(await staffAuthIdentityStatuses([])).toEqual(new Map());
  expect(mocks.rest).not.toHaveBeenCalled();
  mocks.rest.mockResolvedValue(missingRpc());
  mocks.fetch.mockResolvedValue(Response.json({ error_code: "not_supported" }, { status: 404 }));
  expect(await staffAuthIdentityStatuses([linked])).toEqual(new Map());
});
