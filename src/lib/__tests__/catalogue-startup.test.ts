import { afterEach, describe, expect, it, vi } from "vitest";
import { readCataloguePages, readHostedCataloguePages } from "../catalogue-read";
import { withProgressDeadline, workspaceReader } from "../read-retry";
import { bumpSessionEpoch } from "../session-epoch";
import { beginDataReadAttempt } from "../data-read-attempt";

const active = () => true;
const parallel = { parallelRanges: true };
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const products = Array.from({ length: 2285 }, (_, index) => ({
  id: Math.floor((index + 1) * 0xffffffff / 2286).toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000",
  archived: index % 2 === 0, cost: index % 67,
}));
const page = (after: string, limit: number, through?: string) =>
  products.filter(p => p.id > after && (!through || p.id <= through)).slice(0, limit);
afterEach(() => vi.useRealTimers());

describe("catalogue startup", () => {
  it("prioritizes the first requests, bounds reads and skips queued work after logout", async () => {
    const events: number[] = [];
    const release: Array<() => void> = [];
    const slice = workspaceReader({ current: active, progress: vi.fn(), retryOnline: true,
      signal: new AbortController().signal, concurrency: 2 });
    const requests = [1, 2, 3, 4].map(id => slice(async () => {
      events.push(id);
      await new Promise<void>(resume => release.push(resume));
      return { error: null };
    }));
    const results = Promise.allSettled(requests);
    expect(events).toEqual([1, 2]);
    release[0]();
    await requests[0];
    expect(events).toEqual([1, 2, 3]);
    bumpSessionEpoch();
    release[1]();
    release[2]();
    expect((await results).map(x => x.status)).toEqual(["fulfilled", "rejected", "rejected", "rejected"]);
    expect(events).toEqual([1, 2, 3]);
  });
  it("releases a slot on errors without retrying a permission refusal", async () => {
    const slice = workspaceReader({ current: active, progress: vi.fn(), retryOnline: true,
      signal: new AbortController().signal, concurrency: 1 });
    const first = vi.fn(async () => { throw Object.assign(Error("Denied"), { status: 403 }); });
    const denied = slice(first);
    const allowed = slice(async () => ({ data: "ok", error: null }));
    await expect(denied).rejects.toThrow("Denied");
    expect(first).toHaveBeenCalledOnce();
    await expect(allowed).resolves.toMatchObject({ data: "ok" });
  });
  it("loads 2,285 rows once in order, with two bounded readers and one exact count", async () => {
    vi.useFakeTimers();
    const timed = async (parallelRanges: boolean) => {
      let running = 0, peak = 0, counts = 0, probes = 0;
      const seen = new Set<string>();
      const started = Date.now();
      const progress: number[] = [];
      const loading = readHostedCataloguePages(async (after, limit, count, through) => {
        peak = Math.max(peak, ++running);
        if (count) counts++;
        const data = page(after, limit, through);
        if (!data.length) probes++;
        for (const row of data) {
          if (seen.has(row.id)) throw new Error("repeated product");
          seen.add(row.id);
        }
        await wait(200 + data.length * 7);
        running--;
        return { data, count: count ? products.length : null, error: null };
      }, n => progress.push(n), active, { parallelRanges });
      await vi.runAllTimersAsync();
      expect(await loading).toEqual({ data: products, error: null, total: products.length, capped: false });
      expect({ counts, probes, peak }).toEqual({ counts: 1, probes: parallelRanges ? 2 : 1, peak: parallelRanges ? 2 : 1 });
      expect(progress.at(-1)).toBe(products.length);
      expect(progress.every((n,i) => n > (progress[i - 1] ?? 0))).toBe(true);
      return Date.now() - started;
    };
    // 7 sequential requests vs opening + the 1,142-row upper range (including its end probe).
    expect(await timed(false)).toBe(2285 * 7 + 7 * 200);
    expect(await timed(true)).toBe((250 + 1142) * 7 + 5 * 200);
  });

  it("keeps the midpoint, honours short pages and rejects missing range filters", async () => {
    const pivot = "80000000-0000-4000-8000-000000000000";
    const data = [{ id: products[0].id }, { id: pivot }, { id: products.at(-1)!.id }];
    const read = (bounds: boolean) => readHostedCataloguePages(async (after, _limit, _count, through) => ({
      data: data.filter(p => p.id > after && (!bounds || !through || p.id <= through)).slice(0, 1),
      error: null, count: 2000,
    }), vi.fn(), active, parallel);
    expect((await read(true)).data).toEqual(data);
    expect(await read(false)).toMatchObject({ data: null, error: { message: expect.stringContaining("cursor") } });
  });

  it("does not accept a partial success after a denial or going over the shared limit", async () => {
    const denied = { message: "not allowed", code: "42501" };
    const read = (maxRows: number, deny: boolean) => readCataloguePages(async (after, limit, through) =>
      deny && through ? { data: null, error: denied } : { data: page(after, limit, through), count: 1200, error: null },
    vi.fn(), { ...parallel, pageSize: 250, maxRows });
    expect(await read(3000,true)).toMatchObject({ data: null, error: denied });
    expect(await read(1200,false)).toMatchObject({ data: null, capped: true });
    expect(await read(2285,false)).toMatchObject({ total: 2285, capped: false });
  });

  it("never advances either range for a superseded branch", async () => {
    let current = true;
    const progress = vi.fn();
    const read = vi.fn(async (after: string, limit: number, _count: boolean, through?: string) => {
      if (after) current = false;
      return { data: page(after, limit, through), count: 2285, error: null };
    });
    await expect(readHostedCataloguePages(read, progress, () => current, parallel)).rejects.toThrow("superseded");
    expect(progress.mock.calls).toEqual([[250, null]]);
    expect(read.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("retries the failed slice alone, without replaying the catalogue or successful reads", async () => {
    vi.useFakeTimers();
    const slice = workspaceReader({ current: active, progress: vi.fn(), retryOnline: true, signal: new AbortController().signal });
    const catalogue = vi.fn(async (cursor: string) => ({ data: cursor ? [] : products.slice(0, 12), error: null, count: 12 }));
    const settings = vi.fn().mockResolvedValueOnce({ error: { code: "57014", message: "timeout" } }).mockResolvedValue({ error: null });
    const sales = vi.fn().mockResolvedValue({ error: null });
    const load = Promise.all([readHostedCataloguePages(catalogue, vi.fn(), active, parallel), slice(settings), slice(sales)]);
    await vi.runAllTimersAsync();
    expect((await load)[0].total).toBe(12);
    expect(catalogue).toHaveBeenCalledTimes(2); // one page and the empty probe
    expect(settings).toHaveBeenCalledTimes(2);
    expect(sales).toHaveBeenCalledOnce();
  });

  it("cannot publish a completed catalogue if staff change while the last workspace slice is pending", async () => {
    const generation = { current: 0 };
    const attempt = beginDataReadAttempt(generation);
    const read = await readHostedCataloguePages(async cursor => ({
      data: cursor ? [] : products.slice(0, 5), error: null,
    }), vi.fn(), attempt.current, parallel);
    expect(read.total).toBe(5);
    expect(attempt.current()).toBe(true);
    bumpSessionEpoch();
    expect(attempt.current()).toBe(false);
    expect(beginDataReadAttempt(generation).current()).toBe(true);
  });

  it("never retries a permission denial or publishes an old staff member's slice", async () => {
    const slice = workspaceReader({ current: active, progress: vi.fn(), retryOnline: true, signal: new AbortController().signal });
    const denial = { error: { code: "42501", message: "denied" } };
    const read = vi.fn(async () => denial);
    expect(await slice(read)).toBe(denial);
    expect(read).toHaveBeenCalledOnce();
    const httpDenied = vi.fn(async () => ({ status: 403, error: { message: "network error" } }));
    expect(await slice(httpDenied)).toMatchObject({ status: 403 });
    expect(httpDenied).toHaveBeenCalledOnce();
    await expect(slice(async () => { bumpSessionEpoch(); return { error: null }; })).rejects.toThrow("superseded");
    await expect(slice(read)).rejects.toThrow("superseded");
    expect(read).toHaveBeenCalledOnce();
  });
});

describe("workspace deadline", () => {
  it("keeps loading past 12, 15 and 60 seconds while pages arrive", async () => {
    vi.useFakeTimers();
    const result = withProgressDeadline(async progress => {
      for (const n of [250, 750, 1250]) { await wait(25000); progress(n); }
      return "complete";
    }, 60000);
    const ready = expect(result).resolves.toBe("complete");
    await vi.runAllTimersAsync();
    await ready;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails after one idle minute even if a retry reports the same rows", async () => {
    vi.useFakeTimers();
    const result = withProgressDeadline(async progress => {
      await wait(5000); progress(20);
      await wait(45000); progress(20);
      await new Promise(() => {});
    }, 60000);
    const error = expect(result).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(65000);
    await error;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels an obsolete read, cleans up timers and ignores late progress", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const result = withProgressDeadline(async progress => {
      await wait(21000); progress(250);
    }, 60000, controller.signal);
    const error = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await error;
    await vi.advanceTimersByTimeAsync(21000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
