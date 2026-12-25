import { afterEach, expect, it, vi } from "vitest";
import { readWorkspaceCatchup } from "../read-retry";
import { createScopedReadFlight } from "../data-read-attempt";
import { readHostedCataloguePages } from "../catalogue-read";

afterEach(() => vi.useRealTimers());

it("coalesces the same background read and selects the online batched path", async () => {
  const flight = createScopedReadFlight<string>();
  const work = vi.fn(() => readWorkspaceCatchup(true, () => true, async attempt => {
    expect(attempt.retryOnline).toBe(true);
    expect(attempt.current()).toBe(true);
    return "ok";
  }));
  const results = await Promise.all([flight.read("A", work), flight.read("A", work)]);
  expect(results).toEqual(["ok", "ok"]);
  expect(work).toHaveBeenCalledOnce();
});

it("keeps local SQL on its original route", async () => {
  expect(await readWorkspaceCatchup(false, () => true, async attempt => attempt.retryOnline)).toBe(false);
});

it("abandons a stale result when the session or branch changes", async () => {
  let current = true;
  await expect(readWorkspaceCatchup(true, () => current, async attempt => {
    current = false;
    expect(attempt.current()).toBe(false);
    return "earlier";
  })).rejects.toMatchObject({ name: "AbortError" });
});

it("releases the transport on the 60 second read deadline", async () => {
  vi.useFakeTimers();
  const abort = vi.fn();
  const result = readWorkspaceCatchup(true, () => true, attempt => {
    attempt.signal.addEventListener("abort", abort);
    return new Promise(() => {});
  }).catch(error => error);
  await vi.advanceTimersByTimeAsync(60_001);
  expect(await result).toMatchObject({ name: "TimeoutError" });
  expect(abort).toHaveBeenCalledOnce();
});

it("does not replay the whole catalogue on access denial", async () => {
  const deny = vi.fn(async () => ({ data: null, error: { code: "42501", message: "denied" }, status: 403 }));
  const result = await readWorkspaceCatchup(true, () => true, attempt =>
    readHostedCataloguePages(deny, attempt.progress, attempt.current, { parallelRanges: attempt.retryOnline }));
  expect(result.error).toMatchObject({ code: "42501" });
  expect(deny).toHaveBeenCalledOnce();
});
