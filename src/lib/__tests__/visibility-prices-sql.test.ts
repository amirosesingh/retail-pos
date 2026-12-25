import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { visibilityDatabase } from "./fixtures/visibility-database";

it("saves each reviewed price with its visibility batch exactly once, or rolls both back", async () => {
  const db = new PGlite();
  const id = crypto.randomUUID();
  const migration = (file: string) => readFileSync("supabase/migrations/" + file + ".sql", "utf8");
  try {
    await db.exec("CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;");
    await db.exec(visibilityDatabase(id));
    await db.exec(`
      ALTER TABLE products ADD COLUMN row_version integer DEFAULT 1, ADD COLUMN category text,
        ADD COLUMN product_group text, ADD COLUMN sub_category text, ADD COLUMN brand text, ADD COLUMN unit text,
        ADD COLUMN reorder_level integer, ADD COLUMN tax_rate numeric, ADD COLUMN ecom_price numeric,
        ADD COLUMN ecom_visible boolean, ADD COLUMN updated_at timestamptz;
      UPDATE products SET selling_price=10;
      CREATE TABLE settings_scoped(scope text,scope_id text,key text,value jsonb,row_version int,updated_by text,updated_at timestamptz,
        is_overridden boolean,PRIMARY KEY(scope,scope_id,key));
      GRANT SELECT ON settings_scoped TO authenticated;
      CREATE TABLE fixture_history(name text primary key,statements text[]);
      INSERT INTO fixture_history VALUES ('price','{}');
    `);
    for (const file of [
      "20261222061000_catalogue_update_sheet",
      "20261225075047_sales_report_visibility",
      "20261225090801_management_report_periods",
      "20261225094737_branch_size_stock",
    ])
      await db.exec(migration(file));
    const sql = migration("20261225104255_visibility_import_prices");
    const install = () =>
      db.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.query("INSERT INTO fixture_history VALUES ('price',ARRAY[$1::text])", [sql]);
      });
    await expect(install()).rejects.toMatchObject({ code: "23505" });
    expect(
      (await db.query("select to_regprocedure('public.save_visibility_import(jsonb)') fn")).rows,
    ).toEqual([{ fn: null }]);
    await db.exec("DELETE FROM fixture_history");
    await install();
    const call = async (req: object) =>
      (
        await db.query<{ r: unknown }>("SELECT public.save_visibility_import($1) r", [
          JSON.stringify(req),
        ])
      ).rows[0]!.r;
    const fresh = {
      id: crypto.randomUUID(),
      barcode: "0038",
      name: "Runner",
      line: 3,
      price: "6.25",
      before: [],
      revisions: {},
    };
    const old = { id, barcode: "0089", name: "Boots", line: 2, before: [], revisions: {} };
    const make = async (scope: string, price: number) => {
      const items = [{ id, line: 2, revision: "1", values: { price } }];
      const result = await db.query<{ r: { plan: unknown[] } }>(
        "SELECT public.review_catalogue_sheet('A',$1) r",
        [JSON.stringify({ staff: "operator", scope, items })],
      );
      return {
        scope: "branch",
        branches: ["A"],
        branch: "A",
        version: 2,
        staff: "operator",
        hidden: true,
        operation: crypto.randomUUID(),
        items: [old, fresh],
        pricing: { scope, items, plan: result.rows[0]!.r.plan },
      };
    };
    await db.exec("SET ROLE anon");
    await expect(call({})).rejects.toMatchObject({ code: "42501" });
    await db.exec("SET ROLE authenticated");
    const request = await make("branch", 12.35);
    const snapshot = async () =>
      (await db.query("SELECT name,stock_quantity,selling_price FROM products ORDER BY name")).rows;
    const original = await snapshot();
    await expect(call({ ...request, branches: ["C"], branch: "C" })).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      call({
        ...request,
        pricing: {
          ...request.pricing,
          items: [{ id, line: 2, values: { price: 12.35, new_name: "Other" } }],
        },
      }),
    ).rejects.toThrow(/regular selling/);
    await expect(
      call({
        ...request,
        pricing: {
          ...request.pricing,
          items: [{ id: fresh.id, line: 3, values: { price: 12.35 } }],
        },
      }),
    ).rejects.toThrow(/regular selling/);
    await db.exec("SET fixture.denied='can_edit_product_price'");
    await expect(call({ ...request, items: [old] })).rejects.toMatchObject({ code: "42501" });
    await db.exec("SET fixture.denied='none'");
    await expect(call({ ...request, pricing: { ...request.pricing, plan: [{}] } })).rejects.toThrow(
      /changed/,
    );
    expect(await snapshot()).toEqual(original);
    await db.exec("RESET ROLE; UPDATE products SET selling_price=11");
    await db.exec("SET ROLE authenticated");
    await expect(call(request)).rejects.toThrow(/changed/);
    await db.exec("RESET ROLE; UPDATE products SET selling_price=10; SET ROLE authenticated");
    const receipt = await call(request);
    expect(receipt).toEqual({ operation: request.operation, count: 2, priceCount: 1 });
    expect(await call(request)).toEqual(receipt);
    await expect(
      call({ ...request, pricing: { ...request.pricing, scope: "shared" } }),
    ).rejects.toThrow(/another review/);
    expect(await snapshot()).toEqual([
      ...original,
      { name: "Runner", stock_quantity: 0, selling_price: "6.25" },
    ]);
    const branchPrices = async () =>
      (await db.query("SELECT scope_id,value,row_version FROM settings_scoped")).rows;
    const overrides = [{ scope_id: "A", value: { selling_price: 12.35 }, row_version: 1 }];
    expect(await branchPrices()).toEqual(overrides);
    const next = await make("shared", 14);
    expect(next.pricing.plan).toMatchObject([
      { before: { price: 10 }, changes: { price: 14 }, effectivePrice: 12.35 },
    ]);
    const repeat = {
      ...next,
      items: [{ ...old, before: ["A"], revisions: { A: request.operation } }],
    };
    await expect(call({ ...repeat, items: [old] })).rejects.toThrow(/visibility changed/);
    expect((await snapshot())[0]).toEqual(original[0]);
    await call(repeat);
    expect((await snapshot())[0]).toEqual({
      name: "Boots",
      stock_quantity: 16,
      selling_price: "14",
    });
    expect(await branchPrices()).toEqual(overrides);
    await db.exec("RESET ROLE");
    expect(
      (await db.query("SELECT count(*) n FROM private.report_visibility_periods")).rows,
    ).toEqual([{ n: 2 }]);
    expect(
      (await db.query("SELECT count(*) n FROM private.catalogue_sheet_receipts")).rows,
    ).toEqual([{ n: 2 }]);
  } finally {
    await db.close();
  }
}, 30000);
