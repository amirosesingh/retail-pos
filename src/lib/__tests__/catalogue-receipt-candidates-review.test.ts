import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect,it } from "vitest";

const path = "docs/database/catalogue-receipt-candidates";
const change = readFileSync(path + "-review.sql","utf8");
const rollback = readFileSync(path + "-rollback-review.sql","utf8");
const original = rollback.slice(rollback.indexOf("CREATE OR REPLACE FUNCTION"));
const body = (sql:string) => sql.split("AS $function$")[1]!.split("$function$;")[0]!;

it("skips catalogue authorization when no qualifying receipt exists, preserving every direct helper and page permission", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
      CREATE SCHEMA private; GRANT USAGE ON SCHEMA private TO authenticated;
      CREATE TABLE stores(id text PRIMARY KEY,group_id text);
      INSERT INTO stores VALUES ('A','X'),('A2',' X '),('B','Y'),('B2','Y'),('U',NULL),('V',' ');
      CREATE TABLE products(id uuid PRIMARY KEY,owner_store_id text,deleted_at timestamptz);
      INSERT INTO products SELECT md5(n::text)::uuid, CASE WHEN n%2=0 THEN 'A' ELSE 'B' END,
        CASE WHEN n=5 THEN now() END FROM generate_series(1,10039)n;
      CREATE TABLE verified_purchase_catalogue_receipts(product_id uuid,store_id text);
      INSERT INTO verified_purchase_catalogue_receipts VALUES (md5('1')::uuid,'A'),(md5('2')::uuid,'A2'),
       (md5('2')::uuid,'A2'),(md5('3')::uuid,'B'),(md5('4')::uuid,'U'),(md5('5')::uuid,'A'),(md5('6')::uuid,'V'),
       (md5('missing')::uuid,'B'),(md5('7')::uuid,'missing');
      CREATE FUNCTION is_staff_now() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('test.staff')='yes' $$;
      CREATE FUNCTION has_perm(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1=current_setting('test.feature') $$;
      CREATE FUNCTION user_has_store_access(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1=ANY(string_to_array(current_setting('test.branches'),',')) $$;
      CREATE FUNCTION readable_catalogue_product_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS
        $$ SELECT id FROM public.products WHERE public.is_staff_now() AND owner_store_id=ANY(string_to_array(current_setting('test.owners'),',')) $$;
      SET test.staff='yes'; SET test.feature='can_view_inventory'; SET test.branches='A,A2,B,B2,U,V'; SET test.owners='A,B';
    `);
    await db.exec(original);
    await db.exec("REVOKE ALL ON FUNCTION private.catalogue_page_receipts(uuid[]) FROM PUBLIC,anon,service_role; GRANT EXECUTE ON FUNCTION private.catalogue_page_receipts(uuid[]) TO authenticated");
    const grants = async () => (await db.query("SELECT proacl::text,prosecdef,provolatile,proconfig FROM pg_proc WHERE oid='private.catalogue_page_receipts(uuid[])'::regprocedure")).rows;
    const before = await grants();
    const ids = "ARRAY(SELECT md5(n::text)::uuid FROM generate_series(1,10)n)";
    const noReceipts = "ARRAY(SELECT md5(n::text)::uuid FROM generate_series(1000,1249)n)";
    async function projections() {
      const out: unknown[]=[];
      for(const [staff,feature,branches,owners] of [
        ["yes","can_view_inventory","A,A2,B,B2,U,V","A,B"],
        ["yes","can_process_sale","A,A2","A"],
        ["yes","can_receive_transfer","B,B2","B"],
        ["yes","can_view_dashboard","U,V","A,B"],
        ["yes","never_granted","A,B","A,B"],
        ["no","can_view_inventory","A,B","A,B"],
        ["yes","can_view_inventory","A,B","none"],
      ]){
        await db.query("SELECT set_config('test.staff',$1,false),set_config('test.feature',$2,false),set_config('test.branches',$3,false),set_config('test.owners',$4,false)",[staff,feature,branches,owners]);
        await db.exec("SET ROLE authenticated");
        for(const array of [ids,noReceipts,"ARRAY[]::uuid[]","NULL::uuid[]","ARRAY(SELECT md5(n::text)::uuid FROM generate_series(1,501)n)"])
          out.push((await db.query("SELECT * FROM private.catalogue_page_receipts("+array+") ORDER BY product_id")).rows);
        await db.exec("RESET ROLE");
      }
      return out;
    }
    const expected = await projections();
    expect((expected[0] as unknown[]).length).toBeGreaterThan(0);
    await db.exec("SET test.staff='yes'; SET test.feature='can_view_inventory'; SET test.branches='A,A2,B,B2,U,V'; SET test.owners='A,B'");
    type Node={ "Subplan Name"?:string; "Actual Loops":number; "Actual Rows":number; Plans?:Node[]; };
    const plan = async (sql:string)=>{
      const result=await db.query<{"QUERY PLAN":{Plan:Node;"Execution Time":number}[]}>("EXPLAIN (ANALYZE,TIMING OFF,FORMAT JSON) "+body(sql).replaceAll("p_ids",noReceipts));
      return result.rows[0]!["QUERY PLAN"][0]!;
    };
    const oldPlan=await plan(original);
    await db.exec(change);
    expect(await grants()).toEqual(before);
    const newPlan=await plan(change);
    const flatten=(node:Node):Node[]=>[node,...(node.Plans??[]).flatMap(flatten)];
    const authorization=flatten(newPlan.Plan).find(node=>node["Subplan Name"]==="CTE visible_ids");
    expect(authorization).toBeDefined();
    expect(authorization!["Actual Rows"]).toBe(0);
    console.log("Synthetic empty-receipt page plan ms",oldPlan["Execution Time"],newPlan["Execution Time"]);
    expect(await projections()).toEqual(expected);
    for(const role of ["anon","service_role"]){
      await db.exec("SET ROLE "+role);
      await expect(db.query("SELECT private.catalogue_page_receipts(NULL::uuid[])")).rejects.toMatchObject({code:"42501"});
      await db.exec("RESET ROLE");
    }
    await db.exec(rollback);
    expect(await projections()).toEqual(expected);
    expect(await grants()).toEqual(before);
  } finally { await db.close(); }
},30_000);
