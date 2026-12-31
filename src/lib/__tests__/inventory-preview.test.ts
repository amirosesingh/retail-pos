import { describe, expect, it, vi } from "vitest";
import type { Product, Store } from "@/core/types/pos-types";
import { createCatalogueVisibility } from "../branch-policy";
import { convertLocalCatalogue, projectHostedCataloguePages } from "../catalogue-read";
import { createInventoryPreview } from "../inventory-preview";
import { inventoryMetrics, inventoryOverviewMetrics, onHandUnitCost } from "../inventory-metrics";
import { defaultSettings } from "../pos-seed";
import { bumpSessionEpoch } from "../session-epoch";

const item = (i: number): Product => ({
  id: String(i).padStart(6, "0"), name: "Product " + i, sku: "s" + i, barcode: "000" + i,
  price: 20, cost: i === 5 ? 0 : 12, category: "Shoes", reorderLevel: 2, taxRate: 0,
  archived: i % 7 === 0, ownerStoreId: i % 10 ? "a" : "c", stockByStore: { a: (i % 5) - 1, b: 5 },
});

describe("partial inventory stays outside the authoritative workspace", () => {
  it("shows verified rows before the next request, excludes other clusters and completes once", async () => {
    const controller = new AbortController();
    const stream = createInventoryPreview("a", () => true, controller.signal);
    const stores = ["a", "b", "c"].map(id => ({ id, groupId: id === "c" ? "other" : "ours" })) as Store[];
    const view = stream.view("a", createCatalogueVisibility(defaultSettings, stores));
    const changed = vi.fn();
    const stop = view.subscribe(changed);
    const size = 25000;
    let seen = 0;
    const result = await projectHostedCataloguePages<Product, Product>(async (cursor, limit) => {
      const start = cursor ? Number(cursor) + 1 : 0;
      if (start === 250) {
        expect(view.count()).toEqual(225);
        expect(view.rows(0, 20).every(p => p.ownerStoreId === "a")).toBe(true);
      }
      return { data: Array.from({ length: Math.min(limit, size - start) }, (_, i) => item(start + i)),
        count: size, error: null };
    }, vi.fn(), () => true, page => {
      seen += page.length;
      stream.append(page);
      return page;
    });
    expect(result.total).toBe(size);
    expect(new Set(result.data?.map(p => p.id)).size).toBe(size);
    expect(seen).toBe(size);
    expect(view.count()).toBe(22500);
    expect(view.rows(22499, 20).map(p => p.id)).toEqual(["024999"]);
    expect(changed).toHaveBeenCalledTimes(51);
    stop();
    stream.dispose();
    expect(view.rows(0, 20)).toEqual([]);
  });

  it("retains the same cursor order if the higher ID range finishes first", async () => {
    const ids = ["10", "30", "90"].map(s => s + "000000-0000-4000-8000-000000000001");
    const batches: string[] = [];
    const result = await projectHostedCataloguePages<{ id: string }, string>(async (after, _limit, _count, through) => {
      if (through) await new Promise(resolve => setTimeout(resolve, 5));
      const id = ids.find(id => id > after && (!through || id <= through));
      return { data: id ? [{ id }] : [], count: 1000, error: null };
    }, vi.fn(), () => true, page => page.map(({ id }) => {
      batches.push(id);
      return id;
    }), { parallelRanges: true });
    expect(batches).toEqual([ids[0], ids[2], ids[1]]);
    expect(result.data).toEqual(ids);
  });

  it("blocks an invalid page, including repeated IDs, and never hands back a partial success", async () => {
    const publish = vi.fn((page: Product[]) => page);
    const answer = await projectHostedCataloguePages(async () => ({ data: [item(1)], error: null }),
      vi.fn(), () => true, publish);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(answer.data).toBeNull();
    expect(answer.error?.message).toMatch(/cursor/);
  });

  it("drops stale and cancelled views even during a late subscription", () => {
    const controller = new AbortController();
    let current = true;
    const stream = createInventoryPreview("a", () => current, controller.signal);
    stream.append([item(1)]);
    stream.append([item(2)]);
    const wrong = stream.view("b", () => true);
    const view = stream.view("a", () => true);
    const off = wrong.subscribe(vi.fn());
    const stop = view.subscribe(vi.fn());
    expect(wrong.count()).toBe(0);
    expect(view.count()).toBe(1);
    current = false;
    expect(view.rows(0, 10)).toEqual([]);
    controller.abort();
    stream.append([item(3)]);
    expect(view.count()).toBe(0);
    off();
    stop();
  });

  it("keeps local snapshots atomic and yields for input, cancelling a changed session", async () => {
    const rows = Array.from({ length: 10000 }, (_, i) => i);
    let ran = false;
    setTimeout(() => { ran = true; }, 0);
    expect(await convertLocalCatalogue(rows, i => i + 1)).toEqual(rows.map(i => i + 1));
    expect(ran).toBe(true);
    setTimeout(bumpSessionEpoch, 0);
    await expect(convertLocalCatalogue(rows, i => i)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("preserves the original totals including negatives, low stock, zero costs and archived units", () => {
    const products = Array.from({ length: 750 }, (_, i) => item(i));
    for (const branch of ["a", "b", "empty"]) {
      const summary = inventoryOverviewMetrics(products, branch, true);
      expect(summary.metrics).toEqual(inventoryMetrics(products, branch));
      expect(summary.lowStockCount).toBe(products.filter(p => {
        const qty = p.stockByStore[branch];
        return qty > 0 && qty <= p.reorderLevel;
      }).length);
      expect(summary.totalUnitCostValue).toEqual(onHandUnitCost(products, branch));
      expect(inventoryOverviewMetrics(products, branch, false).totalUnitCostValue).toBeNull();
    }
  });
});
