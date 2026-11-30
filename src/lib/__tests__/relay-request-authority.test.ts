import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveRelayScope } from "@/core/api/relay-policy.server";
import { withRelayRequest } from "@/core/api/relay-request-context.server";
import server from "@/server";

const { rest, verifyCaller } = vi.hoisted(() => ({ rest: vi.fn(), verifyCaller: vi.fn() }));
vi.mock("@/core/api/pos-relay.server", () => ({
  serviceRest: rest,
  verifyRelayCaller: verifyCaller,
  RelayAuthenticationError: class extends Error {},
}));
vi.mock("@tanstack/react-start/server-entry", async () => {
  const { Route } = await import("@/routes/api/v1/pos/activity-preferences");
  const post = (Route as unknown as { options: { server: { handlers: {
    POST: (input: { request: Request }) => Promise<Response>;
  } } } }).options.server.handlers.POST;
  return { default: { fetch: (request: Request) => post({ request }) } };
});

const caller = { kind: "staff", label: "Staff", authUserId: "auth-subject" } as const;
const account = { id: "row", user_id: "staff", full_name: "Staff", role: "staff", is_active: true };

const activityRequest = () => new Request("https://example.invalid/api/v1/pos/activity-preferences", {
  method: "POST",
  body: JSON.stringify({ action: "list", limit: 1 }),
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

beforeEach(() => {
  rest.mockReset();
  verifyCaller.mockReset().mockResolvedValue(caller);
});

describe("hosted relay account authority", () => {
  it("reads authority independently for overlapping activity requests with the same subject", async () => {
    const firstStarted = deferred<void>();
    const firstAccount = deferred<Response>();
    const seenBranches: string[] = [];
    let reads = 0;
    rest.mockImplementation((path: string) => {
      if (path.startsWith("app_users?")) {
        reads += 1;
        if (reads === 1) {
          firstStarted.resolve();
          return firstAccount.promise;
        }
        return Response.json([{ ...account, store_id: "branch-b" }]);
      }
      expect(path.startsWith("activity_events?")).toBe(true);
      seenBranches.push(new URL(path, "https://example.invalid").searchParams.get("store_id") ?? "");
      return Response.json([]);
    });
    const first = server.fetch(activityRequest(), undefined, undefined);
    await firstStarted.promise;
    const second = server.fetch(activityRequest(), undefined, undefined);
    try {
      await vi.waitFor(() => expect(reads).toBe(2));
      expect((await second).status).toBe(200);
      expect(seenBranches).toEqual(["eq.branch-b"]);
    } finally {
      firstAccount.resolve(Response.json([{ ...account, store_id: "branch-a" }]));
      await Promise.allSettled([first, second]);
    }
    expect((await first).status).toBe(200);
    expect(seenBranches).toEqual(["eq.branch-b", "eq.branch-a"]);
  });

  it("coalesces only pending reads in the same request and checks for revocation on the next read", async () => {
    rest.mockImplementationOnce(() => Response.json([{ ...account, store_id: "branch-a" }]));
    rest.mockImplementationOnce(() => Response.json([{ ...account, is_active: false }]));
    const readInRequest = withRelayRequest(async () => {
      const scopes = await Promise.all([resolveRelayScope(caller), resolveRelayScope(caller)]);
      expect(scopes.map(scope => scope.storeId)).toEqual(["branch-a", "branch-a"]);
      expect(rest).toHaveBeenCalledOnce();
      await expect(resolveRelayScope(caller)).rejects.toThrow("Active staff account required");
      expect(rest).toHaveBeenCalledTimes(2);
    });
    await readInRequest();
  });
});
