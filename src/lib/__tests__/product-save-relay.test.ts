import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it, vi } from "vitest";
import type { RelayScope } from "@/core/api/relay-policy.server";

const wire = vi.hoisted(() => vi.fn());
vi.mock("@/lib/external-supabase-config", () => ({
  supabaseConfig: () => ({ url: "https://test.invalid", anonKey: "fixture" }),
  runtimeEnvValue: () => "fixture-service-key",
}));
vi.mock("@/lib/fetch-deadline", () => ({ fetchWithDeadline: wire }));
vi.mock("@/lib/pos-credentials", () => ({
  authHeaders: async () => ({}), readCredentials: async () => ({}), cashierTokenSync: () => null,
}));
vi.mock("@/lib/server-origin", () => ({
  serverOrigin: () => "", serverUrl: (url: string) => url, serverUnreachableOnDevice: () => false,
}));
import { relayOp } from "@/core/api/sync-relay";
import { runRelayOp } from "@/core/api/pos-relay.server";

const row = { id: "00120000-0000-4000-8000-000000000009", name: "Fixture", owner_store_id: "A" };
const op = { table: "products", kind: "upsert" as const, rows: [row] };
const confirmation = { ok: true, table: op.table, kind: op.kind };

afterEach(() => { vi.unstubAllGlobals(); wire.mockReset(); });

it("accepts only the matching product result and preserves real denials", async () => {
  for (const results of [undefined, [], [confirmation, confirmation], [{ ...confirmation, kind: "insert" }],
    [{ ...confirmation, table: "stores" }], [{ ...confirmation, ok: "true" }]]) {
    wire.mockResolvedValueOnce(Response.json({ ok: true, results }));
    expect(await relayOp(op)).toMatchObject({ ok: false, code: "SAVE_UNCONFIRMED" });
  }
  wire.mockResolvedValueOnce(Response.json({ ok: false, code: "PERMISSION_DENIED" }, { status: 403 }));
  expect(await relayOp(op)).toMatchObject({ ok: false, code: "PERMISSION_DENIED" });
  wire.mockResolvedValueOnce(Response.json({ ok: true, results: [confirmation] }));
  expect(await relayOp(op)).toEqual(confirmation);
  expect(wire.mock.calls.at(-1)?.[0]).toBe("/api/v1/pos/sync");
});

it("reproduces 42501 on the direct proposed row, then saves once with grants and branch visibility intact", async () => {
  const db = new PGlite();
  try {
    const source = readFileSync("supabase/migrations/20261203105500_restore_verified_purchase_catalogue_visibility.sql", "utf8");
    const fn = source.match(/CREATE OR REPLACE FUNCTION public\.readable_catalogue_product_ids\(\)[\s\S]*?\$fn\$;/)?.[0];
    expect(fn).toBeDefined();
    await db.exec(`
      CREATE ROLE authenticated;
      CREATE TABLE stores(id text PRIMARY KEY, group_id text);
      INSERT INTO stores VALUES ('A','one'), ('B','two');
      CREATE TABLE stock_transfers(id uuid,to_store_id text,posted_at timestamptz,status text);
      CREATE TABLE stock_transfer_items(transfer_id uuid,product_id uuid,quantity_verified int,quantity_received int);
      CREATE TABLE verified_purchase_catalogue_receipts(product_id uuid,store_id text);
      CREATE TABLE products(id uuid PRIMARY KEY, name text, owner_store_id text, stock_by_store jsonb, stock_quantity int DEFAULT 0);
      CREATE FUNCTION user_has_store_access(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1=current_setting('fixture.branch') $$;
      CREATE FUNCTION branch_catalogue_is_private(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION is_staff_now() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      ${fn}
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      GRANT SELECT,INSERT,UPDATE ON products TO authenticated;
      CREATE POLICY staff_read ON products FOR SELECT TO authenticated USING (id IN (SELECT readable_catalogue_product_ids()));
      CREATE POLICY staff_insert ON products FOR INSERT TO authenticated WITH CHECK (is_staff_now());
      CREATE POLICY staff_update ON products FOR UPDATE TO authenticated USING (is_staff_now()) WITH CHECK (is_staff_now());
      SET fixture.branch='A';
      SET ROLE authenticated;
    `);
    const save = "INSERT INTO products(id,name,owner_store_id) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name RETURNING 1";
    await expect(db.query(save, [row.id, row.name, row.owner_store_id])).rejects.toMatchObject({ code: "42501" });
    await db.exec("RESET ROLE");
    const writes = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toMatch(/^https:\/\/test\.invalid\/rest\/v1\/products\?/);
      if (init.method !== "POST") return Response.json((await db.query("SELECT id,name FROM products")).rows);
      expect(new Headers(init.headers).get("Prefer")).toContain("resolution=merge-duplicates");
      const [item] = JSON.parse(String(init.body));
      await db.query(save, [item.id, item.name, item.owner_store_id]);
      return new Response(null, { status: 201 });
    });
    vi.stubGlobal("fetch", writes);
    const staff: RelayScope = {
      kind: "staff", label: "fixture", storeId: "A", staffUserId: "staff", actorName: "Tester",
      isSupervisor: false, role: "staff", roleSlug: "cashier", permissions: {},
    };
    expect(await runRelayOp(op, staff)).toMatchObject({ ok: false, code: "PERMISSION_DENIED" });
    expect((await db.query("SELECT * FROM products")).rows).toEqual([]);
    const authorized = { ...staff, permissions: { can_add_new_product: true } };
    expect(await runRelayOp(op, authorized)).toMatchObject({ ok: true });
    expect(await runRelayOp(op, authorized)).toMatchObject({ ok: true });
    await db.exec("SET ROLE authenticated");
    expect((await db.query("SELECT id,name,owner_store_id,stock_quantity FROM products")).rows)
      .toEqual([{ ...row, stock_quantity: 0 }]);
    await db.exec("SET fixture.branch='B'");
    expect((await db.query("SELECT id FROM products")).rows).toEqual([]);
  } finally { await db.close(); }
}, 30_000);

it("verifies the conditional purchase cost PATCH and rejects missing access or a changed cost", async () => {
  const permissions = { can_view_inventory: true, can_view_cost_margin: true, can_bulk_edit_products: true, can_edit_product_price: true };
  const staff: RelayScope = { kind: "staff", label: "fixture", storeId: "A", staffUserId: "staff",
    actorName: "Tester", isSupervisor: false, role: "staff", roleSlug: "cashier", permissions };
  const edit = { table: "products", kind: "update" as const, match: { id: row.id, cost_price: 0 }, values: { cost_price: 70 } };
  let cost = 0, mutations = 0;
  let probe: Response | undefined;
  const writes = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method !== "PATCH" && url.includes("cost_price=eq.")) {
      expect(url).toContain(`products?id=eq.${row.id}&cost_price=eq.70&select=id,cost_price&limit=1`);
      return probe ?? Response.json(cost === 70 ? [{ id: row.id, cost_price: cost }] : []);
    }
    if (init.method !== "PATCH") return Response.json([{ ...row, cost_price: cost }]);
    expect(url).toContain(`products?id=eq.${row.id}&cost_price=eq.0&select=id,cost_price`);
    expect(new Headers(init.headers).get("Prefer")).toBe("return=representation");
    expect(JSON.parse(String(init.body))).toEqual({ cost_price: 70 });
    if (cost) return Response.json([]);
    mutations++;
    cost = 70;
    return Response.json([{ id: row.id, cost_price: cost }]);
  });
  vi.stubGlobal("fetch", writes);
  for (const flag of Object.keys(permissions))
    expect(await runRelayOp(edit, { ...staff, permissions: { ...permissions, [flag]: false } }))
      .toMatchObject({ ok: false, code: "PERMISSION_DENIED" });
  expect(await runRelayOp({ ...edit, values: { ...edit.values, selling_price: 10 } }, staff)).toMatchObject({ ok: false });
  expect(writes).not.toHaveBeenCalled();
  expect(await runRelayOp(edit, staff)).toEqual({ ok: true, code: "PRODUCT_COST_SAVED" });
  // Retry after the first reply was lost. A concurrent different edit wins.
  expect(await runRelayOp(edit, staff)).toEqual({ ok: true, code: "PRODUCT_COST_CURRENT" });
  cost = 71;
  expect(await runRelayOp(edit, staff)).toMatchObject({ ok: false, code: "COST_CHANGED" });
  for (probe of [new Response(null, { status: 503 }), Response.json([{ id: "other", cost_price: 70 }]),
    Response.json([{ id: row.id, cost_price: 71 }]), Response.json(null)]) {
    expect(await runRelayOp(edit, staff)).toMatchObject({ ok: false, code: "SAVE_UNCONFIRMED" });
  }
  expect(cost).toBe(71);
  expect(mutations).toBe(1);
});

it("requires a matching purchase cost receipt even on HTTP success", async () => {
  const cost = { kind: "update" as const, table: "products", match: { id: row.id, cost_price: 0 }, values: { cost_price: 70 } };
  const saved = { ok: true, table: "products", kind: "update", code: "PRODUCT_COST_SAVED" };
  for (const results of [[], [saved, saved], [{ ...saved, code: undefined }], [{ ...saved, table: "stores" }]]) {
    wire.mockResolvedValueOnce(Response.json({ ok: true, results }));
    expect(await relayOp(cost)).toMatchObject({ ok: false, code: "SAVE_UNCONFIRMED" });
  }
  wire.mockResolvedValueOnce(Response.json({ ok: true, results: [saved] }));
  expect(await relayOp(cost)).toEqual(saved);
  const current = { ...saved, code: "PRODUCT_COST_CURRENT" };
  wire.mockResolvedValueOnce(Response.json({ ok: true, results: [current] }));
  expect(await relayOp(cost)).toEqual(current);
});
