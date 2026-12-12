import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import * as XLSX from "xlsx";
import { expect, it } from "vitest";
import {
  clearanceEdit,
  clearanceFromBuckets,
  clearanceValue,
  type ImportMatch,
} from "../clearance-campaign";
import { readClearanceList, reviewClearanceList, clearanceProbes } from "../clearance-item-import";
import { itemSaleOffers } from "../item-sales";
import { assessClearanceSale } from "../../../electron/shared/clearance-sale-policy.mjs";

const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const migration = read("supabase/migrations/20261212120500_clearance_campaign_capacity.sql");
const id = (n: number) => "ab000000-0000-4000-8000-" + String(n).padStart(12, "0");
const ids = Array.from({ length: 5001 }, (_, i) => id(i + 1));
const branch = { scope: "BRANCH" as const, scopeId: "A" };
const cluster = { scope: "CLUSTER" as const, scopeId: "west" };
const base = {
  name: "Clearance",
  active: false,
  percent: 50,
  startsAt: null,
  endsAt: null,
  revision: id(9000),
};
const rule = (n: number) => ({ ...base, productIds: ids.slice(0, n) });

it("applies one inclusive ceiling to all campaign modes and rejects duplicate IDs", () => {
  for (const count of [1000, 1001, 2292, 5000, 5001]) {
    const v = rule(count);
    for (const mode of ["fixed", "up_to", "item_limits"]) {
      const itemLimits =
        mode === "item_limits"
          ? Object.fromEntries(v.productIds.map((key) => [key, 30]))
          : undefined;
      expect(clearanceValue.safeParse({ ...v, mode, itemLimits }).success).toBe(count <= 5000);
    }
  }
  expect(
    clearanceValue.safeParse({ ...base, productIds: [id(1), id(1).toUpperCase()] }).success,
  ).toBe(false);
});

it("imports a 5,000-item Excel sheet in bounded lookups and saves one compatible campaign", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE SCHEMA private;
      CREATE TABLE public_flags(key text primary key, enabled boolean);
      CREATE TABLE stores(id text, group_id text, is_active boolean, archived_at timestamptz, deleted_at timestamptz);
      CREATE TABLE store_groups(id text, is_active boolean, archived_at timestamptz);
      CREATE TABLE settings_scoped(scope text,scope_id text,key text,value jsonb,updated_by text,
        updated_at timestamptz,primary key(scope,scope_id,key));
      CREATE TABLE products(id uuid PRIMARY KEY, name text, barcode text, sku text, barcode_aliases text[],
        barcode_variants jsonb, stock_by_store jsonb, is_archived boolean, deleted_at timestamptz);
      CREATE VIEW verified_purchase_catalogue_receipts AS SELECT null::uuid product_id, null::text store_id WHERE false;
      CREATE FUNCTION product_available_in_catalogue(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $2='A' $$;
      INSERT INTO store_groups VALUES ('west',true,null),('east',true,null);
      INSERT INTO stores VALUES ('A','west',true,null,null),('C','east',true,null,null);
      INSERT INTO products(id,name,barcode,stock_by_store,is_archived)
        SELECT ('ab000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'Item '||i,
          lpad(i::text,13,'0'),jsonb_build_object('A',(i%3)-1),i%3<>2 FROM generate_series(1,5001) i;
      ANALYZE products;
      GRANT USAGE ON SCHEMA private TO service_role;
      GRANT SELECT ON products, stores, store_groups, public_flags TO service_role;
      GRANT SELECT, INSERT, UPDATE ON settings_scoped TO service_role;
    `);
    await db.exec(read("supabase/migrations/20261212093400_clearance_verified_receiving.sql"));
    const snapshot = async () =>
      (
        await db.query(
          "SELECT md5(string_agg(to_jsonb(p)::text,',' ORDER BY p.id)) FROM products p",
        )
      ).rows;
    const original = await snapshot();
    const rows = async () =>
      (await db.query<Record<string, unknown>>("SELECT * FROM settings_scoped ORDER BY scope, key"))
        .rows;
    const save = (
      value: object,
      target: object = branch,
      previous: object | null = null,
      campaign = id(8000),
    ) =>
      db.query("select pos_save_clearance_campaign_v3($1,$2,$3,$4,$5)", [
        campaign,
        previous,
        target,
        value,
        id(9900),
      ]);
    await db.exec("SET ROLE service_role");
    await save(rule(1000));
    const baseline = await rows();
    await expect(save(rule(1001), branch, null, id(8001))).rejects.toThrow(/Invalid campaign/);
    await db.exec("RESET ROLE");
    expect(read("supabase/schema.sql")).toContain(migration.trim());
    await db.exec("BEGIN");
    await db.exec(migration);
    await expect(db.exec("SELECT 1/0")).rejects.toThrow();
    await db.exec("ROLLBACK");
    await expect(save(rule(1001), branch, null, id(8001))).rejects.toThrow(/Invalid campaign/);
    await db.exec(migration);
    expect(await rows()).toEqual(baseline);
    for (const role of ["anon", "authenticated"]) {
      await db.exec("SET ROLE " + role);
      await expect(save(rule(1000))).rejects.toThrow(/permission denied/);
    }
    await db.exec("SET ROLE service_role");
    await expect(save(rule(1001), branch, null, id(8001))).rejects.toThrow(/Verify all devices/);
    await expect(save(rule(5001))).rejects.toThrow(/Invalid campaign/);
    await expect(save({ ...base, productIds: [id(1), id(1).toUpperCase()] })).rejects.toThrow(
      /once/,
    );
    expect(await rows()).toEqual(baseline);

    const book = XLSX.utils.book_new();
    const data = Array.from({ length: 5000 }, (_, i) => [
      String(i + 1).padStart(13, "0"),
      "Item " + (i + 1),
      i % 2 ? 50 : 30,
    ]);
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([["Barcode", "Product name", "Discount (%)"], ...data]),
      "Items",
    );
    const sheet = await readClearanceList(XLSX.write(book, { type: "array", bookType: "xlsx" }));
    expect(sheet.errors).toEqual([]);
    const probes = clearanceProbes(sheet);
    const matches: ImportMatch[] = [];
    for (let i = 0; i < probes.length; i += 128) {
      const batch = await db.query<{ items: ImportMatch[] }>(
        "select pos_clearance_import_matches_v1('BRANCH','A',$1) items",
        [JSON.stringify(probes.slice(i, i + 128))],
      );
      matches.push(...batch.rows[0].items);
    }
    const review = reviewClearanceList(sheet, matches, []);
    expect(review.errors.slice(0, 3)).toEqual([]);
    const productIds = review.additions.map((item) => item.id);
    expect(productIds).toEqual(ids.slice(0, 5000));
    const itemLimits = Object.fromEntries(
      review.additions.map((item) => [item.id, item.discount!]),
    );
    const changed = reviewClearanceList(sheet, matches, productIds, { ...itemLimits, [id(1)]: 10 });
    expect(changed.additions.map((i) => i.id)).toEqual([id(1)]);
    expect(changed.errors).toEqual([]);
    expect(reviewClearanceList(sheet, matches, [id(5001)]).errors[0]).toMatch(/5,001.*5,000/);
    const edit = clearanceEdit.parse({
      id: id(8001),
      target: cluster,
      previous: null,
      value: { ...base, productIds, mode: "item_limits", itemLimits },
    });
    const payload = JSON.stringify({
      action: "clearance.saveClearance",
      data: {
        edit,
        accessToken: "x".repeat(4000),
        cashierToken: "x".repeat(2000),
        sessionToken: "x".repeat(400),
        terminalToken: "x".repeat(200),
        deviceBindingProof: "x".repeat(4000),
      },
    });
    expect(Buffer.byteLength(payload)).toBeLessThan(512 * 1024);
    await expect(save(edit.value, cluster, null, edit.id)).rejects.toThrow(/Verify all devices/);
    await db.exec(
      "RESET ROLE; INSERT INTO public_flags VALUES ('clearance_5000_clients_ready',true); SET ROLE service_role",
    );
    await expect(
      save(edit.value, { scope: "BRANCH", scopeId: "C" }, null, edit.id),
    ).rejects.toThrow(/unavailable/);
    await expect(save({ ...edit.value, active: true }, cluster, null, edit.id)).rejects.toThrow(
      /per-item limits/,
    );
    await save(edit.value, cluster, null, edit.id);
    const after = await rows();
    await save(edit.value, cluster, null, edit.id);
    expect(await rows()).toEqual(after);
    const restored = clearanceFromBuckets(after).filter((p) => p.id === edit.id);
    expect(restored).toHaveLength(1);
    expect(restored[0].saleCampaign?.productIds).toEqual(productIds);
    expect(restored[0].saleCampaign?.itemLimits).toEqual(itemLimits);
    expect(restored[0].active).toBe(false);
    const active = { ...edit.value, revision: id(9001), active: true };
    await db.exec(
      "RESET ROLE; INSERT INTO public_flags VALUES ('clearance_pricing_modes_clients_ready',true),('clearance_item_limits_clients_ready',true); SET ROLE service_role",
    );
    await save(active, cluster, { ...cluster, revision: base.revision }, edit.id);
    const offers = itemSaleOffers(clearanceFromBuckets(await rows()), "2026-12-12", "west", "A");
    expect(offers.size).toBe(5000);
    // The shared Windows and hosted pricing policy reads the saved campaign,
    // including the final item, without relying on the editor's visible page.
    for (const [product, limit] of [
      [id(1), 30],
      [id(5000), 50],
    ] as const) {
      const context = {
        campaigns: (await rows()).filter((r) => r.scope === "CLUSTER"),
        products: [{ id: product, selling_price: 100 }],
        promotions: [],
        prices: [],
        settings: {},
        day: "2026-12-12",
        cluster: "west",
      };
      const required = (price: number) =>
        assessClearanceSale(
          {
            store_id: "A",
            bill_number: "C1",
            id: id(7654),
            subtotal_amount: price,
            total_amount: price,
            discount_amount: 0,
            tax_amount: 0,
            payment_type: "cash",
          },
          [
            {
              sale_id: id(7654),
              quantity: 1,
              product_id: product,
              unit_price: price,
              discount_percent: 0,
              discount_amount: 0,
            },
          ],
          context,
        ).required;
      expect(required(100 - limit)).toBe(0);
      expect(required(99 - limit)).toBe(limit + 1);
    }
    expect(productIds.every((key, i) => offers.get(key)?.value === (i % 2 ? 50 : 30))).toBe(true);
    await db.exec(
      "RESET ROLE; UPDATE public_flags SET enabled=false WHERE key='clearance_5000_clients_ready'; SET ROLE service_role",
    );
    const paused = { ...edit.value, revision: id(9002) };
    await expect(
      save(paused, cluster, { ...cluster, revision: base.revision }, edit.id),
    ).rejects.toThrow(/changed/);
    await expect(
      save(
        { ...paused, name: "Changed" },
        cluster,
        { ...cluster, revision: active.revision },
        edit.id,
      ),
    ).rejects.toThrow(/Verify all devices/);
    await save(paused, cluster, { ...cluster, revision: active.revision }, edit.id);
    expect(clearanceFromBuckets(await rows()).find((p) => p.id === edit.id)?.active).toBe(false);
    expect(await snapshot()).toEqual(original);
  } finally {
    await db.close();
  }
}, 60000);
