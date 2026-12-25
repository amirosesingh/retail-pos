import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

it("enforces location access, atomic import, retry and independent branch settings in PostgreSQL", async () => {
  const db = new PGlite();
  const id = "00000000-0000-4100-8000-000000000002";
  const old = { id, name: "Boots", barcode: "0089", line: 2, before: [] };
  const fresh = {
    id: "00000000-0000-4100-8000-000000000001",
    barcode: "0022",
    name: "Bag",
    price: "12.30",
    line: 3,
    before: [],
  };
  const base = {
    staff: "operator",
    branch: "A",
    branches: ["A", "B"],
    cluster: "X",
    scope: "cluster",
    hidden: true,
    items: [fresh, old],
  };
  const save = (opts = {}) => ({ ...base, operation: crypto.randomUUID(), ...opts });
  const read = { scope: "read", staff: "operator", branches: base.branches };
  const call = async (req: object) =>
    (
      await db.query<{ r: unknown }>("select public.sales_report_visibility($1) r", [
        JSON.stringify(req),
      ])
    ).rows[0]!.r;
  try {
    await db.exec(`
      CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
      CREATE SCHEMA private; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT md5('admin')::uuid $$;
      CREATE TABLE app_users(auth_user_id uuid, user_id text, role text, role_slug text, is_active boolean, store_id text);
      INSERT INTO app_users VALUES(auth.uid(),'operator','admin',NULL,true,NULL);
      CREATE TABLE stores(id text, is_active boolean, deleted_at text, group_id text);
      INSERT INTO stores VALUES('A',true,NULL,'X'),('B',true,NULL,'X'),('C',true,NULL,'Y'),('D',false,NULL,'X');
      CREATE TABLE products(id uuid PRIMARY KEY, barcode text UNIQUE,name text,sku text,stock_quantity int,stock_by_store jsonb,
        owner_store_id text,selling_price numeric,deleted_at text,barcode_aliases text[],barcode_variants jsonb);
      CREATE TABLE product_barcodes(barcode text);
      INSERT INTO products(id,barcode,name,sku,stock_quantity,owner_store_id,barcode_aliases,barcode_variants)
        VALUES('${id}','0089','Boots','SKU1',-2,'A','{123}','[{"code":"abcd"}]');
      INSERT INTO product_barcodes VALUES('pack');
      CREATE FUNCTION is_staff_now() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION user_has_store_access(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1<>'C' $$;
      CREATE FUNCTION product_available_in_catalogue(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $2<>current_setting('fixture.excluded') $$;
      CREATE FUNCTION private.clearance_received_product_ids(text[]) RETURNS SETOF uuid LANGUAGE sql AS $$ SELECT NULL::uuid WHERE false $$;
      CREATE FUNCTION has_perm(text) RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('fixture.denied')<>$1 $$;
      SET fixture.denied='none'; SET fixture.excluded='none';
      GRANT SELECT ON products TO authenticated;
    `);
    await db.exec(
      readFileSync("supabase/migrations/20261225075047_sales_report_visibility.sql", "utf8"),
    );
    await db.exec("SET ROLE anon");
    await expect(call(read)).rejects.toThrow(/permission denied/);
    await db.exec("SET ROLE authenticated");
    const products = async () => (await db.query("select * from products order by id")).rows;
    const before = await products();
    await expect(db.query("select * from private.report_hidden_products")).rejects.toThrow(
      /permission denied/,
    );
    await expect(call({ ...read, staff: "other" })).rejects.toThrow(/administrator/);
    await expect(call({ ...read, branches: ["C"] })).rejects.toThrow(/administrator/);
    await expect(call(save({ branches: ["A", "D"] }))).rejects.toThrow(/administrator/);
    await expect(call(save({ branches: ["A"] }))).rejects.toThrow(/Cluster/);
    await expect(call(save({ scope: "branch" }))).rejects.toThrow(/Inventory/);
    for (const permission of [
      "can_view_inventory",
      "can_view_sales_reports",
      "can_bulk_edit_products",
      "can_edit_product_price",
      "can_add_new_product",
    ]) {
      await db.exec("SET fixture.denied='" + permission + "'");
      await expect(call(save())).rejects.toThrow(/access denied/);
    }
    await db.exec("SET fixture.denied='none'");
    for (const barcode of ["0089", "89", "pack", "123", "sKu1", "aBCd"])
      await expect(call(save({ items: [{ ...fresh, barcode }] }))).rejects.toThrow(
        /code unavailable/,
      );
    await db.exec("SET fixture.excluded='B'");
    await expect(call(save())).rejects.toThrow(/unavailable/);
    await db.exec("SET fixture.excluded='none'");
    await expect(call(save({ items: [fresh, { ...old, name: "Stale" }] }))).rejects.toThrow(
      /product changed/,
    );
    expect(await products()).toEqual(before);
    expect(await call(read)).toEqual([
      { branch: "A", products: [] },
      { branch: "B", products: [] },
    ]);
    const request = save();
    expect(await call(request)).toEqual({ operation: request.operation, count: 2 });
    expect(await call(request)).toEqual({ operation: request.operation, count: 2 });
    await expect(call({ ...request, items: [old] })).rejects.toThrow(/another review/);
    expect(await products()).toEqual([
      expect.objectContaining({
        name: "Bag",
        stock_quantity: 0,
        stock_by_store: {},
        owner_store_id: "A",
        selling_price: "12.30",
      }),
      ...before,
    ]);
    expect(await call(read)).toEqual(
      base.branches.map((branch) => ({ branch, products: [fresh.id, id] })),
    );
    await expect(call(save({ items: [old] }))).rejects.toThrow(/visibility changed/);
    await call(
      save({
        branch: "B",
        branches: ["B"],
        scope: "branch",
        hidden: false,
        items: [{ ...old, before: ["B"] }],
      }),
    );
    await call(request);
    expect(await call(read)).toEqual([
      { branch: "A", products: [fresh.id, id] },
      { branch: "B", products: [fresh.id] },
    ]);
    await db.exec("RESET ROLE; UPDATE app_users SET store_id='A'; SET ROLE authenticated");
    await expect(call(request)).rejects.toThrow(/administrator/);
    await db.exec("RESET ROLE; UPDATE app_users SET is_active=false; SET ROLE authenticated");
    await expect(call({ ...read, branches: ["A"] })).rejects.toThrow(/administrator/);
  } finally {
    await db.close();
  }
}, 30000);
