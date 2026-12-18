import { beforeEach, describe, expect, it, vi } from "vitest";

const relay = vi.hoisted(() => ({
  verifyRelayCaller: vi.fn(),
  resolveRelayScope: vi.fn(),
  serviceRest: vi.fn(),
  RelayAuthenticationError: class extends Error {},
}));
vi.mock("@/core/api/pos-relay.server", () => relay);
vi.mock("@/core/api/relay-policy.server", () => relay);

import { Route } from "@/routes/api/v1/pos/activity-preferences";

const post = (Route as unknown as {
  options: { server: { handlers: { POST(input: { request: Request }): Promise<Response> } } };
}).options.server.handlers.POST;

const list = (filter: Record<string, unknown> = {}) => post({
  request: new Request("https://pos.example/api/v1/pos/activity-preferences", {
    method: "POST",
    body: JSON.stringify({
      action: "list", sessionToken: "test-session", storeId: "shop-a", limit: 200, offset: 0,
      from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z", ...filter,
    }),
  }),
});

const scope = {
  staffUserId: "operator", storeId: "shop-a", role: "supervisor",
  branchRestricted: true, isSupervisor: true, permissions: {},
};
const cursor = "2026-12-15T00:00:01.123456+00:00";

beforeEach(() => {
  vi.resetAllMocks();
  relay.verifyRelayCaller.mockResolvedValue({ kind: "staff" });
  relay.resolveRelayScope.mockResolvedValue(scope);
  relay.serviceRest.mockImplementation(async () => Response.json([]));
});

describe("activity bell refresh", () => {
  it("reuses the database timestamp from the first page and retains the exact bounds on retry", async () => {
    const event = { id: "first", store_id: "shop-a", created_at: cursor };
    const privateEvent = { ...event, id: "private", meta: { audience_user_ids: ["someone-else"] } };
    relay.serviceRest.mockResolvedValueOnce(Response.json([event, privateEvent]));
    const first = await list({ sortDirection: "desc" });
    expect(first.status).toBe(200);
    const { rows } = await first.json();
    expect(rows).toEqual([event]);
    const next = { from: rows[0].created_at, to: "2026-12-18T08:00:05.000+08:00", sortDirection: "asc" };
    relay.serviceRest.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await list(next)).status).toBe(503);
    expect((await list(next)).status).toBe(200);
    for (const [path] of relay.serviceRest.mock.calls.slice(1)) {
      const params = new URL(path, "https://db.example/").searchParams;
      expect(params.getAll("created_at")).toEqual([`gte.${cursor}`, `lte.${next.to}`]);
      expect(params.get("store_id")).toBe("eq.shop-a");
      expect(params.get("order")).toBe("created_at.asc,id.asc");
    }
  });

  it("accepts an unmodified UTC offset from the hosted bell with a Z end time", async () => {
    expect((await list({ from: "2026-12-15T00:00:01.123+00:00" })).status).toBe(200);
  });

  it.each([
    "2026-12-15T00:00:01", "2026-02-30T00:00:00Z", "2026-12-15T00:00:01+25:00",
    "2026-12-15T00:00:01+08:60", "not-a-date", `${cursor}&store_id=eq.shop-b`,
  ])("rejects an invalid time or extra filter before any data access (%s)", async (invalid) => {
    expect((await list({ from: invalid })).status).toBe(400);
    expect((await list({ to: invalid })).status).toBe(400);
    expect(relay.verifyRelayCaller).not.toHaveBeenCalled();
    expect(relay.serviceRest).not.toHaveBeenCalled();
  });

  it("still rejects foreign branches, stale sessions and invalid credentials", async () => {
    expect((await list({ from: cursor, storeId: "shop-b" })).status).toBe(403);
    relay.resolveRelayScope.mockResolvedValueOnce({ ...scope, stale: true });
    expect((await list({ from: cursor })).status).toBe(403);
    relay.verifyRelayCaller.mockRejectedValueOnce(new relay.RelayAuthenticationError());
    expect((await list({ from: cursor })).status).toBe(401);
    expect(relay.serviceRest).not.toHaveBeenCalled();
  });
});
