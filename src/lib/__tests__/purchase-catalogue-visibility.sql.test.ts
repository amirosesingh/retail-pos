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
  } finally {
    await db.close();
  }
}, 30_000);
