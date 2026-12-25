import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const migration = "supabase/migrations/20261203105500_restore_verified_purchase_catalogue_visibility.sql";
const cataloguePolicy = "supabase/migrations/20261026162030_isolate_cluster_catalogue_reads.sql";
const readPolicy = "supabase/migrations/20261030081804_optimize_catalogue_read_policy.sql";
const productId = (id: number) => `00000000-0000-4000-8000-00000000000${id}`;

it("adopts zero-stock products at the accepted receipt location without rewriting the catalogue or widening other branches", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE TABLE public.stores(id text PRIMARY KEY, group_id text);
      CREATE TABLE public.products(id uuid PRIMARY KEY, owner_store_id text, stock_by_store jsonb, deleted_at timestamptz);
      CREATE TABLE public.purchase_orders(id uuid PRIMARY KEY, store_id text, reference text, po_number text, status text);
      CREATE TABLE public.purchase_order_items(po_id uuid, product_id uuid, quantity_received numeric);
      CREATE TABLE public.item_activity_logs(id uuid PRIMARY KEY, product_id uuid, store_id text, reference text, activity_type text, quantity_delta numeric);
      CREATE TABLE public.stock_delta_applied(movement_id uuid PRIMARY KEY, product_id uuid, store_id text, delta numeric);
      CREATE TABLE public.stock_transfers(id uuid PRIMARY KEY, to_store_id text, status text, posted_at timestamptz);
      CREATE TABLE public.stock_transfer_items(transfer_id uuid, product_id uuid, quantity_verified numeric, quantity_received numeric);
      CREATE FUNCTION public.is_staff_now() RETURNS boolean LANGUAGE sql AS
        $$ SELECT current_setting('test.staff',true)='yes' $$;
      CREATE FUNCTION public.user_has_store_access(p_store text) RETURNS boolean LANGUAGE sql AS
        $$ SELECT p_store=ANY(string_to_array(current_setting('test.branches',true),',')) $$;
      CREATE FUNCTION public.branch_catalogue_is_private(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      INSERT INTO public.stores VALUES ('A','sports'),('B','sports'),('C','clothes'),('D','shoes');
      INSERT INTO public.products VALUES
        ('${productId(1)}',null,'{"C":0}',null),
        ('${productId(2)}',null,'{"C":0}',null),
        ('${productId(3)}',null,'{"C":0}',null),
        ('${productId(4)}',null,'{"C":0}',null),
        ('${productId(5)}','A','{"A":0}',null),
        ('${productId(6)}',null,'{"C":0}',now()),
        ('${productId(7)}','C','{"C":0}',null);
      INSERT INTO public.purchase_orders VALUES
        ('11111111-1111-4111-8111-000000000001','A','GRN-1','invoice-1','posted'),
        ('22222222-2222-4222-8222-000000000002','C','GRN-2','invoice-2','draft');
      INSERT INTO public.purchase_order_items VALUES
        ('11111111-1111-4111-8111-000000000001','${productId(1)}',3),
        ('11111111-1111-4111-8111-000000000001','${productId(2)}',2),
        ('11111111-1111-4111-8111-000000000001','${productId(3)}',4),
        ('22222222-2222-4222-8222-000000000002','${productId(4)}',1),
        ('11111111-1111-4111-8111-000000000001','${productId(6)}',1),
        ('11111111-1111-4111-8111-000000000001','${productId(7)}',1);
      INSERT INTO public.item_activity_logs VALUES
        ('11111111-1111-4111-a111-400000000000','${productId(1)}','C','GRN-1','receive',3),
        ('11111111-1111-4111-a111-400000000001','${productId(2)}','C','GRN-1','receive',2),
        ('99999999-9999-4999-a999-400000000002','${productId(3)}','C','GRN-1','receive',4),
        ('22222222-2222-4222-a222-400000000003','${productId(4)}','C','GRN-2','receive',1),
        ('11111111-1111-4111-a111-400000000004','${productId(6)}','C','GRN-1','receive',1);
      INSERT INTO public.stock_delta_applied
        SELECT id,product_id,store_id,quantity_delta FROM public.item_activity_logs WHERE product_id<>'${productId(2)}';
      INSERT INTO public.stock_delta_applied VALUES
        ('11111111-1111-4111-a111-400000000001','${productId(2)}','D',2);
      INSERT INTO public.stock_transfers VALUES ('77777777-7777-4777-8777-000000000001','A','completed',now());
      INSERT INTO public.stock_transfer_items VALUES ('77777777-7777-4777-8777-000000000001','${productId(7)}',1,1);
      ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.products TO authenticated;
      SET test.staff='yes';
    `);
    const oldPolicy = readFileSync(cataloguePolicy,"utf8");
    await db.exec(oldPolicy.slice(
      oldPolicy.indexOf("CREATE OR REPLACE FUNCTION public.product_available_in_catalogue("),
      oldPolicy.indexOf("CREATE OR REPLACE FUNCTION public.product_catalogue_visible_to_me("),
    ));
    await db.exec(readFileSync(readPolicy,"utf8"));
    const snapshot = () => db.query("SELECT * FROM public.products ORDER BY id");
    const before = await snapshot();
    const available = async (id: number, scope: string) => (await db.query<{ allowed: boolean }>(
      "SELECT public.product_available_in_catalogue($1,$2) allowed", [productId(id),scope])).rows[0].allowed;
    expect(await available(1,"C")).toBe(false);
    const sql = readFileSync(migration,"utf8");
    const canonical = readFileSync("supabase/schema.sql","utf8").replaceAll("\r\n","\n");
    expect(canonical.split("-- VERIFIED_PURCHASE_CATALOGUE_BEGIN\n")[1]?.split("\n-- VERIFIED_PURCHASE_CATALOGUE_END")[0])
      .toBe(sql.replaceAll("\r\n","\n").trimEnd());
    await db.exec(sql);
    await db.exec(sql);
    const scoped = readFileSync("supabase/migrations/20261225043233_catalogue_receipt_scope.sql", "utf8");
    const authority = () => db.query(`SELECT proowner,proacl,prosecdef,proconfig,provolatile
      FROM pg_proc WHERE oid='public.readable_catalogue_product_ids()'::regprocedure`);
    const previous = await authority();
    const definition = () => db.query("SELECT prosrc FROM pg_proc WHERE oid='public.readable_catalogue_product_ids()'::regprocedure");
    const initial = await definition();
    await db.exec("BEGIN");
    await db.exec(scoped);
    expect((await definition()).rows).not.toEqual(initial.rows);
    await db.exec("ROLLBACK");
    expect((await definition()).rows).toEqual(initial.rows);
    await db.exec(scoped);
    await db.exec(scoped);
    expect((await authority()).rows).toEqual(previous.rows);
    await db.exec("BEGIN");
    await db.exec(`CREATE OR REPLACE FUNCTION public.readable_catalogue_product_ids()
      RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
      AS $$ SELECT NULL::uuid WHERE false $$`);
    await expect(db.exec(scoped)).rejects.toThrow(/Catalogue visibility changed/);
    await db.exec("ROLLBACK");
    expect((await snapshot()).rows).toEqual(before.rows);

    expect(await available(1,"C")).toBe(false); // existing historic/native admission stays intact
    expect(await available(5,"B")).toBe(true); // owned sibling catalogue
    expect(await available(7,"B")).toBe(true); // posted transfer remains applicable

    await db.exec("SET ROLE authenticated; SET test.branches='C';");
    const visible = () => db.query<{id:string; branches:string[]}>(
      "SELECT p.id,public.verified_receiving_catalogue_store_ids(p) branches FROM public.products p WHERE p.deleted_at IS NULL ORDER BY p.id");
    // Stock acceptance at the wrong location, reused reference with a different
    // operation, and non-posted drafts remain outside the hosted catalogue.
    expect((await visible()).rows).toEqual([{id:productId(1),branches:["C"]},{id:productId(7),branches:[]}]);
    await expect(db.query("SELECT * FROM public.verified_purchase_catalogue_receipts")).rejects.toThrow(/permission denied/);
    await expect(db.query("SELECT public.product_available_in_catalogue($1,'C')",[productId(1)])).rejects.toThrow(/permission denied/);
    const projected = async (id: number) => (await db.query<{branches:string[]}>(
      "SELECT public.verified_receiving_catalogue_store_ids(ROW($1::uuid,null,null,null)::public.products) branches",
      [productId(id)])).rows[0].branches;
    expect(await projected(6)).toEqual([]); // deleted product
    await db.exec("SET test.branches='A,B';");
    expect((await visible()).rows.map(row => row.id)).toEqual([productId(5),productId(7)]);
    expect(await projected(1)).toEqual([]); // direct function call cannot expose foreign receipt scope
    await db.exec("SET test.branches='D';");
    expect((await visible()).rows).toEqual([]); // mismatched stock receipt did not adopt into D
    await db.exec("SET test.branches='C'; SET test.staff='no';");
    expect((await visible()).rows).toEqual([]);
    expect(await projected(1)).toEqual([]);
    await db.exec(`
      RESET ROLE;
      SET test.staff='yes';
      INSERT INTO public.stores VALUES ('E','clothes');
      UPDATE public.purchase_orders SET status='posted' WHERE reference='GRN-2';
      SET ROLE authenticated;
      SET test.branches='E';
    `);
    expect((await visible()).rows).toEqual([
      {id:productId(1),branches:["E"]},
      {id:productId(4),branches:["E"]},
      {id:productId(7),branches:[]},
    ]);
    await db.exec("RESET ROLE; UPDATE public.purchase_orders SET status='cancelled' WHERE reference='GRN-2'; SET ROLE authenticated;");
    expect((await visible()).rows.map(row => row.id)).toEqual([productId(1),productId(7)]);
    // A second proof for an existing receipt must not multiply a catalogue row.
    await db.exec(`BEGIN; RESET ROLE;
      INSERT INTO public.stock_transfers VALUES ('77777777-7777-4777-8777-000000000002','E','completed_with_discrepancy',now());
      INSERT INTO public.stock_transfer_items VALUES
        ('77777777-7777-4777-8777-000000000002','${productId(1)}',1,1),
        ('77777777-7777-4777-8777-000000000002','${productId(2)}',0,1);
      SET ROLE authenticated; SET test.branches='E,D';`);
    expect((await visible()).rows.map(row => row.id)).toEqual([productId(1),productId(7)]);
    expect((await db.query("SELECT * FROM public.readable_catalogue_product_ids() WHERE readable_catalogue_product_ids=$1", [productId(1)])).rows).toHaveLength(1);
    await db.exec("SET test.branches=''");
    expect((await visible()).rows).toEqual([]);
    await db.exec("ROLLBACK");
    await checkClearanceReceipts(db, canonical);
  } finally {
    await db.close();
  }
}, 30_000);

// Exercise both service calls against the real verified receipt view above.
// The purchase was raised by A but the accepted movement belongs to C.
async function checkClearanceReceipts(db: PGlite, canonical: string) {
  await db.exec(`
    RESET ROLE;
    CREATE SCHEMA private;
    GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;
    ALTER TABLE stores ADD COLUMN is_active boolean DEFAULT true,
      ADD COLUMN archived_at timestamptz, ADD COLUMN deleted_at timestamptz;
    CREATE TABLE store_groups(id text PRIMARY KEY,is_active boolean,archived_at timestamptz);
    INSERT INTO store_groups VALUES ('clothes',true,null),('sports',true,null);
    ALTER TABLE products ADD COLUMN name text, ADD COLUMN barcode text, ADD COLUMN sku text,
      ADD COLUMN barcode_aliases text[], ADD COLUMN barcode_variants jsonb,
      ADD COLUMN is_archived boolean DEFAULT true;
    UPDATE products SET barcode='00'||right(id::text,1),name='Product '||right(id::text,1);
    UPDATE products SET name=E'Product  \\r\\n \\n 1' WHERE barcode='001';
    CREATE TABLE settings_scoped(scope text,scope_id text,key text,value jsonb,
      updated_by text,updated_at timestamptz,PRIMARY KEY(scope,scope_id,key));
    CREATE TABLE public_flags(key text, enabled boolean);
    GRANT SELECT ON products,stores,store_groups,public_flags TO service_role;
    GRANT SELECT,INSERT,UPDATE ON settings_scoped TO service_role;
    CREATE POLICY fixture_service_read ON products FOR SELECT TO service_role USING (true);
  `);
  const current = readFileSync("supabase/migrations/20261212090204_clearance_catalogue_visibility.sql", "utf8");
  const patch = readFileSync("supabase/migrations/20261212093400_clearance_verified_receiving.sql", "utf8").replaceAll("\r\n", "\n");
  expect(canonical).toContain(patch.trim());
  await db.exec(current);
  const probe = async (scope: string, target: string) => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ barcode: "00" + n, name: "Product " + n }));
    const r = await db.query<{ matches: { id?: string }[] }>(
      "select public.pos_clearance_import_matches_v1($1,$2,$3) matches",
      [scope, target, JSON.stringify(rows)],
    );
    return r.rows[0].matches.map((m) => m.id ?? null);
  };
  const save = (id: number, scope: string, scopeId: string, item = 1) =>
    db.query("select public.pos_save_clearance_campaign_v3($1,null,$2,$3,$4)", [
      productId(id),
      { scope, scopeId },
      { mode: "item_limits", active: false, name: "Paused", revision: productId(8),
        percent: 30, startsAt: null, endsAt: null, productIds: [productId(item)],
        itemLimits: { [productId(item)]: 30 } },
      productId(9),
    ]);
  const snapshot = async () => (await db.query(
    "select (select jsonb_agg(p order by p.id) from products p) products, (select jsonb_agg(d order by d.movement_id) from stock_delta_applied d) stock",
  )).rows;
  const before = await snapshot();
  await db.exec("SET ROLE service_role");
  expect((await probe("BRANCH", "C"))[0]).toBeNull();
  await expect(save(1, "BRANCH", "C")).rejects.toThrow(/unavailable/);
  await db.exec("RESET ROLE");
  // Simulate the provider rolling back DDL when its migration history write fails.
  await db.exec("CREATE TABLE test_history(version int PRIMARY KEY); INSERT INTO test_history VALUES(1)");
  for (const fail of ["SELECT 1/0", "INSERT INTO test_history VALUES(1)"]) {
    await db.exec("BEGIN");
    await db.exec(patch);
    await expect(db.exec(fail)).rejects.toThrow(/division by zero|duplicate key/);
    await db.exec("ROLLBACK");
    expect((await probe("BRANCH", "C"))[0]).toBeNull();
    expect((await db.query("select to_regprocedure('private.clearance_received_product_ids(text[])') as helper")).rows)
      .toEqual([{ helper: null }]);
  }
  await db.exec(patch);
  await db.exec(patch);
  await db.exec("SET ROLE service_role");
  await expect(db.query("select * from verified_purchase_catalogue_receipts")).rejects.toThrow(/permission denied/);
  const expected = [productId(1), null, null, null, null, null, productId(7)];
  expect(await probe("BRANCH", "C")).toEqual(expected);
  const names = async () =>
    (await db.query<{ results: { status: string }[] }>(
      "select public.pos_clearance_import_matches_v1('BRANCH','C',$1) results",
      [JSON.stringify([
        { barcode: "001", name: "Product 1" },
        { name: "Product 1" },
        { name: "PRODUCT\u20281" },
        { barcode: "001", name: "Product  1" },
        { barcode: "001", name: "Product 2" },
        { barcode: "001", name: "Product-1" },
      ])],
    )).rows[0].results.map((r) => r.status);
  expect(await names()).toEqual(["matched", "matched", "matched", "mismatch", "mismatch", "mismatch"]);
  expect(await probe("BRANCH", "E")).toEqual(expected);
  expect(await probe("CLUSTER", "clothes")).toEqual(expected);
  expect(await probe("BRANCH", "A")).toEqual([null, null, null, null, productId(5), null, productId(7)]);
  expect((await probe("CLUSTER", "sports"))[0]).toBeNull();
  for (const invalid of [2, 3, 4, 5, 6])
    await expect(save(1, "BRANCH", "C", invalid)).rejects.toThrow(/unavailable/);
  await expect(save(1, "BRANCH", "A")).rejects.toThrow(/unavailable/);
  await expect(save(1, "CLUSTER", "sports")).rejects.toThrow(/unavailable/);
  await save(1, "BRANCH", "C");
  await save(1, "BRANCH", "C");
  await save(2, "CLUSTER", "clothes");
  const saved = (await db.query(`SELECT scope, c.value->'active' AS active,
    c.value->'itemLimits' AS limits FROM settings_scoped s, jsonb_each(s.value) c ORDER BY scope`)).rows;
  expect(saved).toEqual(["BRANCH", "CLUSTER"].map((scope) => ({
    scope, active: false, limits: { [productId(1)]: 30 },
  })));
  for (const role of ["authenticated", "anon"]) {
    await db.exec("SET ROLE " + role);
    await expect(db.query("select private.clearance_received_product_ids(ARRAY['C'])")).rejects.toThrow(/permission denied/);
    await expect(probe("BRANCH", "C")).rejects.toThrow(/permission denied/);
    await expect(save(3, "BRANCH", "C")).rejects.toThrow(/permission denied/);
  }
  await db.exec("RESET ROLE");
  expect(await snapshot()).toEqual(before);
  await db.exec("UPDATE products SET name='Product 1' WHERE barcode='007'; SET ROLE service_role");
  expect((await names()).slice(0, 3)).toEqual(["matched", "ambiguous", "ambiguous"]);
  await db.exec("RESET ROLE");
  await db.exec("UPDATE purchase_orders SET status='draft' WHERE reference='GRN-1'; SET ROLE service_role");
  expect((await probe("BRANCH", "C"))[0]).toBeNull();
  await expect(save(3, "BRANCH", "C")).rejects.toThrow(/unavailable/);
}
