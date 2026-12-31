import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { intakeDatabase, visibilityDatabase } from "./fixtures/visibility-database";

const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const schema = read("supabase/schema.sql");
const migration = read("supabase/migrations/20261230234151_verify_stock_delta_balance.sql");
const item = crypto.randomUUID();
const db = new PGlite();
const move = (delta = 1, store = "B") => ({
  movement_id: crypto.randomUUID(),
  product_id: item,
  store_id: store,
  delta,
});
const batch = async (entry: ReturnType<typeof move>) =>
  (
    await db.query("SELECT status, balance FROM stock_apply_deltas($1::jsonb)", [
      JSON.stringify([entry]),
    ])
  ).rows[0];
const balance = async () =>
  (
    await db.query(`SELECT stock_quantity, stock_by_store, is_archived,
    (SELECT count(*)::int FROM stock_delta_applied) AS markers FROM products`)
  ).rows[0];
async function isolated(check: () => Promise<void>) {
  await db.exec("BEGIN");
  try {
    await check();
  } finally {
    await db.exec("ROLLBACK");
  }
}

beforeAll(async () => {
  await db.exec("CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;");
  await db.exec(visibilityDatabase(item));
  await db.exec(intakeDatabase);
  await db.exec(`ALTER TABLE products ADD COLUMN updated_at timestamptz, ADD COLUMN archived_at timestamptz;
    CREATE TABLE pos_settings(id integer PRIMARY KEY, integration_settings jsonb);
    INSERT INTO pos_settings VALUES(1,'{}');
    UPDATE products SET stock_quantity=0,stock_by_store='{}',is_archived=true,barcode_variants='[]';`);
  for (const name of [
    "stock_apply_delta",
    "stock_apply_deltas",
    "skip_stale_update",
    "products_bump_row_version",
    "update_updated_at_column",
  ]) {
    const start = schema.indexOf("CREATE OR REPLACE FUNCTION public." + name + "(");
    expect(start).toBeGreaterThan(0);
    await db.exec(schema.slice(start, schema.indexOf("$$;", start) + 3));
  }
  await db.exec(read("scripts/preparation/pos-sync-stock-movement-proof-v1.sql"));
  await db.exec(`REVOKE ALL ON FUNCTION stock_apply_delta(uuid,uuid,text,integer) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION stock_apply_delta(uuid,uuid,text,integer) TO authenticated, service_role;`);
  const lifecycle = read(
    "supabase/migrations/20261009052645_restore_stocked_products_automatically.sql",
  );
  await db.exec(
    lifecycle.slice(
      lifecycle.indexOf("CREATE OR REPLACE FUNCTION public.apply_zero_stock_catalog_lifecycle"),
      lifecycle.indexOf("CREATE OR REPLACE FUNCTION public.backfill_zero_stock_catalog_lifecycle"),
    ),
  );
  for (const name of [
    "20261225075047_sales_report_visibility",
    "20261225090801_management_report_periods",
    "20261225094737_branch_size_stock",
    "20261225114500_fixed_report_quantities",
    "20261230084500_zero_stock_report_intake",
  ])
    await db.exec(read("supabase/migrations/" + name + ".sql"));
  await db.exec(
    "CREATE TABLE test_ledger (version text PRIMARY KEY); INSERT INTO test_ledger VALUES ('stock');",
  );
  await db.exec("BEGIN");
  await lockedRow();
  await expect(db.exec("INSERT INTO test_ledger VALUES ('stock')")).rejects.toThrow(/duplicate/);
  await db.exec("ROLLBACK");
  expect(
    (
      await db.query(`SELECT md5(prosrc) AS proof FROM pg_proc
    WHERE oid='stock_apply_delta(uuid,uuid,text,integer)'::regprocedure`)
    ).rows[0],
  ).toEqual({ proof: "09aa9eea1317191e72abd7a75b7ed67d" });
}, 30000);

afterAll(async () => {
  await db.close();
});

// Reproduce the locked row seen by an older transaction after a newer
// catalogue edit commits. PGlite uses one connection, so stage the exact
// timing before installing the production triggers inside each rollback.
async function lockedRow(warehouse = 0, shop = 0) {
  const stock = { ...(warehouse ? { B: warehouse } : {}), ...(shop ? { A: shop } : {}) };
  await db.query(
    `UPDATE products SET row_version=3,updated_at=now()+interval '16.07 milliseconds',
    stock_quantity=$1,stock_by_store=$2::jsonb`,
    [warehouse + shop, JSON.stringify(stock)],
  );
  const triggers = schema
    .split("\n")
    .filter((line) =>
      /^CREATE TRIGGER products_(aa_stale_guard|row_version|set_updated_at) /.test(line),
    );
  expect(triggers).toHaveLength(3);
  for (const line of triggers) await db.exec(line);
  await db.exec(migration);
}

it("confirms one warehouse unit after a newer product edit and never repeats it", () =>
  isolated(async () => {
    await lockedRow();
    const add = move();
    expect(await batch(add)).toEqual({ status: "applied", balance: 1 });
    expect(await balance()).toEqual({
      stock_quantity: 1,
      stock_by_store: { B: 1 },
      markers: 1,
      is_archived: false,
    });
    expect(await batch(add)).toEqual({ status: "duplicate", balance: 1 });
    expect(await batch({ ...add, delta: 4 })).toMatchObject({ status: "refused" });
    expect(await batch({ ...add, store_id: "A" })).toMatchObject({ status: "refused" });
    expect(await batch(move(2, "C"))).toMatchObject({ status: "refused" });
    await db.exec("UPDATE products SET name='old',updated_at=now()-interval '5 seconds';");
    expect(
      (
        await db.query(
          `SELECT name,row_version::int,updated_at>=now()+interval '16.07 milliseconds' AS fresh FROM products`,
        )
      ).rows[0],
    ).toEqual({ name: "Boots", row_version: 4, fresh: true });
    expect(await batch(move(-1))).toEqual({ status: "applied", balance: 0 });
    expect(await batch(add)).toEqual({ status: "duplicate", balance: 0 });
    expect(await balance()).toMatchObject({ stock_quantity: 0, markers: 2, is_archived: true });
  }));

it.each([
  { kind: "existing", warehouse: 0, shop: 2, units: 5, restore: false },
  { kind: "active zero", warehouse: 1, shop: 0, units: 3, restore: false },
  { kind: "archived", warehouse: 0, shop: 0, units: 1, restore: true },
])(
  "keeps physical stock and intake history consistent after retry for $kind",
  ({ warehouse, shop, units, restore }) =>
    isolated(async () => {
      await lockedRow(warehouse, shop);
      const req = {
        staff: "operator",
        branches: ["A"],
        purpose: "manage",
        version: 2,
        sizeVersion: 1,
        scope: "read",
        sizeAction: "intake",
        operation: crypto.randomUUID(),
        product: item,
        name: "Boots",
        barcode: "0089",
        ...(restore ? { restoreArchived: true } : {}),
        counts: [{ code: "", qty: shop, units }],
      };
      await db.exec("SET LOCAL ROLE authenticated");
      for (let k = 0; k < 2; k++)
        await db.query("SELECT public.sales_report_visibility($1::jsonb)", [JSON.stringify(req)]);
      await db.exec("RESET ROLE");
      expect(await balance()).toEqual({
        stock_quantity: shop + units + warehouse,
        stock_by_store: { A: shop + units, ...(warehouse ? { B: warehouse } : {}) },
        markers: 1,
        is_archived: false,
      });
      expect(
        (
          await db.query(`SELECT on_hand,fixed_left,(SELECT count(*)::int FROM stock_adjustments) AS movements
    FROM private.size_balances`)
        ).rows,
      ).toEqual([{ on_hand: shop + units, fixed_left: units, movements: 1 }]);
    }),
);

it.each([
  "RETURN NULL;",
  "NEW.stock_quantity:=0; RETURN NEW;",
  "NEW.stock_by_store:='{}'; RETURN NEW;",
])("rejects silently lost or altered updates and rolls back the marker (%s)", (action) =>
  isolated(async () => {
    await lockedRow();
    await db.exec(`CREATE FUNCTION test_interference() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${action} END $$;
      CREATE TRIGGER zz_test BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION test_interference();`);
    const entry = move();
    expect(await batch(entry)).toMatchObject({ status: "refused" });
    expect(await balance()).toEqual({
      stock_quantity: 0,
      stock_by_store: {},
      markers: 0,
      is_archived: true,
    });
    await db.exec("DROP TRIGGER zz_test ON products");
    expect(await batch(entry)).toEqual({ status: "applied", balance: 1 });
  }),
);

it("rolls back intake history with a missing balance and allows the same operation after recovery", () =>
  isolated(async () => {
    await lockedRow(1);
    await db.exec(`CREATE FUNCTION suppress_stock_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RETURN NULL; END $$;
      CREATE TRIGGER zz_skip BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION suppress_stock_change();`);
    const request = JSON.stringify({
      staff: "operator",
      branches: ["A"],
      purpose: "manage",
      version: 2,
      sizeVersion: 1,
      scope: "read",
      sizeAction: "intake",
      operation: crypto.randomUUID(),
      product: item,
      name: "Boots",
      barcode: "0089",
      counts: [{ code: "", qty: 0, units: 3 }],
    });
    const receive = () => db.query("SELECT public.sales_report_visibility($1::jsonb)", [request]);
    await db.exec("SAVEPOINT attempt; SET LOCAL ROLE authenticated");
    await expect(receive()).rejects.toThrow(/POS_STOCK_BALANCE_NOT_CONFIRMED/);
    await db.exec("ROLLBACK TO attempt");
    expect(await balance()).toMatchObject({
      stock_quantity: 1,
      stock_by_store: { B: 1 },
      markers: 0,
    });
    for (const table of [
      "private.size_counts",
      "private.size_changes",
      "private.size_balances",
      "private.report_stock_entries",
      "public.stock_adjustments",
    ]) {
      expect((await db.query("SELECT count(*)::int AS n FROM " + table)).rows).toEqual([{ n: 0 }]);
    }
    await db.exec("DROP TRIGGER zz_skip ON products; SET LOCAL ROLE authenticated");
    await receive();
    await db.exec("RESET ROLE");
    expect(await balance()).toMatchObject({
      stock_quantity: 4,
      stock_by_store: { A: 3, B: 1 },
      markers: 1,
    });
  }));

it("refuses an unexpected predecessor without changing the database", () =>
  isolated(async () => {
    await lockedRow();
    await db.exec("SAVEPOINT repeated");
    await expect(db.exec(migration)).rejects.toThrow(/Unexpected stock writer/);
    await db.exec("ROLLBACK TO repeated");
    expect(await batch(move())).toEqual({ status: "applied", balance: 1 });
  }));

it("preserves the stock function grants", () =>
  isolated(async () => {
    await lockedRow();
    const sig = "public.stock_apply_delta(uuid,uuid,text,integer)";
    expect(
      (
        await db.query(
          `SELECT has_function_privilege('anon',$1::text,'execute') AS anon,
    has_function_privilege('authenticated',$1::text,'execute') AS staff,
    has_function_privilege('service_role',$1::text,'execute') AS service`,
          [sig],
        )
      ).rows[0],
    ).toEqual({ anon: false, staff: true, service: true });
  }));
