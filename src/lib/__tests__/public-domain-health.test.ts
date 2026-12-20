import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/external-client", () => ({ supabaseExternal: {} }));
vi.mock("../business-storage", () => ({ readBusinessValue: () => null, writeBusinessValue: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const stable = { member: "member.luckycharmsdnbhd.com", redeem: "redeem.luckycharmsdnbhd.com" };
const path = "/.well-known/retail-pos-health";

describe("public domain diagnostics", () => {
  it.each(["beta", "stable"])("verifies the %s hosts through the app Worker without fetching customer pages", async channel => {
    vi.stubEnv("VITE_POS_RELEASE_CHANNEL", channel);
    vi.stubGlobal("navigator", { onLine: true });
    const { releasePublicHosts } = await import("../release-public-hosts");
    const { checkDomain } = await import("../system-health");
    const { default: server } = await import("../../server");
    const { contentSecurityPolicy } = await import("../web-security-headers");
    const hosts = releasePublicHosts(stable);
    const connect = contentSecurityPolicy().split("; ").find(s => s.startsWith("connect-src "))?.split(" ");
    const fetch = vi.fn(async (input: string, init: RequestInit) =>
      server.fetch(new Request(input, init), {}, {}));
    vi.stubGlobal("fetch", fetch);
    for (const role of ["member", "redeem"] as const) {
      const origin = "https://" + (channel === "beta" ? "beta-" : "") + stable[role];
      expect(connect).toContain(origin);
      expect(connect).not.toContain("https://" + (channel === "beta" ? "" : "beta-") + stable[role]);
      const result = await checkDomain(hosts[role] + "/join?ignored=private", role);
      expect(result).toMatchObject({ state: "ok", url: origin });
      expect(fetch).toHaveBeenLastCalledWith(origin + path, expect.objectContaining({
        method: "HEAD", mode: "cors", redirect: "error", credentials: "omit",
        referrerPolicy: "no-referrer", cache: "no-store",
      }));
      const response = await fetch.mock.results.at(-1)?.value as Response;
      expect(response.status).toBe(204);
      expect(response.body).toBeNull();
      expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(response.headers.get("Access-Control-Expose-Headers")).toBe("X-Retail-POS-Health");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("X-Retail-POS-Health")).toBe("v1-" + channel);
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["GET", "POST"])("rejects %s and adds no access to customer documents", async method => {
    const { default: server } = await import("../../server");
    const { withWebSecurityHeaders } = await import("../web-security-headers");
    const response = await server.fetch(new Request("https://" + stable.member + path, { method }), {}, {});
    expect(response.status).toBe(405);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(withWebSecurityHeaders(new Response("customer")).headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  it.each([[200, ""], [204, ""], [204, "v1-beta"], [500, "v1-stable"]] as const)(
    "does not claim availability from HTTP %i with marker '%s'", async (status, marker) => {
      vi.stubEnv("VITE_POS_RELEASE_CHANNEL", "stable");
      vi.stubGlobal("navigator", { onLine: true });
      const { checkDomain } = await import("../system-health");
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, {
        status, headers: { "X-Retail-POS-Health": marker },
      })));
      expect(await checkDomain(stable.member, "Member")).toMatchObject({ state: "degraded" });
    },
  );

  it("avoids requests while offline or for invalid addresses", async () => {
    const { checkDomain } = await import("../system-health");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("navigator", { onLine: false });
    expect((await checkDomain(stable.member, "Member")).state).toBe("degraded");
    expect((await checkDomain("", "Redeem")).state).toBe("down");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("distinguishes a bounded timeout from a failed or redirected request", async () => {
    const { checkDomain } = await import("../system-health");
    vi.stubGlobal("navigator", { onLine: true });
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new TypeError("network"))
      .mockImplementationOnce((_url, { signal }) => new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)))));
    const failed = await checkDomain(stable.member, "Member");
    expect(failed.state).toBe("down");
    expect(failed.detail).not.toContain("timed out");
    const pending = checkDomain(stable.member, "Member");
    await vi.advanceTimersByTimeAsync(6000);
    expect(await pending).toMatchObject({ state: "down", detail: expect.stringContaining("timed out") });
    expect(vi.getTimerCount()).toBe(0);
  });
});
