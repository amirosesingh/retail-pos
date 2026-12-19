import { expect, it, vi } from "vitest";
import { readShopPages } from "../home-shop-pages";
import { bumpSessionEpoch } from "../session-epoch";

const ids = Array.from({ length: 151 }, (_, i) => String(i));

it("keeps every page scoped and retains every shop across a large directory", async () => {
  const rows = ids.flatMap(id => Array.from({ length: 20 }, () => id));
  const result = await readShopPages(ids, async (group, start, end) => {
    const scoped = rows.filter(id => group!.includes(id));
    return { data: scoped.slice(start, end + 1), count: scoped.length, error: null };
  });
  expect(result.data).toEqual(rows);
  expect(result.total).toBe(rows.length);
});

it("discards earlier groups on errors, incomplete counts or identity changes", async () => {
  for (const failure of [{ data: null, error: { message: "Denied" } }, { data: [], count: 1, error: null }]) {
    const read = vi.fn().mockResolvedValueOnce({ data: ["A"], count: 1, error: null }).mockResolvedValue(failure);
    const result = await readShopPages(ids, read);
    expect(result.data).toBeNull();
    expect(result.error).toBeTruthy();
  }
  const read = vi.fn(async () => {
    bumpSessionEpoch();
    return { data: [], count: 0, error: null };
  });
  await expect(readShopPages(ids, read)).rejects.toThrow(/session changed/);
  expect(read).toHaveBeenCalledOnce();
});
