import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { readPricePages, workspacePageProgress } from "../scoped-price-pages";
import { applyScopedProductPrices, rowToProduct } from "@/core/api/pos-db";

const rows = Array.from({ length: 5501 }, (_, i) => ({
  scope: "BRANCH", scope_id: "A", key: `product_price:${i.toString().padStart(5, "0")}`,
  value: { selling_price: 95 },
}));

describe("complete price evidence", () => {
  it("covers the final shop override under smaller PostgREST limits", async () => {
    const page = vi.fn(async (from: number, to: number) => ({
      data: rows.slice(from, Math.min(to + 1, from + 241)), error: null, count: rows.length,
    }));
    const result = await readPricePages(page);
    expect(result.data).toEqual(rows);
    expect(page).toHaveBeenCalledTimes(23);
    const item = rowToProduct({ id: "05500", selling_price: 100 });
    expect(applyScopedProductPrices([item], result.data!, { branchId: "A" })[0].price).toBe(95);
  });
  it("extends the deadline for validated pages even after a larger catalogue completes", async () => {
    const report = vi.fn();
    const progress = workspacePageProgress(report);
    progress.products(6000);
    progress.products(6000);
    progress.products(3);
    await readPricePages(async from => ({ data: rows.slice(from, from + 2), count: 4, error: null }), progress.prices);
    progress.prices(4);
    progress.products(6500);
    expect(report.mock.calls.flat()).toEqual([6000,6002,6003,6004,6504]);
  });
  it("never counts an invalid price page or the overlap as progress", async () => {
    const report = vi.fn();
    const result = await readPricePages(async from => ({
      data: from ? [rows[1],rows[0]] : rows.slice(0,2), count: 3, error: null,
    }), report);
    expect(result.error).toBeTruthy();
    expect(report.mock.calls.flat()).toEqual([2]);
  });

  it("reads an empty list once", async () => {
    const page = vi.fn(async () => ({ data: [], error: null, count: 0 }));
    expect((await readPricePages(page)).data).toEqual([]);
    expect(page).toHaveBeenCalledOnce();
  });
  it("requires count and stable unique composite keys", async () => {
    for (const [first, second] of [[null, 2], [2, 3], [2, 2]] as const) {
      const result = await readPricePages(async from => ({
        data: [rows[0]], error: null, count: from === 0 ? first : second,
      }));
      expect(result.data).toBeNull();
      expect(result.error).toBeTruthy();
    }
    const changed = await readPricePages(async from => ({ data: rows.slice(from,from + 2), count: from ? 4 : 3, error: null }));
    expect(changed.data).toBeNull();
  });
  it("rejects a gap or denial instead of treating the earlier page as complete", async () => {
    const denied = { code: "42501", message: "Permission denied" };
    for (const error of [null, denied]) {
      const result = await readPricePages(async from => from === 0 ? { data: rows.slice(0,2), error: null, count: 3 }
        : { data: [], error, count: 3 });
      expect(result.data).toBeNull();
      if (error) expect(result.error).toBe(denied);
      else expect(result.error).toBeTruthy();
    }
  });
  it("never skips a retained price when two offsetting edits move the boundary", async () => {
    const before = rows.slice(0, 4);
    const after = rows.slice(1, 5);
    let first = true;
    const result = await readPricePages(async from => {
      const data = (first ? before : after).slice(from, from + 2);
      first = false;
      return { data, count: 4, error: null };
    });
    expect(result.data).toBeNull();
    expect(result.error).toBeTruthy();
    const retry = await readPricePages(async from => ({ data: after.slice(from, from + 2), count: 4, error: null }));
    expect(retry.data).toEqual(after);
  });

  it("allows the same product in distinct scopes", async () => {
    const data = [rows[0], { ...rows[0], scope_id: "B" }];
    expect((await readPricePages(async () => ({ data, error: null, count: 2 }))).data).toEqual(data);
  });
  it("keeps workspace authorization, ordering and cancellation on every page", () => {
    const db = readFileSync("src/core/api/pos-db.ts", "utf8");
    const block = db.slice(db.indexOf("readPricePages(("), db.indexOf('.from("members")', db.indexOf("readPricePages((")));
    expect(block).toContain('authenticatedClient.from("settings_scoped")');
    expect(block).toContain('.order("scope").order("scope_id").order("key").range(from, to)');
    expect(block).toContain("abortSignal(attempt.signal)");
  });
});
