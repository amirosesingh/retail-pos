import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { it, expect } from "vitest";

it("keeps first cost immutable, protects prior prices, restricts evidence and leaves all receipt rows unchanged", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated;
      CREATE ROLE anon;
      CREATE ROLE service_role;
      CREATE SCHEMA private;
      CREATE TABLE products(id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT '2026-01-01',
        cost_price numeric NOT NULL, deleted_at timestamptz, visible boolean NOT NULL);
      CREATE TABLE sale_items(product_id uuid, unit_cost numeric, variant_code text);
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      CREATE POLICY catalog ON products FOR SELECT TO authenticated USING (visible);
      GRANT SELECT ON products TO authenticated;
      CREATE FUNCTION has_perm(text) RETURNS boolean LANGUAGE sql AS
        $$ SELECT $1 = 'can_view_cost_margin' AND current_setting('fixture.cost') = 'yes' $$;
      INSERT INTO products(id,cost_price,visible)
        SELECT md5(i::text)::uuid, CASE WHEN i=2 THEN 10 ELSE 0 END, i<>3 FROM generate_series(1,4) i;
      INSERT INTO sale_items SELECT id,0,NULL FROM products;
      INSERT INTO sale_items VALUES(md5('4')::uuid,7,NULL);
    `);
    const before = (await db.query("SELECT * FROM sale_items ORDER BY 1,2")).rows;
    const products = (await db.query("SELECT * FROM products ORDER BY 1")).rows;
    await db.exec(readFileSync("supabase/migrations/20261222033131_first_purchase_cost_evidence.sql", "utf8"));
    expect((await db.query("SELECT * FROM products ORDER BY 1")).rows).toEqual(products);
    await db.exec(`BEGIN; UPDATE products SET cost_price=9; ROLLBACK;`);
    expect((await db.query("SELECT * FROM private.product_first_costs")).rows).toEqual([]);
    await db.exec(`UPDATE products SET cost_price=10;
      UPDATE products SET cost_price=20;
      UPDATE products SET cost_price=0;
      UPDATE products SET cost_price=30;
      SET fixture.cost='yes'; SET ROLE authenticated;`);
    const read = "SELECT initial_purchase_cost(p)->>'cost' AS cost FROM products p WHERE p.id=md5($1)::uuid";
    expect((await db.query(read, ["1"])).rows).toEqual([{cost:"10"}]);
    for (const key of ["2","4"]) expect((await db.query(read,[key])).rows).toEqual([{cost:null}]);
    expect((await db.query(read, ["3"])).rows).toEqual([]);
    expect((await db.query("SELECT initial_purchase_cost(jsonb_populate_record(null::products,jsonb_build_object('id',md5('3')::uuid))) AS hidden")).rows).toEqual([{hidden:null}]);
    await db.exec("SET fixture.cost='no'");
    expect((await db.query(read, ["1"])).rows).toEqual([{cost:null}]);
    await db.exec("RESET ROLE");
    expect((await db.query("SELECT * FROM sale_items ORDER BY 1,2")).rows).toEqual(before);
    expect((await db.query("SELECT has_function_privilege('anon','public.initial_purchase_cost(public.products)','EXECUTE') AS granted")).rows)
      .toEqual([{granted:false}]);
  } finally { await db.close(); }
}, 30000);
