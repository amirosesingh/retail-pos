import { afterEach, expect, it, vi } from "vitest";
import { readHostedCataloguePages } from "../catalogue-read";
const timeout = { data: null, status: 500, error: { code: "57014", message: "statement timeout" } };
afterEach(() => vi.useRealTimers());
it("does not permanently shrink every subsequent page when only the opening count times out", async () => {
  vi.useFakeTimers();
  const products = Array.from({ length: 5000 }, (_, i) => ({ id: String(i+1).padStart(5, "0"), price: i, stock: i % 7 }));
  const read = vi.fn(async (cursor: string, limit: number, count: boolean) => {
    if (count) return timeout;
    return { data: products.slice(Number(cursor), Number(cursor)+limit), error: null, count: null };
  });
  const result = readHostedCataloguePages(read, () => {}, () => true);
  await vi.runAllTimersAsync();
  expect(await result).toMatchObject({ data: products, error: null, total: 5000, capped: false });
  expect(read.mock.calls.slice(0, 2)).toEqual([["", 250, true], ["", 125, false]]);
  expect(read.mock.calls.slice(2).every(([, limit, count]) => limit === 500 && !count)).toBe(true);
  expect(read.mock.calls.at(-1)?.[0]).toBe("05000");
  expect(read.mock.calls.length).toBeLessThan(15);
});

it("still shrinks subsequent pages after a genuine uncounted timeout", async () => {
  vi.useFakeTimers();
  const read = vi.fn()
    .mockResolvedValueOnce(timeout).mockResolvedValueOnce(timeout)
    .mockResolvedValueOnce({data: [{id:"a"}],error:null})
    .mockResolvedValueOnce({data:[{id:"b"}],error:null})
    .mockResolvedValueOnce({data:[],error:null});
  const loading = readHostedCataloguePages(read, () => {}, () => true);
  await vi.runAllTimersAsync();
  expect((await loading).data).toEqual([{id:"a"},{id:"b"}]);
  expect(read.mock.calls).toEqual([["",250,true],["",125,false],["",62,false],["a",62,false],["b",62,false]]);
});
