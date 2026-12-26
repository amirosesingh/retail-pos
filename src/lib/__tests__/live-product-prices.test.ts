import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyScopedProductPrices, loadCloudProduct, loadCloudProducts, rowToProduct } from "@/core/api/pos-db";
import { routedQuery } from "@/core/api/db-query";
import { applyLiveRowChanges } from "@/lib/live-state";

vi.mock("@/core/activation/terminal-platform", () => ({ terminalRuntimePlatform: () => "web" }));
vi.mock("@/core/api/db-query", () => ({ routedQuery: vi.fn() }));

const read = vi.mocked(routedQuery);
const shop = { branchId: "A", clusterId: "north", terminalId: "till-1" };
const product = (id: string, stock = 2) => ({
  id, name: "Synthetic pair", selling_price: 100, ecom_price: 110, stock_by_store: { A: stock },
});
const override = (scope: string, scope_id: string, price: number, id = "pair") => ({
  key: `product_price:${id}`, scope, scope_id, value: { selling_price: price, ecom_price: price + 10 },
});
const branch = override("BRANCH", "A", 95);

describe("scoped price on a live product refresh", () => {
  beforeEach(() => { read.mockReset(); });

  it("updates stock without reverting either shop price or replacing unrelated products", async () => {
    const other = rowToProduct(product("unrelated"));
    const before = applyScopedProductPrices([rowToProduct(product("pair", 3)), other], [branch], shop);
    read.mockResolvedValueOnce([product("pair")]).mockResolvedValueOnce([branch]);
    const rows = await loadCloudProducts(["pair", "pair", " "], shop);
    const after = applyLiveRowChanges(before, new Set(["pair"]), rows);
    expect(after[0]).toMatchObject({ price: 95, ecomPrice: 105, stockByStore: { A: 2 } });
    expect(after[1]).toBe(other);
    expect(read.mock.calls).toEqual([
      ["products", { match: { deleted_at: null }, in: { column: "id", values: ["pair"] }, limit: 1 }],
      ["settings_scoped", { columns: "scope,scope_id,key,value", in: { column: "key", values: ["product_price:pair"] } }],
    ]);
  });

  it("uses fresh prices per product and rejects unrelated shop, cluster and terminal overrides", async () => {
    const ids = ["pair", "regional", "special", "standard", "removed"];
    read.mockResolvedValueOnce(ids.map(id => product(id))).mockResolvedValueOnce([
      override("BRANCH", "B", 1), branch, override("CLUSTER", "north", 97),
      override("TERMINAL", "till-2", 1), override("GLOBAL", "", 98),
      override("CLUSTER", "north", 96, "regional"), override("CLUSTER", "south", 1, "regional"),
      { ...override("TERMINAL", "till-1", 90, "special"), value: '{"selling_price":90}' },
      override("BRANCH", "A", 95, "special"), override("GLOBAL", "", 99, "standard"),
      override("BRANCH", "B", 1, "removed"),
    ]);
    expect((await loadCloudProducts(ids, shop)).map(row => row.price)).toEqual([95, 96, 90, 99, 100]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps the last verified row on failure, then accepts a changed or removed override", async () => {
    const previous = applyScopedProductPrices([rowToProduct(product("pair", 3))], [branch], shop);
    let displayed = previous;
    const refresh = async () => {
      const rows = await loadCloudProducts(["pair"], shop);
      displayed = applyLiveRowChanges(displayed, new Set(["pair"]), rows);
    };
    read.mockResolvedValueOnce([product("pair")]).mockRejectedValueOnce(new Error("price lookup unavailable"));
    await expect(refresh()).rejects.toThrow("price lookup unavailable");
    expect(displayed).toBe(previous);
    read.mockResolvedValueOnce([product("pair")]).mockResolvedValueOnce([override("BRANCH", "A", 92)]);
    await refresh();
    expect(displayed[0].price).toBe(92);
    read.mockResolvedValueOnce([{ ...product("pair"), selling_price: 106 }]).mockResolvedValueOnce([]);
    await refresh();
    expect(displayed[0].price).toBe(106);
  });

  it("does not read prices for deleted, unavailable or empty product IDs", async () => {
    read.mockResolvedValueOnce([]);
    expect(await loadCloudProducts([" "], shop)).toEqual([]);
    expect(await loadCloudProduct("gone", shop)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("coalesces SQL UUID case variants and uses the default cluster when unassigned", async () => {
    const id = "aa11bb22-cc33-44dd-8def-112233445566";
    read.mockResolvedValueOnce([product(id.toUpperCase())]).mockResolvedValueOnce([override("CLUSTER", "default", 93, id)]);
    expect((await loadCloudProducts([id, id.toUpperCase()], { branchId: "A" }))[0].price).toBe(93);
    expect(read.mock.calls[0][1]?.in?.values).toEqual([id]);
    expect(read.mock.calls[1][1]?.in?.values).toEqual([`product_price:${id}`]);
  });

  it("bounds large bursts and queries only keys of returned products", async () => {
    const ids = Array.from({ length: 505 }, (_, i) => `item-${i}`);
    read.mockImplementation(async (table, options) => {
      const values = options?.in?.values as string[];
      return table === "products" ? values.filter(id => id !== "item-1").map(id => product(id))
        : values.map(key => override("BRANCH", "A", 77, key.slice("product_price:".length)));
    });
    const result = await loadCloudProducts(ids, shop);
    expect(result).toHaveLength(504);
    expect(result.every(row => row.price === 77)).toBe(true);
    const groups = read.mock.calls.filter(([table]) => table === "settings_scoped").map(([, opts]) => opts!.in!.values);
    expect(groups.flat()).toEqual(result.map(row => `product_price:${row.id}`));
    expect(Math.max(...groups.map(group => group.length))).toBeLessThanOrEqual(64);
    expect(groups.length).toBeLessThan(12);
  });

  it("rejects even a successful price response after the branch changes", async () => {
    let current = true;
    read.mockResolvedValueOnce([product("pair")]).mockImplementationOnce(async () => {
      current = false;
      return [branch];
    });
    await expect(loadCloudProducts(["pair"], shop, () => current)).rejects.toThrow(/superseded/);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stops before reading prices when the active scope is superseded", async () => {
    read.mockResolvedValueOnce([product("pair")]);
    let active = true;
    const pending = loadCloudProducts(["pair"], shop, () => active);
    active = false;
    await expect(pending).rejects.toThrow(/superseded/);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
