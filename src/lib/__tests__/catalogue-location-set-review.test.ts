import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

const old = readFileSync("supabase/migrations/20261225043233_catalogue_receipt_scope.sql", "utf8");
const candidate = readFileSync("docs/database/catalogue-location-set-review.sql", "utf8");
const rollback = readFileSync("docs/database/catalogue-location-set-rollback-review.sql", "utf8");
const declaration = (sql: string) => sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION"));
const body = (sql: string) => sql.replace(/\r/g, "").split("AS $fn$")[1]!.split("$fn$;")[0]!;

it("precomputes location sets without changing any catalogue visibility or named function grants", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated; CREATE ROLE anon;
      CREATE TABLE stores(id text PRIMARY KEY,group_id text,privacy boolean);
      INSERT INTO stores VALUES ('A','X',true),('a2',' X ',false),('B','Y',true),('B2','Y',false),
        ('U',NULL,false),('V',' ',false),('W',NULL,true),('N',NULL,NULL),('','',false),('  ',' ',false);
      INSERT INTO stores SELECT 'Extra'||n,'C'||n,n%2=0 FROM generate_series(1,6) n;
      CREATE TABLE products(id uuid PRIMARY KEY,owner_store_id text,stock_by_store jsonb,deleted_at timestamptz);
      CREATE TABLE verified_purchase_catalogue_receipts(product_id uuid,store_id text);
      CREATE TABLE stock_transfers(id uuid,to_store_id text,status text,posted_at timestamptz);
      CREATE TABLE stock_transfer_items(transfer_id uuid,product_id uuid,quantity_verified int,quantity_received int);
      CREATE FUNCTION user_has_store_access(text) RETURNS boolean LANGUAGE sql STABLE AS
        $$ SELECT $1=ANY(string_to_array(current_setting('test.allowed'),',')) $$;
      CREATE FUNCTION branch_catalogue_is_private(text) RETURNS boolean LANGUAGE sql STABLE AS
        $$ SELECT privacy FROM public.stores WHERE id=$1 $$;
      CREATE FUNCTION is_staff_now() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('test.staff')='yes' $$;
      INSERT INTO products(id,owner_store_id,stock_by_store,deleted_at)
        SELECT md5(n::text)::uuid,
          CASE WHEN n%20=0 THEN NULL WHEN n%20=1 THEN ' ' WHEN n%20=2 THEN '' WHEN n%20=3 THEN 'missing'
               WHEN n%20=4 THEN 'U' WHEN n%20=5 THEN 'W' WHEN n%20=6 THEN 'V' WHEN n%20=7 THEN 'N'
               WHEN n%20=8 THEN '  ' WHEN n%2=0 THEN 'A' ELSE 'B' END,
          CASE n%7 WHEN 0 THEN '{"A":"1","b2":"-2"}'::jsonb WHEN 1 THEN '{"a2":0,"B":"x"}'::jsonb
            WHEN 2 THEN '{"a2":2,"V":0.5}'::jsonb WHEN 3 THEN '{"U":-1,"W":0}'::jsonb
            WHEN 4 THEN '{"extra1":3,"missing":9}'::jsonb WHEN 5 THEN NULL ELSE '{}'::jsonb END,
          CASE WHEN n%31=0 THEN now() ELSE NULL END
        FROM generate_series(1,10000) n;
      INSERT INTO verified_purchase_catalogue_receipts VALUES (md5('1')::uuid,'a2'),(md5('1')::uuid,'B2'),
       (md5('20')::uuid,'V'),(md5('20')::uuid,'V'),(md5('21')::uuid,'missing');
      INSERT INTO stock_transfers VALUES (md5('t1')::uuid,'B2','completed',now()),
       (md5('t2')::uuid,'A','completed_with_discrepancy',now()),
       (md5('t3')::uuid,'A','awaiting_approval',NULL);
      INSERT INTO stock_transfer_items VALUES (md5('t1')::uuid,md5('4')::uuid,1,NULL),
       (md5('t2')::uuid,md5('5')::uuid,0,2),(md5('t2')::uuid,md5('6')::uuid,NULL,2),
       (md5('t3')::uuid,md5('7')::uuid,1,1);
      GRANT SELECT ON products TO authenticated;
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      SET test.staff='yes'; SET test.allowed='B,B2';
    `);
    await db.exec(declaration(old));
    await db.exec(`REVOKE ALL ON FUNCTION public.readable_catalogue_product_ids() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.readable_catalogue_product_ids() TO authenticated;
      CREATE POLICY visible ON products FOR SELECT TO authenticated USING (id IN (SELECT readable_catalogue_product_ids()));`);
    const grants = async () => (await db.query("SELECT proacl,prosecdef,provolatile,proconfig FROM pg_proc WHERE oid='public.readable_catalogue_product_ids()'::regprocedure")).rows;
    const initial = await grants();
    const cases = ["A","a2","B","B2","A,B,U","U","V","W","N","Extra1","missing",",  ","A,a2,B,B2,U,V,W,N,Extra1,Extra2,Extra3,Extra4,Extra5,Extra6"];
    const measure = async () => {
      const results: unknown[] = [];
      for(const groupMode of ["many","one","none"]) {
        if(groupMode==="one") await db.exec("UPDATE stores SET group_id=CASE WHEN id IN ('U','V','W','N','','  ') THEN NULL ELSE 'X' END");
        if(groupMode==="none") await db.exec("UPDATE stores SET group_id=NULL");
        for(const allowed of cases) {
          await db.query("SELECT set_config('test.allowed',$1,false)",[allowed]);
          await db.exec("SET ROLE authenticated");
          const rows = (await db.query("SELECT id FROM products ORDER BY id")).rows;
          const direct = (await db.query("SELECT id FROM readable_catalogue_product_ids() id ORDER BY id")).rows;
          await db.exec("RESET ROLE");
          results.push({groupMode,allowed,rows,direct});
        }
      }
      await db.exec("UPDATE stores SET group_id=CASE WHEN id IN ('U','V','W','N','','  ') THEN NULL WHEN id IN ('A','a2') THEN 'X' WHEN id IN ('B','B2') THEN 'Y' ELSE id END");
      return results;
    };
    const oldRows = await measure();
    // Restore exact original groups for the comparison.
    const restore = "UPDATE stores SET group_id=CASE WHEN id='A' THEN 'X' WHEN id='a2' THEN ' X ' WHEN id IN ('B','B2') THEN 'Y' WHEN id IN ('V','  ') THEN ' ' WHEN id='' THEN '' WHEN id IN ('U','W','N') THEN NULL ELSE 'C'||substring(id from 6) END";
    await db.exec(restore);
    await db.exec(candidate);
    expect(await grants()).toEqual(initial);
    expect(await measure()).toEqual(oldRows);
    await db.exec(restore);
    await db.exec("SET test.staff='no'; SET test.allowed='A,B,U'; SET ROLE authenticated");
    expect((await db.query("SELECT id FROM products")).rows).toEqual([]);
    await db.exec("RESET ROLE; SET test.staff='yes'; SET test.allowed='A,a2,B,B2,U,V,W,N,Extra1,Extra2,Extra3,Extra4,Extra5,Extra6'");
    // Plan work and timings are observed on a 10k synthetic fixture only; no
    // wall-clock threshold is used as a correctness assertion.
    const plan = async (sql: string) => (await db.query<{ "QUERY PLAN": { Plan: unknown; "Execution Time": number }[] }>("EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) "+body(sql))).rows[0]!["QUERY PLAN"][0]!;
    const a = await plan(old), b = await plan(candidate);
    console.log("Synthetic visibility EXPLAIN ms", { before:a["Execution Time"], after:b["Execution Time"] });
    type Node = { "CTE Name"?: string; "Actual Loops"?: number; Plans?: Node[] };
    const flatten = (n: Node): Node[] => [n,...(n.Plans??[]).flatMap(flatten)];
    const ownerScans=flatten(b.Plan as Node).filter(n=>n["CTE Name"]==="authorized_owners");
    expect(ownerScans.length).toBeGreaterThan(0);
    expect(ownerScans.every(n=>n["Actual Loops"]===1)).toBe(true);
    await db.exec(rollback);
    expect(await grants()).toEqual(initial);
    expect((await db.query("SELECT prosrc FROM pg_proc WHERE oid='public.readable_catalogue_product_ids()'::regprocedure")).rows).toEqual([{prosrc:body(old)}]);
  } finally { await db.close(); }
}, 120000);
