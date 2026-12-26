import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadCloudProducts, loadProductsByIds } from "@/core/api/pos-db";

const route = vi.hoisted(() => ({
  local: false, signedIn: true, query: vi.fn(), select: vi.fn(), range: vi.fn(), filter: vi.fn(),
}));
vi.mock("@/core/local-db/local-db", () => ({
  localDb: () => route.local ? { query: route.query } : null,
}));
vi.mock("@/core/local-db/db-mode", async importOriginal => ({
  ...await importOriginal<typeof import("@/core/local-db/db-mode")>(),
  effectiveDatabaseMode: () => route.local ? "local" : "online",
}));
vi.mock("@/lib/ecommerce-device", () => ({
  canUseEcommerceDevice: () => !route.local,
  productReadColumns: () => "*",
}));
vi.mock("@/lib/session-presence", () => ({ hasCentralAuthSession: () => route.signedIn }));
vi.mock("@/integrations/supabase/external-client", () => {
  const client = {
    from: (table: string) => ({
      select: (columns: string) => {
        route.select(table, columns);
        const query = {
          order: () => query, is: () => query,
          in: (key: string, values: string[]) => { route.filter(table, key, values); return query; },
          range: (from: number, to: number) => route.range(table, from, to),
        };
        return query;
      },
    }),
  };
  return { supabaseExternal: client, authenticatedExternalClientSnapshot: async () => client };
});

const item = { id: "shoe", name: "Synthetic shoe", selling_price: 100 };
const override = { scope: "BRANCH", scope_id: "A", key: "product_price:shoe", value: { selling_price: 95, ecom_price: 98 } };
const refresh = () => loadCloudProducts(["shoe"], { branchId: "A" });

describe("price refresh through the existing database router", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    route.local = false;
    route.signedIn = true;
  });

  it("rechecks only the received items and never publishes shared prices on denial", async () => {
    route.range.mockResolvedValueOnce({ data: [item], error: null })
      .mockResolvedValueOnce({ data: null, status: 403, error: { code: "42501", message: "Access denied" } });
    await expect(loadProductsByIds(["shoe"], { branchId: "A" })).rejects.toMatchObject({ code: "42501" });
    expect(route.filter.mock.calls.at(-1)).toEqual(["settings_scoped", "key", [override.key]]);
  });

  it("keeps terminal projection and branch overrides on a local receiving refresh", async () => {
    route.local = true;
    route.signedIn = false;
    route.query.mockResolvedValueOnce({ ok: true, rows: [item] })
      .mockResolvedValueOnce({ ok: true, rows: [override] });
    const rows = await loadProductsByIds(["shoe", "shoe"], { branchId: "A" });
    expect(rows[0]).toMatchObject({ price: 95, ecomPrice: undefined });
    expect(route.query.mock.calls[1][1].in).toEqual({ column: "key", values: [override.key] });
    expect(route.select).not.toHaveBeenCalled();
  });

  it("abandons the receiving read when its active branch changes", async () => {
    let current = true;
    route.range.mockImplementationOnce(async () => {
      current = false;
      return { data: [item], error: null };
    });
    await expect(loadProductsByIds(["shoe"], { branchId: "A" }, () => current)).rejects.toThrow(/scope change/);
    expect(route.select).toHaveBeenCalledOnce();
  });

  it("reads every matching price page through the verified web session", async () => {
    const other = Array.from({ length: 1000 }, (_, i) => ({ ...override, scope_id: `other-${i}` }));
    route.range.mockResolvedValueOnce({ data: [item], error: null })
      .mockResolvedValueOnce({ data: other, count: 1001, error: null })
      .mockResolvedValueOnce({ data: [override], error: null });
    expect((await refresh())[0]).toMatchObject({ price: 95, ecomPrice: 98 });
    expect(route.filter.mock.calls).toEqual([
      ["products", "id", ["shoe"]], ["settings_scoped", "key", [override.key]],
      ["settings_scoped", "key", [override.key]],
    ]);
    expect(route.range.mock.calls.at(-1)).toEqual(["settings_scoped", 1000, 1999]);
    expect(route.query).not.toHaveBeenCalled();
  });

  it("does not fall back to shared prices when the web session is lost", async () => {
    route.range.mockImplementationOnce(async () => {
      route.signedIn = false;
      return { data: [item], error: null };
    });
    await expect(refresh()).rejects.toThrow(/superseded by a newer session/);
    expect(route.select).toHaveBeenCalledTimes(1);
  });

  it("honors cloud price denials without retrying or returning an unpriced batch", async () => {
    route.range.mockResolvedValueOnce({ data: [item], error: null })
      .mockResolvedValueOnce({ data: null, status: 403, error: { code: "42501", message: "Access denied" } });
    await expect(refresh()).rejects.toMatchObject({ code: "42501" });
    expect(route.range).toHaveBeenCalledTimes(2);
  });

  it("uses both local reads offline and preserves the operations till projection", async () => {
    route.local = true;
    route.signedIn = false;
    route.query.mockResolvedValueOnce({ ok: true, rows: [item] })
      .mockResolvedValueOnce({ ok: true, rows: [{ ...override, value: JSON.stringify(override.value) }] });
    expect((await refresh())[0]).toMatchObject({ price: 95, ecomPrice: undefined });
    expect(route.query.mock.calls.map(([table]) => table)).toEqual(["products", "settings_scoped"]);
    expect(route.query.mock.calls[1][1].in).toEqual({ column: "key", values: [override.key] });
    expect(route.select).not.toHaveBeenCalled();
  });

  it("keeps a native authority refusal definitive even if the cloud is available", async () => {
    route.local = true;
    route.query.mockResolvedValueOnce({ ok: true, rows: [item] })
      .mockResolvedValueOnce({ ok: false, code: "EAUTH_DENIED", status: 403 });
    await expect(refresh()).rejects.toMatchObject({ code: "EAUTH_DENIED" });
    expect(route.select).not.toHaveBeenCalled();
  });
});
