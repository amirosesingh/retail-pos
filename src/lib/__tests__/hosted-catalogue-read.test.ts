import { afterEach, describe, expect, it, vi } from "vitest";
import { readHostedCataloguePages } from "../catalogue-read";
import { bumpSessionEpoch } from "../session-epoch";

const timeout = { data: null, status: 500, error: { code: "57014", message: "statement timeout" } };
const active = () => true;
const progress = () => {};
afterEach(() => { vi.useRealTimers(); });

describe("hosted catalogue during workspace loading", () => {
  it("keeps each visible product, its receipt membership and cost across short pages", async () => {
    const products = Array.from({ length: 2292 }, (_, i) => ({
      id: String(i + 1).padStart(5, "0"), archived: i < 847, initial_purchase_cost: { cost: i / 100 },
      verified_receiving_catalogue_store_ids: ["shop"],
    }));
    const requests: [string, number, boolean][] = [];
    const result = await readHostedCataloguePages(async (cursor, limit, count) => {
      requests.push([cursor, limit, count]);
      const start = Number(cursor);
      return { data: products.slice(start, start + Math.min(400, limit)), error: null, count: count ? products.length : null };
    }, progress, active);
    expect(requests[0]).toEqual(["", 250, true]);
    expect(requests.slice(1).every(([, limit, count]) => limit === 500 && !count)).toBe(true);
    expect(requests.at(-1)?.[0]).toBe("02292");
    expect(result).toEqual({ data: products, error: null, total: products.length, capped: false });
  });

  it("retries a cancelled opening read without recounting, then resumes after the last accepted ID", async () => {
    vi.useFakeTimers();
    const read = vi.fn()
      .mockResolvedValueOnce(timeout)
      .mockResolvedValueOnce({ data: [{ id: "a" }], error: null })
      .mockResolvedValueOnce(timeout)
      .mockResolvedValueOnce({ data: [{ id: "b" }], error: null })
      .mockResolvedValueOnce({ data: [], error: null });
    const report = vi.fn();
    const loading = readHostedCataloguePages(read, report, active);
    await vi.runAllTimersAsync();
    expect((await loading).data).toEqual([{ id: "a" }, { id: "b" }]);
    expect(read.mock.calls).toEqual([["", 250, true], ["", 125, false], ["a", 500, false], ["a", 250, false], ["b", 250, false]]);
    expect(report.mock.calls).toEqual([[1, null], [2, null]]);
  });

  it("keeps the original timeout and rejects a partial catalogue when retries are exhausted", async () => {
    vi.useFakeTimers();
    const read = vi.fn().mockResolvedValueOnce({ data: [{ id: "a" }], error: null }).mockResolvedValue(timeout);
    const loading = readHostedCataloguePages(read, progress, active);
    await vi.runAllTimersAsync();
    expect(await loading).toMatchObject({ data: null, error: { code: "57014", status: 500 } });
    expect(read.mock.calls).toEqual([["", 250, true], ["a", 500, false], ["a", 250, false], ["a", 125, false]]);
  });

  it("stops immediately on a denied read", async () => {
    const read = vi.fn().mockResolvedValue({ data: null, status: 403, error: { code: "42501", message: "denied" } });
    expect(await readHostedCataloguePages(read, progress, active)).toMatchObject({ data: null, error: { code: "42501" } });
    expect(read).toHaveBeenCalledOnce();
  });

  it("discards an in-flight page when another staff member signs in", async () => {
    const report = vi.fn();
    const result = readHostedCataloguePages(async () => {
      bumpSessionEpoch();
      return { data: [{ id: "old" }], error: null };
    }, report, active);
    await expect(result).rejects.toThrow("superseded");
    expect(report).not.toHaveBeenCalled();
  });

  it("does not retry after sign-out during backoff", async () => {
    vi.useFakeTimers();
    let present = true;
    const read = vi.fn().mockResolvedValue(timeout);
    const loading = readHostedCataloguePages(read, progress, () => present);
    const stopped = expect(loading).rejects.toThrow("superseded");
    await vi.advanceTimersByTimeAsync(1);
    present = false;
    await vi.runAllTimersAsync();
    await stopped;
    expect(read).toHaveBeenCalledOnce();
  });

  it("keeps the capacity guard even on the smaller opening page", async () => {
    const read = vi.fn().mockResolvedValue({ data: [{ id: "x" }], error: null, count: 500001 });
    expect(await readHostedCataloguePages(read, progress, active)).toMatchObject({ data: null, capped: true, total: 500001 });
    expect(read).toHaveBeenCalledOnce();
  });
});
