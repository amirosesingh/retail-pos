/**
 * The launch order a till and a phone must follow:
 * saved connection restored → connection proven → registration → sign-in.
 *
 * These tests pin the two ordering rules that used to break it: the connection
 * check must wait for the device's saved connection, and a single slow answer
 * must not be recorded as "cannot be reached".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hydrateProfile = vi.fn(async () => {
  order.push("profile");
});
const order: string[] = [];
let queryImpl: () => Promise<{ error: { message: string } | null }>;
let stopMonitor: (() => void) | undefined;

vi.mock("@/lib/connection-profile", () => ({
  awaitProfileHydrated: () => hydrateProfile(),
  hydrateConnectionProfile: () => hydrateProfile(),
}));

vi.mock("@/core/activation/terminal-tokens", () => ({
  hydrateTerminalConfig: async () => {
    order.push("terminal");
  },
}));

vi.mock("@/lib/external-supabase-config", () => ({
  hasSupabaseConfig: () => true,
  supabaseConfig: () => ({ url: "https://operator-project.test", key: "sb_publishable_test" }),
}));

vi.mock("@/lib/session-expiry", () => ({
  clearConnectivityIssue: vi.fn(),
}));

vi.mock("@/integrations/supabase/external-client", () => ({
  supabaseExternal: {
    from: () => { throw new Error("Public startup probes must not consult the staff Auth client"); },
  },
}));

describe("start-up connection check", () => {
  beforeEach(() => {
    vi.resetModules();
    order.length = 0;
    hydrateProfile.mockClear();
    queryImpl = async () => ({ error: null });
    stopMonitor = undefined;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://operator-project.test/rest/v1/public_flags?select=key&limit=1");
      expect(new Headers(init?.headers).get("apikey")).toBe("sb_publishable_test");
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      order.push("query");
      const { error } = await queryImpl();
      if (error && /network error|failed to fetch/i.test(error.message)) throw new TypeError(error.message);
      return error
        ? Response.json(error, { status: /invalid api key/i.test(error.message) ? 401 : 503 })
        : Response.json([]);
    }));
  });

  afterEach(() => {
    stopMonitor?.();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("waits for the device's saved connection before probing", async () => {
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    await health.checkHealth(true);
    expect(order.indexOf("profile")).toBeLessThan(order.indexOf("query"));
    expect(health.cloudVerdict()).toBe("verified");
  });

  it("retries once before calling a slow connection unreachable", async () => {
    let calls = 0;
    queryImpl = async () => {
      calls += 1;
      return calls === 1 ? { error: { message: "network error" } } : { error: null };
    };
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    const report = await health.checkHealth(true);
    expect(calls).toBe(2);
    expect(report.cloud).toBe(true);
    expect(health.cloudVerdict()).toBe("verified");
  });

  it("reports a refused key as a configuration fault, not as offline", async () => {
    queryImpl = async () => ({ error: { message: "Invalid API key" } });
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    await health.checkHealth(true);
    expect(health.cloudVerdict()).toBe("rejected");
  });

  it("does not let an expired probe overwrite a newer successful retry", async () => {
    vi.useFakeTimers();
    let finishExpired!: (value: { error: { message: string } }) => void;
    let calls = 0;
    queryImpl = () => {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => {
          finishExpired = resolve;
        });
      }
      return Promise.resolve({ error: null });
    };
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    const reportPromise = health.checkHealth(true);
    await vi.advanceTimersByTimeAsync(15_000);
    const report = await reportPromise;
    expect(report.cloud).toBe(true);
    expect(health.cloudVerdict()).toBe("verified");

    finishExpired({ error: { message: "Invalid API key" } });
    await Promise.resolve();
    expect(health.cloudVerdict()).toBe("verified");
  });

  it("pauses hidden health polling and checks again on foreground", async () => {
    vi.useFakeTimers();
    const browserWindow = new EventTarget();
    const browserDocument = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("window", browserWindow);
    vi.stubGlobal("document", browserDocument);
    if (typeof CustomEvent === "undefined")
      vi.stubGlobal("CustomEvent", class extends Event {});
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache(); health.resetConnectivity();
    stopMonitor = health.startConnectivityMonitor();
    await health.heartbeat();
    const before = order.filter(value => value === "query").length;
    browserDocument.visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(order.filter(value => value === "query")).toHaveLength(before);
    browserDocument.visibilityState = "visible";
    browserDocument.dispatchEvent(new Event("visibilitychange"));
    await health.heartbeat();
    expect(order.filter(value => value === "query").length).toBeGreaterThan(before);
  });
  it("does not grace a definitive credential rejection after being online", async () => {
    vi.useFakeTimers();
    const browserWindow = new EventTarget();
    const browserDocument = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("window", browserWindow);
    vi.stubGlobal("document", browserDocument);
    if (typeof CustomEvent === "undefined") {
      vi.stubGlobal(
        "CustomEvent",
        class<T = unknown> extends Event {
          detail: T | undefined;
          constructor(name: string, init?: CustomEventInit<T>) {
            super(name);
            this.detail = init?.detail;
          }
        },
      );
    }
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    health.resetConnectivity();
    stopMonitor = health.startConnectivityMonitor();
    await health.heartbeat();
    // A browser can present the login form as soon as the real probe succeeds.
    expect(health.connectivity()).toBe("online");
    await vi.advanceTimersByTimeAsync(health.MIN_CONNECTING_MS);
    expect(health.connectivity()).toBe("online");

    queryImpl = async () => ({ error: { message: "Invalid API key" } });
    await health.heartbeat();
    expect(health.cloudVerdict()).toBe("rejected");
    expect(health.connectivity()).toBe("offline");
  });

  it("only reports the first probe as done once it has settled", async () => {
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    expect(health.hasProbedCloud()).toBe(false);
    await health.checkHealth(true);
    expect(health.hasProbedCloud()).toBe(true);
  });
  it("shares one in-flight probe between startup checks and the heartbeat", async () => {
    let complete!: (value: { error: null }) => void;
    let calls = 0;
    queryImpl = () => {
      calls++;
      return new Promise((resolve) => {
        complete = resolve;
      });
    };
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    const startup = health.checkHealth(true);
    const heartbeat = health.heartbeat();
    await vi.waitFor(() => expect(calls).toBe(1));
    complete({ error: null });
    expect((await startup).cloud).toBe(true);
    await heartbeat;
    expect(calls).toBe(1);
    expect(health.cloudVerdict()).toBe("verified");
  });

  it("lets the initial heartbeat recover from a transient failure before blocking startup", async () => {
    let calls = 0;
    queryImpl = async () =>
      ++calls === 1 ? { error: { message: "network error" } } : { error: null };
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    await health.heartbeat();
    expect(calls).toBe(2);
    expect(health.cloudVerdict()).toBe("verified");
  });

  it("does not turn a slow first heartbeat into a timeout page when its retry succeeds", async () => {
    vi.useFakeTimers();
    let calls = 0;
    queryImpl = () => (++calls === 1 ? new Promise(() => {}) : Promise.resolve({ error: null }));
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    const heartbeat = health.heartbeat();
    await vi.advanceTimersByTimeAsync(15_000);
    await heartbeat;
    expect(calls).toBe(2);
    expect(health.cloudVerdict()).toBe("verified");
    expect(health.cloudDiagnosis().issue).toBe("none");
  });
  it("allows a warm web connection to answer after five seconds", async () => {
    vi.useFakeTimers();
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache();
    await health.checkHealth(true);
    let calls = 0;
    queryImpl = () => {
      calls++;
      return new Promise((resolve) => setTimeout(() => resolve({ error: null }), 6_000));
    };
    let finished = false;
    const check = health.checkHealth(true).then((report) => {
      finished = true;
      return report;
    });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(finished).toBe(true);
    expect((await check).cloud).toBe(true);
    expect(calls).toBe(1);
  });
  it("retries automatically on resume and coalesces overlapping lifecycle events", async () => {
    vi.useFakeTimers();
    const browser = new EventTarget();
    Object.assign(browser, { dispatchEvent: browser.dispatchEvent.bind(browser), setTimeout, clearTimeout, setInterval, clearInterval });
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("window", browser); vi.stubGlobal("document", doc);
    vi.stubGlobal("navigator", { onLine: true });
    const health = await import("@/core/activation/connection-health");
    health.resetHealthCache(); health.resetConnectivity();
    stopMonitor = health.startConnectivityMonitor(60000);
    await vi.advanceTimersByTimeAsync(1600);
    expect(health.connectivity()).toBe("online");
    let calls = 0;
    queryImpl = async () => ({ error: ++calls <= 2 ? { message: "Failed to fetch" } : null });
    browser.dispatchEvent(new Event("focus")); browser.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(12000);
    expect(health.connectivity()).toBe("online"); expect(calls).toBeGreaterThanOrEqual(3);
  });

});
