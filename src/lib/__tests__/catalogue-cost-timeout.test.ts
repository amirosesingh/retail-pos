import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { readHostedCataloguePages } from "../catalogue-read";

it("does not re-enumerate the product list to project first costs at sign-in", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA private;
      CREATE TABLE products(id uuid PRIMARY KEY,created_at timestamptz DEFAULT now(),deleted_at timestamptz,
        cost_price numeric DEFAULT 0,owner_store_id text,received boolean);
      CREATE TABLE stores(id text);
      INSERT INTO stores VALUES ('A'),('B');
      CREATE TABLE sale_items(product_id uuid,unit_cost numeric,variant_code text);
      CREATE FUNCTION has_perm(text) RETURNS boolean LANGUAGE sql AS $$ SELECT CASE WHEN $1='can_view_cost_margin' THEN current_setting('test.cost')='yes'
          ELSE $1=current_setting('test.feature') END $$;
      CREATE FUNCTION is_staff_now() RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('test.staff')='yes' $$;
      CREATE FUNCTION user_has_store_access(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='A' $$;
      CREATE FUNCTION product_available_in_catalogue(uuid,text) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS
        $$ SELECT EXISTS(SELECT FROM public.products WHERE id=$1 AND owner_store_id=$2) $$;
      CREATE FUNCTION verified_receiving_catalogue_store_ids(p products) RETURNS text[] LANGUAGE sql AS
        $$ SELECT CASE WHEN p.received THEN ARRAY['A'] ELSE ARRAY[]::text[] END $$;
      CREATE SEQUENCE catalogue_scans;
      CREATE FUNCTION readable_catalogue_product_ids() RETURNS SETOF uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
        BEGIN PERFORM nextval('public.catalogue_scans');
          RETURN QUERY SELECT id FROM public.products WHERE owner_store_id='A' OR received; END $$;
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      CREATE POLICY staff ON products FOR SELECT TO authenticated USING(id IN(SELECT readable_catalogue_product_ids()));
      CREATE POLICY staff_feature_read ON products AS RESTRICTIVE FOR SELECT TO authenticated
        USING (has_perm('can_view_inventory') OR has_perm('can_view_dashboard'));
      GRANT SELECT ON products TO authenticated;
      SET test.feature='can_view_inventory';
      INSERT INTO products(id,owner_store_id,received,deleted_at) SELECT md5(n::text)::uuid,
        CASE WHEN n IN (1,2) THEN 'B' ELSE 'A' END,n=2,CASE WHEN n=3 THEN now() END FROM generate_series(1,2302) n;
      SET test.cost='yes'; SET test.staff='yes';
    `);
    const migration = (name:string) => readFileSync("supabase/migrations/"+name+".sql","utf8");
    await db.exec(migration("20261222033131_first_purchase_cost_evidence"));
    await db.exec("INSERT INTO private.product_first_costs SELECT md5(n::text)::uuid, now(), now(), 42 FROM generate_series(1,350) n; ANALYZE products; ANALYZE private.product_first_costs;");
    const fixture = "SELECT count(*)::int n, count(initial_purchase_cost(p))::int priced FROM products p WHERE p.deleted_at IS NULL";
    const counter = async () => (await db.query<{n:number}>("SELECT last_value::int n FROM catalogue_scans")).rows[0]!.n;
    const read = async () => (await db.query(fixture)).rows;
    await db.exec("SET ROLE authenticated");
    const before = await read();
    await db.exec("RESET ROLE");
    const old = await counter();
    await db.exec(migration("20261222052609_scoped_cost_access"));
    await db.exec(migration("20261222053534_cost_feature_read_gate"));
    await db.exec("SET ROLE authenticated");
    expect(await read()).toEqual(before);
    expect(before).toEqual([{n:2300,priced:348}]);
    await db.exec("RESET ROLE");
    const calls = (await counter()) - old;
    expect(old).toBeGreaterThan(300);
    expect(calls).toBe(1);
    console.log("Full catalogue reads before and after",old,calls);
    await db.exec("SET ROLE authenticated");
    // Exercise the hosted reader against the protected SQL projection, including
    // the verified receiving exception, cost evidence and the opening count.
    type ProductRow = { id: string; received: string[]; cost: unknown };
    const projection = "SELECT p.id, verified_receiving_catalogue_store_ids(p) received, initial_purchase_cost(p) AS cost FROM products p WHERE p.deleted_at IS NULL";
    const expected = (await db.query<ProductRow>(projection + " ORDER BY p.id")).rows;
    const pages = await readHostedCataloguePages(async (after, limit, count, through) => {
      const data = (await db.query<ProductRow>(projection +
        " AND ($1::uuid IS NULL OR p.id > $1) AND ($3::uuid IS NULL OR p.id <= $3) ORDER BY p.id LIMIT $2", [after || null, limit, through ?? null])).rows;
      return { data, count: count ? expected.length : null, error: null };
    }, () => {}, () => true, { parallelRanges: true });
    expect(pages.total).toBe(2300);
    expect(pages.data).toEqual(expected);
    expect(pages.data!.filter(row => row.cost != null)).toHaveLength(348);
    const probe = async (n:number) => (await db.query("SELECT initial_purchase_cost(jsonb_populate_record(NULL::products,jsonb_build_object('id',md5($1)::uuid,'received',true)))->>'cost' AS cost",[String(n)])).rows;
    expect(await probe(1)).toEqual([{cost:null}]);
    expect(await probe(2)).toEqual([{cost:"42"}]);
    expect(await probe(3)).toEqual([{cost:null}]);
    await db.exec("SET test.feature='none'");
    expect(await probe(2)).toEqual([{cost:null}]);
    expect(await probe(4)).toEqual([{cost:null}]);
    await db.exec("SET test.feature='can_view_dashboard'");
    expect(await probe(4)).toEqual([{cost:"42"}]);
    await db.exec("SET test.staff='no'");
    expect(await probe(2)).toEqual([{cost:null}]);
    await db.exec("SET test.staff='yes';SET test.cost='no'");
    expect(await probe(4)).toEqual([{cost:null}]);
    await db.exec("RESET ROLE");
    expect((await db.query("SELECT count(*)::int n FROM private.product_first_costs")).rows).toEqual([{n:350}]);
    expect((await db.query("SELECT has_function_privilege('anon','private.cost_catalogue_access(uuid)','execute') AS allowed")).rows).toEqual([{allowed:false}]);
  } finally { await db.close(); }
},60000);
