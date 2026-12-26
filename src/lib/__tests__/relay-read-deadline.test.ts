import { afterEach, expect, it, vi } from "vitest";
import { serviceRest, verifyRelayCaller, RelayAuthenticationError } from "@/core/api/pos-relay.server";
import { DesktopAdoptionUnavailableError } from "../desktop-adoption-availability.server";

vi.mock("@/lib/external-supabase-config", () => ({
  runtimeEnvValue: () => "synthetic",
  supabaseConfig: () => ({ url: "https://example.invalid", key: "placeholder" }),
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function stalledFetch() {
  const deadline = new AbortController();
  const schedule = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const transport = vi.fn(async (_url: string, init: RequestInit) => {
    if (!init.signal) throw new Error("Missing deadline");
    init.signal.throwIfAborted();
    const signal = init.signal;
    return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  vi.stubGlobal("fetch", transport);
  return { deadline, schedule, transport };
}

it.each(["GET", "HEAD"])("bounds a stalled %s and preserves timeout identity without a replay", async method => {
  const { deadline, schedule, transport } = stalledFetch();
  const error = new DOMException("synthetic", "TimeoutError");
  const result = serviceRest("stores", { method });
  deadline.abort(error);
  await expect(result).rejects.toBe(error);
  expect(schedule).toHaveBeenCalledWith(30_000);
  expect(transport).toHaveBeenCalledOnce();
});
it("keeps earlier cancellation even with a longer read deadline", async () => {
  const { transport } = stalledFetch();
  const caller = new AbortController();
  const result = serviceRest("stores", { signal: caller.signal });
  caller.abort();
  await expect(result).rejects.toBe(caller.signal.reason);
  expect(transport).toHaveBeenCalledOnce();
});
it.each([true, false])("distinguishes an unavailable identity check from a denial (strict %s)", async strictAvailability => {
  const { deadline, transport } = stalledFetch();
  const result = verifyRelayCaller({ accessToken: "synthetic" }, { strictAvailability });
  const timeout = new DOMException("synthetic", "TimeoutError");
  deadline.abort(timeout);
  if (strictAvailability) await expect(result).rejects.toBeInstanceOf(DesktopAdoptionUnavailableError);
  else await expect(result).rejects.toBe(timeout);
  expect(transport).toHaveBeenCalledOnce();
});

it("preserves a definitive identity refusal and does not retry it", async () => {
  const transport = vi.fn(async () => new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", transport);
  await expect(verifyRelayCaller({ accessToken: "synthetic" }, { strictAvailability: true }))
    .rejects.toBeInstanceOf(RelayAuthenticationError);
  expect(transport).toHaveBeenCalledOnce();
});

it("preserves the caller's write signal and never retries uncertain writes", async () => {
  const signal = new AbortController().signal;
  const error = new Error("Synthetic dropped response");
  const transport = vi.fn(async (_url: string, _init: RequestInit) => { throw error; });
  vi.stubGlobal("fetch", transport);
  await expect(serviceRest("rpc/test", { method: "POST", signal })).rejects.toBe(error);
  expect(transport).toHaveBeenCalledOnce();
  expect(transport.mock.calls[0][1].signal).toBe(signal);
});
