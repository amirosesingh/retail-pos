import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

const flags = ["can_process_sale","can_view_inventory","can_add_new_product","can_edit_product_details","can_adjust_stock","can_receive_purchase_order","can_create_transfer","can_receive_transfer","can_approve_transfer","can_view_sales_reports","can_view_dashboard"];
const predicate = flags.map(flag => `has_perm('${flag}'::text)`).join(" OR ");
const draft = readFileSync("supabase/migrations/20270102053937_catalogue_feature_permission_statement_scope.sql", "utf8");
const rollback = readFileSync("docs/database/catalogue-feature-policy-rollback-review.sql", "utf8");

it("hoists only the existing row-independent permission checks; keeps all catalogue rows and denials", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated; CREATE ROLE anon;
      CREATE TABLE public.products(id integer PRIMARY KEY, branch text, deleted_at timestamptz);
      INSERT INTO products SELECT n, CASE WHEN n<=5000 THEN 'A' ELSE 'B' END,
        CASE WHEN n IN (50,5050) THEN now() END FROM generate_series(1,10000) n;
      CREATE TABLE public.fixture_actor(id text PRIMARY KEY, allowed text[], active boolean);
      INSERT INTO fixture_actor VALUES ('staff', ARRAY['can_view_inventory'], true), ('denied', '{}', true), ('revoked', ARRAY['can_view_inventory'], false);
      CREATE FUNCTION public.has_perm(flag text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
        SELECT coalesce((SELECT active AND flag=ANY(allowed) FROM public.fixture_actor WHERE id=current_setting('fixture.actor',true)),false)
      $$;
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON products TO authenticated, anon;
      CREATE POLICY branch_read ON products FOR SELECT TO authenticated USING (branch=current_setting('fixture.branch',true));
      CREATE POLICY staff_feature_read ON products AS RESTRICTIVE FOR SELECT TO authenticated USING (${predicate});
      SET fixture.branch='A'; SET fixture.actor='staff';
      SET ROLE authenticated;
    `);
    const page = () => db.query("SELECT id FROM products WHERE deleted_at IS NULL ORDER BY id");
    const explain = () => db.query<{ "QUERY PLAN": string }>("EXPLAIN (ANALYZE, TIMING OFF) SELECT count(*) FROM products WHERE deleted_at IS NULL");
    const baseline = await page();
    expect(baseline.rows).toHaveLength(4999);
    const before = (await explain()).rows.map(r=>r["QUERY PLAN"]).join("\n");
    expect(before).not.toContain("InitPlan");
    await db.exec("RESET ROLE");
    await db.exec(draft);
    await db.exec("SET ROLE authenticated");
    expect((await page()).rows).toEqual(baseline.rows);
    const after = (await explain()).rows.map(r=>r["QUERY PLAN"]).join("\n");
    expect(after).toContain("InitPlan");
    expect(after).toMatch(/InitPlan[^\n]*\n\s*->\s*Result[^\n]*loops=1/);
    console.log("Permission gate plan before/after:", before, after);
    await db.exec("SET fixture.branch='B'");
    const b = await page();
    expect(b.rows).toHaveLength(4999);
    expect(b.rows[0]).toEqual({id:5001});
    for (const actor of ["denied","revoked","missing"]) {
      await db.exec(`SET fixture.actor='${actor}'`);
      expect((await page()).rows).toEqual([]);
    }
    await db.exec("RESET ROLE; SET fixture.actor='staff'; SET ROLE anon");
    expect((await page()).rows).toEqual([]);
    await db.exec("RESET ROLE");
    // Every individual permission must retain its prior authorization effect.
    for (const flag of flags) {
      await db.query("UPDATE fixture_actor SET allowed=ARRAY[$1]::text[] WHERE id='staff'", [flag]);
      await db.exec("SET ROLE authenticated");
      expect((await db.query("SELECT count(*)::int AS n FROM products WHERE deleted_at IS NULL")).rows).toEqual([{n:4999}]);
      await db.exec("RESET ROLE");
    }
    await expect(db.exec(draft)).rejects.toThrow("review before applying");
    await db.exec(rollback);
    await db.exec("SET ROLE authenticated; SET fixture.branch='A'");
    expect((await page()).rows).toEqual(baseline.rows);
  } finally { await db.close(); }
}, 90000);
