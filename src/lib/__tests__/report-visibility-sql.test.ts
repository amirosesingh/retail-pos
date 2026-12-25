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
    const products = async () =>
      (await db.query<{ barcode: string }>("select * from products order by id")).rows;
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
    await db.exec(
      "RESET ROLE; ALTER TABLE app_users ADD COLUMN permissions jsonb DEFAULT '{}'; UPDATE app_users SET is_active=true,store_id=NULL",
    );
    await db.exec(
      readFileSync("supabase/migrations/20261225090801_management_report_periods.sql", "utf8"),
    );
    await db.exec("SET ROLE authenticated");
    const dated = { ...read, version: 2, purpose: "view" };
    const list = () =>
      call(dated) as Promise<
        {
          branch: string;
          products: string[];
          periods: {
            product: string;
            from: string | null;
            until: string | null;
            operation: string;
          }[];
        }[]
      >;
    const branch = { version: 2, branch: "B", branches: ["B"], scope: "branch" };
    expect((await list())[0]?.products).toEqual([fresh.id, id]);
    await expect(db.query("select * from private.report_visibility_periods")).rejects.toThrow(
      /permission denied/,
    );
    const closeOld = save({
      ...branch,
      hidden: false,
      items: [{ ...old, before: ["A"], revisions: { A: null } }],
      branch: "A",
      branches: ["A"],
    });
    await call(closeOld);
    expect((await list())[0]?.periods[0]).toMatchObject({
      product: id,
      from: null,
      until: expect.any(String),
    });
    await expect(call(read)).rejects.toThrow(/Update/);
    const add = { ...fresh, id: crypto.randomUUID(), barcode: "0023", revisions: {} };
    const item = { ...old, revisions: {} };
    const period = save({
      ...branch,
      items: [item, add],
      from: "2026-01-01T00:00:00.000Z",
      until: "2026-01-02T00:00:00.000Z",
    });
    await expect(call({ ...period, until: "2026-01-01T00:00:00.000Z" })).rejects.toThrow(/End/);
    await call(period);
    await call(period);
    expect((await list())[1]?.periods).toHaveLength(2);
    expect((await products()).filter((p) => p.barcode === "0023")).toMatchObject([
      { stock_quantity: 0 },
    ]);
    await expect(
      call({ ...period, operation: crypto.randomUUID(), items: [item] }),
    ).rejects.toThrow(/overlaps/);
    const correct = {
      ...period,
      operation: crypto.randomUUID(),
      items: [item],
      correct: period.operation,
      from: "2026-01-01T12:00:00.000Z",
      previousEnd: "2026-01-02T00:00:00.000Z",
      reason: "Reviewed start",
    };
    await expect(call({ ...correct, reason: "" })).rejects.toThrow(/administrator/);
    await expect(call({ ...correct, previousEnd: null })).rejects.toThrow(/period changed/);
    await call(correct);
    await call(correct);
    await expect(call({ ...correct, operation: crypto.randomUUID() })).rejects.toThrow(
      /period changed/,
    );
    expect((await list())[1]?.periods).toHaveLength(2);
    expect(Date.parse((await list())[1]!.periods.find((p) => p.product === id)!.from!)).toBe(
      Date.parse(correct.from),
    );
    const start = save({ ...branch, items: [item] });
    await call(start);
    const close = (rev: string) =>
      save({ ...branch, hidden: false, items: [{ ...old, before: ["B"], revisions: { B: rev } }] });
    await expect(call(close(period.operation))).rejects.toThrow(/visibility changed/);
    await call(close(start.operation));
    await expect(call({ ...start, operation: crypto.randomUUID(), version: 1 })).rejects.toThrow(
      /Update/,
    );
    await db.exec("RESET ROLE; UPDATE app_users SET role='staff'; SET ROLE authenticated");
    await expect(list()).rejects.toThrow(/access/);
    await db.exec(
      `RESET ROLE; UPDATE app_users SET permissions='{"can_view_filtered_sales":true}'; SET ROLE authenticated`,
    );
    await list();
    await expect(call(period)).rejects.toThrow(/access/);
    await expect(call({ ...dated, purpose: "manage" })).rejects.toThrow(/access/);
    await db.exec(
      `RESET ROLE; UPDATE app_users SET permissions='{"can_manage_report_visibility":true}'; SET ROLE authenticated`,
    );
    await expect(list()).rejects.toThrow(/access/);
    await call({ ...dated, purpose: "manage" });
    await expect(call(correct)).rejects.toThrow(/administrator/);
    await call(period);
    await db.exec("SET fixture.denied='can_manage_report_visibility'");
    await expect(call(period)).rejects.toThrow(/access/);
    await db.exec(
      "SET fixture.denied='none'; RESET ROLE; UPDATE app_users SET store_id='A'; SET ROLE authenticated",
    );
    await expect(call(period)).rejects.toThrow(/access/);
  } finally {
    await db.close();
  }
}, 30000);
