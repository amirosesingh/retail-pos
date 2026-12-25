import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { readHostedCataloguePages } from "../catalogue-read";

type Row = { id: string; sku: number; verified_receiving_catalogue_store_ids: string[];
  initial_purchase_cost: { cost?: number; periods?: { cost: number }[] } | null };
const sql = (name: string) => readFileSync("supabase/migrations/" + name + ".sql", "utf8");

it("matches every protected product, receipt membership and cost across large real SQL pages", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA private;
      CREATE TABLE products(id uuid PRIMARY KEY,created_at timestamptz DEFAULT now(),deleted_at timestamptz,
        cost_price numeric DEFAULT 0,owner_store_id text,stock_by_store jsonb,sku integer,is_archived boolean,stock_quantity integer);
      CREATE TABLE stores(id text PRIMARY KEY,group_id text);
      INSERT INTO stores VALUES ('A','X'),('A2',' X '),('B','Y'),('B2','Y');
      INSERT INTO stores SELECT 'Extra'||n,'C'||n FROM generate_series(1,11) n;
      CREATE TABLE sale_items(product_id uuid,unit_cost numeric,variant_code text);
      CREATE TABLE purchase_orders(id uuid PRIMARY KEY, reference text,po_number text,status text);
      CREATE TABLE purchase_order_items(po_id uuid,product_id uuid,quantity_received int);
      CREATE TABLE item_activity_logs(id uuid PRIMARY KEY,product_id uuid,store_id text,activity_type text,reference text,quantity_delta int);
      CREATE TABLE stock_delta_applied(movement_id uuid PRIMARY KEY,product_id uuid,store_id text,delta int);
      CREATE TABLE stock_transfers(id uuid,to_store_id text,status text,posted_at timestamptz);
      CREATE TABLE stock_transfer_items(transfer_id uuid,product_id uuid,quantity_verified int,quantity_received int);
      CREATE FUNCTION has_perm(text) RETURNS boolean LANGUAGE sql AS $$ SELECT CASE WHEN $1='can_view_cost_margin' THEN current_setting('test.cost')='yes'
        ELSE $1=current_setting('test.feature') END $$;
      CREATE FUNCTION is_staff_now() RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('test.staff')='yes' $$;
      CREATE FUNCTION user_has_store_access(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1=current_setting('test.branch') $$;
      CREATE FUNCTION branch_catalogue_is_private(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION product_available_in_catalogue(uuid,text) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS
        $$ SELECT EXISTS(SELECT FROM public.products WHERE id=$1 AND owner_store_id=$2) $$;
      SET test.cost='yes'; SET test.staff='yes'; SET test.feature='can_view_inventory'; SET test.branch='A';
      INSERT INTO products(id,owner_store_id,sku,deleted_at,is_archived,stock_quantity)
        SELECT md5(n::text)::uuid, CASE WHEN n IN(1,2) THEN 'B' ELSE 'A' END,n,
          CASE WHEN n=3 THEN now() END, n%2=0,n%3-1 FROM generate_series(1,10002) n;
      -- Exercise the receipt-only path across many rows, including archived and negative stock.
      UPDATE products SET owner_store_id=NULL WHERE sku BETWEEN 4 AND 500;
      INSERT INTO purchase_orders SELECT md5('receipt'||sku)::uuid,'R'||sku,'P'||sku,'posted' FROM products WHERE sku<=500;
      INSERT INTO purchase_order_items SELECT r.id,p.id,1 FROM products p JOIN purchase_orders r ON r.reference='R'||sku;
      INSERT INTO item_activity_logs SELECT (substr(r.id::text,1,14)||'4'||substr(r.id::text,16,4)||'a'||substr(r.id::text,21,4)||'4'||substr(r.id::text,26))::uuid,
        i.product_id,'A2','receive',r.reference,1 FROM purchase_orders r JOIN purchase_order_items i ON i.po_id=r.id;
      INSERT INTO stock_delta_applied SELECT id,product_id,store_id,quantity_delta FROM item_activity_logs WHERE reference <> 'R1';
    `);
    await db.exec(sql("20261203105500_restore_verified_purchase_catalogue_visibility"));
    await db.exec(`
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      CREATE POLICY staff ON products FOR SELECT TO authenticated USING(id IN(SELECT readable_catalogue_product_ids()));
      CREATE POLICY staff_feature_read ON products AS RESTRICTIVE FOR SELECT TO authenticated
        USING (has_perm('can_view_inventory') OR has_perm('can_view_dashboard'));
      GRANT SELECT ON products TO authenticated;
    `);
    await db.exec(sql("20261222033131_first_purchase_cost_evidence"));
    await db.exec(sql("20261222052609_scoped_cost_access"));
    await db.exec(sql("20261222053534_cost_feature_read_gate"));
    await db.exec(sql("20261222053437_dated_purchase_costs").split("-- Preview and commit")[0]!);
    await db.exec(`
      INSERT INTO private.product_first_costs SELECT id,now(),now(),CASE WHEN sku<>5 THEN 42 END FROM products WHERE sku<=1000;
      INSERT INTO private.purchase_cost_decisions SELECT md5(n::text)::uuid,md5('actor')::uuid,
        CASE WHEN n=3 THEN 'B' ELSE 'A' END,'{}','{}',now() FROM generate_series(1,3) n;
      INSERT INTO private.purchase_cost_periods(operation_id,product_id,branch,starts,ends,cost)
        SELECT md5(n::text)::uuid,md5('2')::uuid,CASE WHEN n=3 THEN 'B' ELSE 'A' END,
          now()-interval '1 day',now(),n*11 FROM generate_series(1,3) n ORDER BY n;
      ANALYZE products; ANALYZE private.product_first_costs; ANALYZE private.purchase_cost_periods;
    `);
    await db.exec(sql("20261224062801_batched_catalogue_page"));
    for (const role of ["anon","service_role"]) {
      await db.exec("SET ROLE " + role);
      await expect(db.query("SELECT pos_catalogue_page(null,null,500,true)")).rejects.toMatchObject({ code: "42501" });
      await db.exec("RESET ROLE");
    }
    const planMode = () => db.query("SHOW plan_cache_mode").then(r => r.rows);
    const initialMode = await planMode();
    await db.exec("SET ROLE authenticated");
    const page = async (after = "", size = 500, count = true, through?: string) =>
      (await db.query<{ x: { rows: Row[]; count: number | null } }>(
        "SELECT public.pos_catalogue_page($1,$2,$3,$4) AS x", [after || null, through ?? null,size,count])).rows[0]!.x;
    const start = performance.now();
    const old = (await db.query<{ item: Row }>(`
      SELECT to_jsonb(p)||jsonb_build_object('verified_receiving_catalogue_store_ids',verified_receiving_catalogue_store_ids(p),
        'initial_purchase_cost',initial_purchase_cost(p)) item FROM products p WHERE p.deleted_at IS NULL ORDER BY p.id
    `)).rows.map(x => x.item);
    // Compare the new scope against the original projection, including all cost fields.
    await db.exec("RESET ROLE");
    const split = performance.now();
    const optimized = sql("20261225043233_catalogue_receipt_scope");
    await db.exec(optimized);
    // Check actual work on the fixture, independent of machine speed. Inspect the
    // SQL body as its owner since the security-definer call hides nested plans.
    const body = optimized.split("AS $fn$")[1]!.split("$fn$;")[0]!;
    type Node = { "CTE Name"?: string; "Actual Loops": number; Plans?: Node[] };
    const plan = (await db.query<{ "QUERY PLAN": { Plan: Node }[] }>(
      "EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) " + body)).rows[0]!["QUERY PLAN"][0]!.Plan;
    const flatten = (node: Node): Node[] => [node, ...(node.Plans ?? []).flatMap(flatten)];
    const receiptScans = flatten(plan).filter(node => node["CTE Name"] === "received_catalogue");
    expect(receiptScans.map(node => node["Actual Loops"])).toEqual([1]);
    await db.exec("SET ROLE authenticated");
    const pagedStart = performance.now();
    const result = await readHostedCataloguePages<Row>(async (after, size, count, through) => {
      const x = await page(after,size,count,through);
      expect(x.count).toBe(count ? 10000 : null);
      return { data:x.rows, count:x.count, error:null };
    }, () => {}, () => true, { parallelRanges:true });
    console.log("Isolated SQL ms, legacy projection and batched pages",Math.round(split-start),Math.round(performance.now()-pagedStart));
    expect(result.total).toBe(10000);
    expect(await planMode()).toEqual(initialMode);
    const config = await db.query<{ scoped: boolean }>("SELECT 'plan_cache_mode=force_custom_plan'=ANY(proconfig) AS scoped FROM pg_proc WHERE proname='catalogue_page_receipts'");
    expect(config.rows).toEqual([{ scoped:true }]);
    expect(result.data).toEqual(old);
    const sample = old.find(x => x.sku===2)!;
    expect(sample.verified_receiving_catalogue_store_ids).toEqual(["A"]);
    expect(sample.initial_purchase_cost?.periods?.map(p => p.cost)).toEqual([22,11]);
    expect(old.find(x => x.sku===5)?.initial_purchase_cost).toBeNull();
    expect(old.some(x => x.sku===1 || x.sku===3)).toBe(false);
    expect((await page("",10000)).rows).toHaveLength(500);
    await db.exec("SET test.cost='no';SET test.branch='B'");
    const b = await page();
    expect(b.rows.map(x => x.sku).sort()).toEqual([1,2]);
    expect(b.rows.every(x => !x.initial_purchase_cost && !x.verified_receiving_catalogue_store_ids.length)).toBe(true);
    await db.exec("SET test.feature='none'; SET test.cost='yes'");
    expect(await page()).toEqual({ rows:[],count:0 });
    await db.exec("SET test.feature='can_view_dashboard'; SET test.staff='no'");
    expect(await page()).toEqual({ rows:[],count:0 });
    await db.exec("RESET ROLE");
    expect((await db.query("SELECT count(*)::int n FROM products")).rows).toEqual([{ n:10002 }]);
  } finally { await db.close(); }
}, 90000);
