import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadSalesPage, loadWorkspaceBills } from "@/core/api/pos-db";

const db = vi.hoisted(() => ({
  verified: true, native: false, snapshot: vi.fn(), select: vi.fn(), filter: vi.fn(), read: vi.fn(),
}));
vi.mock("@/core/local-db/local-db", () => ({ localDb: () => db.native ? { snapshot: db.snapshot } : null }));
vi.mock("@/core/activation/terminal-tokens", () => ({ hydrateTerminalConfig: async () => {}, readTerminalConfig: () => null }));
vi.mock("@/core/api/sync-relay", () => ({ hasStaffSession: () => db.verified }));
vi.mock("@/integrations/supabase/external-client", () => {
  const client = {
    from: (table: string) => ({
      select: (columns: string) => {
        db.select(table, columns);
        const builder = {
          eq: (field: string, value: string) => { db.filter(field,value); return builder; },
          order: () => builder,
          limit: db.read,
        };
        return builder;
      },
    }),
  };
  return { supabaseExternal: client, authenticatedExternalClientSnapshot: async () => db.verified ? client : null };
});
const row = {
  id: "sale-a", store_id: "one", bill_number: "A", created_at: "2026-12-01T12:00:00Z",
  sale_items: [{ id: "line", product_id: "shoe", product_name: "Test shoe", quantity: 2, unit_price: 10 }],
  total_amount: 20, payments: [{ method: "cash", amount: 20 }],
};
beforeEach(() => {
  db.verified = true; db.native = false;
  db.read.mockResolvedValue({ data: [row], error: null });
});
afterEach(() => { vi.resetAllMocks(); });
it("requests the canonical receipt including lines for exactly one branch and sale", async () => {
  const {rows} = await loadSalesPage("one", null, 2, { exact: {field: "id", value: "sale-a"} });
  expect(db.filter.mock.calls).toEqual([["store_id","one"],["id","sale-a"]]);
  expect(db.read).toHaveBeenCalledExactlyOnceWith(2);
  expect(rows[0]).toMatchObject({ id: "sale-a", storeId: "one", total: 20, lines: [{ saleItemId: "line" }] });
});
it("reads only sales in a verified branchless workspace and fails closed on a refusal", async () => {
  expect((await loadWorkspaceBills())[0].total).toBe(20);
  expect(db.select).toHaveBeenCalledExactlyOnceWith("sales", expect.stringContaining("sale_items("));
  expect(db.read).toHaveBeenCalledExactlyOnceWith(500);
  db.verified = false;
  await expect(loadWorkspaceBills()).rejects.toThrow(/verified/);
  expect(db.select).toHaveBeenCalledOnce();
});
it("keeps PIN-only receipts on the native sales-only path without a cloud read", async () => {
  db.native = true;
  db.verified = false;
  db.snapshot.mockResolvedValue({ok:true,sales:[row]});
  expect((await loadWorkspaceBills())[0].id).toBe("sale-a");
  expect(db.snapshot).toHaveBeenCalledExactlyOnceWith({ salesOnly: true });
  expect(db.select).not.toHaveBeenCalled();
});
