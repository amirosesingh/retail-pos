import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { visibilityDatabase, intakeDatabase } from "./fixtures/visibility-database";
import { readVisibility } from "../report-visibility";
import { acceptAllocations, sizeShare } from "../size-stock";
import type { Sale } from "@/core/types/pos-types";

it("posts separate intake, allocates sales, and removes only unsold units with exact evidence", async () => {
  const db = new PGlite();
  const id = crypto.randomUUID(),
    run = crypto.randomUUID();
  const read = {
    staff: "operator",
    branches: ["A"],
    purpose: "manage",
    version: 2,
    sizeVersion: 1,
    scope: "read",
  };
  const counts = (a: number, b: number, units: number) => [
    { code: "", qty: a, units: 0 },
    { code: "abcd", qty: b, units },
  ];
  const intake = {
    ...read,
    product: id,
    operation: run,
    sizeAction: "intake",
    barcode: "0089",
    name: "Boots",
    counts: counts(0, 2, 5),
  };
  const call = async (req: object) =>
    (
      await db.query<{ r: unknown }>("SELECT public.sales_report_visibility($1) r", [
        JSON.stringify(req),
      ])
    ).rows[0]!.r;
  const current = async () =>
    readVisibility(await call(read), ["A"], true)
      .get("A")!
      .sizes!.get(id)![0]!;
  const receipt = crypto.randomUUID(),
    item = crypto.randomUUID(),
    x = crypto.randomUUID();
  const ledger = async (sql: string) => db.exec("RESET ROLE; " + sql + " SET ROLE authenticated;");
  const file = (name: string) => readFileSync("supabase/migrations/" + name + ".sql", "utf8");
  const stock = async () =>
    (await db.query("SELECT stock_by_store FROM products WHERE id=$1", [id])).rows[0];
  try {
    await db.exec("CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;");
    await db.exec(visibilityDatabase(id));
    await db.exec(intakeDatabase);
    const schema = readFileSync("supabase/schema.sql", "utf8");
    const delta = schema.indexOf("CREATE OR REPLACE FUNCTION public.stock_apply_delta(");
    expect(delta).toBeGreaterThan(0);
    await db.exec("ALTER TABLE products ADD COLUMN updated_at timestamptz;");
    await db.exec(schema.slice(delta, schema.indexOf("$$;", delta) + 3));
    for (const name of [
      "20261225075047_sales_report_visibility",
      "20261225090801_management_report_periods",
      "20261225094737_branch_size_stock",
    ])
      await db.exec(file(name));
    const migration = file("20261225114500_fixed_report_quantities");
    await db.exec(
      "CREATE TABLE fixture_migrations(name text PRIMARY KEY); INSERT INTO fixture_migrations VALUES ('intake'); BEGIN",
    );
    await db.exec(migration);
    await expect(db.exec("INSERT INTO fixture_migrations VALUES ('intake')")).rejects.toThrow(
      /duplicate/,
    );
    await db.exec("ROLLBACK");
    await db.exec("SET ROLE authenticated");
    await expect(call(intake)).rejects.toThrow(/permission/);
    await db.exec("RESET ROLE");
    await db.exec(migration);
    await db.exec("SET ROLE authenticated");
    await expect(call(intake)).rejects.toThrow(/stock/i);
    await ledger(`UPDATE products SET stock_by_store='{"A":2,"B":11}',stock_quantity=13;`);
    for (const units of [-1, 1.2, 1000001, 0, null, "2"]) {
      await expect(
        call({ ...intake, counts: [intake.counts[0], { ...intake.counts[1], units }] }),
      ).rejects.toThrow(/quantit/);
    }
    await expect(call({ ...intake, branches: ["C"] })).rejects.toThrow(/access/);
    await expect(call({ ...intake, purpose: "view" })).rejects.toThrow(/permission/);
    await db.exec("SET fixture.denied='can_adjust_stock'");
    await expect(call(intake)).rejects.toThrow(/permission/);
    await db.exec("SET fixture.denied='none'");
    await ledger(`UPDATE app_users SET permissions='{"page:stock":false}';`);
    await expect(call(intake)).rejects.toThrow(/permissions/);
    await ledger(`UPDATE app_users SET permissions='{}';`);
    for (let i = 0; i < 2; i++) expect(await call(intake)).toEqual({ operation: run });
    await expect(call({ ...intake, barcode: "other" })).rejects.toThrow(/Different/);
    await expect(call({ ...intake, operation: crypto.randomUUID() })).rejects.toThrow(/Refresh/);
    expect(await stock()).toEqual({ stock_by_store: { A: 7, B: 11 } });
    const view = { ...read, purpose: "view" };
    const visible = readVisibility(await call(view), ["A"], true).get("A")!;
    expect(visible.sizes!.get(id)![0]!.balances).toBeUndefined();
    expect(visible.stockIntake).toBe(false);
    expect((await current()).balances).toMatchObject([
      { remaining: 0, fixed: 0 },
      { remaining: 2, fixed: 5, onHand: 7, sold: 0, entries: [{ units: 5 }] },
    ]);
    const close = {
      ...intake,
      sizeAction: "stockOut",
      operation: crypto.randomUUID(),
      run,
      reason: "Returned to supplier",
      counts: counts(0, 7, 5),
    };
    await expect(call({ ...close, reason: "  " })).rejects.toThrow(/reason/);
    await expect(call({ ...close, sizeAction: "close" })).rejects.toThrow(/stock-out/);
    // A physical correction already reduced this branch to six. Recounting
    // changes only the split. No second movement, received unit or sale.
    await ledger(`BEGIN;
      UPDATE products SET stock_by_store='{"A":6,"B":11}',stock_quantity=17,row_version=2 WHERE id='${id}';
      INSERT INTO item_activity_logs VALUES(gen_random_uuid(),'A','${id}','adjustment',null,-1);
      SET CONSTRAINTS ALL IMMEDIATE;`);
    expect((await current()).review).toBe(true);
    const recount = {
      ...close,
      sizeAction: "recount",
      stockVersion: (await current()).stockVersion,
      reason: "Physical count checked",
      operation: crypto.randomUUID(),
      counts: [
        { code: "", qty: 0, units: 0, beforeQty: 0, beforeUnits: 0 },
        { code: "abcd", qty: 6, units: 4, beforeQty: 7, beforeUnits: 5 },
      ],
    };
    const refuse = async (data: object, why: RegExp) => {
      await db.exec("SAVEPOINT refused");
      await expect(call(data)).rejects.toThrow(why);
      await db.exec("ROLLBACK TO SAVEPOINT refused");
    };
    await refuse({ ...recount, stockVersion: "1" }, /current stock/);
    await refuse({ ...recount, reason: "  " }, /reason/);
    await refuse({ ...recount, branches: ["C"] }, /access/);
    for (const bad of [{ units: 6 }, { qty: 5 }, { beforeUnits: 4 }, { beforeQty: 6 }])
      await refuse(
        { ...recount, counts: [recount.counts[0], { ...recount.counts[1], ...bad }] },
        /stock/,
      );
    await ledger(
      `UPDATE app_users SET role='staff',permissions='{"can_manage_report_visibility":true}';`,
    );
    await refuse(recount, /administrator|permission/i);
    await ledger("UPDATE app_users SET role='admin';");
    await call(recount);
    await call(recount);
    await refuse({ ...recount, operation: crypto.randomUUID() }, /current stock/);
    const checked = await current();
    expect(checked.review).toBe(false);
    expect(checked.recountedAt).toBeTruthy();
    expect(checked.balances![1]).toMatchObject({
      onHand: 6,
      remaining: 2,
      left: 4,
      adjustment: -1,
      sold: 0,
    });
    expect(await stock()).toEqual({ stock_by_store: { A: 6, B: 11 } });
    await db.exec("RESET ROLE");
    expect((await db.query("SELECT count(*)::int n FROM stock_adjustments")).rows).toEqual([
      { n: 1 },
    ]);
    expect(
      (
        await db.query(
          "SELECT request->>'reason' as note FROM private.size_changes WHERE operation=$1",
          [recount.operation],
        )
      ).rows,
    ).toEqual([{ note: recount.reason }]);
    await db.exec("SET ROLE authenticated");
    await call({ ...close, counts: counts(0, 6, 4) });
    expect(await stock()).toEqual({ stock_by_store: { A: 2, B: 11 } });
    await db.exec("ROLLBACK; SET ROLE authenticated");
    // A stock-out must also respect other tills' reservations and roll back its
    // operation evidence if the physical stock floor rejects the movement.
    const reservations = file("20261218151500_wholesale_till_reservations");
    await ledger(`CREATE SCHEMA pos_wholesale;
      ${reservations.slice(0, reservations.indexOf("CREATE OR REPLACE FUNCTION pos_wholesale.available"))}
      ${reservations.slice(reservations.indexOf("CREATE FUNCTION pos_wholesale.protect_units"), reservations.indexOf("CREATE FUNCTION pos_wholesale.protect_bookings"))}
      INSERT INTO pos_wholesale.till_grants(id,branch,terminal,registration,installation,actor,request,receipt)
        VALUES(gen_random_uuid(),'A',gen_random_uuid(),'test',gen_random_uuid(),auth.uid(),'{}','{}');
      INSERT INTO pos_wholesale.till_units SELECT id,'${id}','A',3,3 FROM pos_wholesale.till_grants;`);
    await expect(call(close)).rejects.toThrow(/reserved/);
    expect(await stock()).toEqual({ stock_by_store: { A: 7, B: 11 } });
    expect((await current()).balances![1]).toMatchObject({ left: 5, onHand: 7 });
    await ledger("UPDATE pos_wholesale.till_units SET remaining=0;");
    await ledger(`INSERT INTO sales(id,store_id,bill_number) VALUES ('${receipt}','A','S');
      INSERT INTO sale_items(id,sale_id,product_id,variant_code,quantity) VALUES ('${item}','${receipt}','${id}','abcd',3);
      SELECT public.stock_apply_delta(gen_random_uuid(),'${id}','A',-3);
      UPDATE sale_items SET quantity=3 WHERE id='${item}';`);
    await expect(call(close)).rejects.toThrow(/stock/i);
    expect((await current()).balances![1]).toMatchObject({
      remaining: 0,
      fixed: 5,
      onHand: 4,
      sold: 1,
    });
    const allocations = () => call({ ...view, receipts: [receipt] });
    expect(await allocations()).toMatchObject([{ prior: 2, qty: 3, separate: true }]);
    await ledger(`INSERT INTO item_activity_logs VALUES(gen_random_uuid(),'A','${id}','receive','abcd',2);
      SELECT public.stock_apply_delta(gen_random_uuid(),'${id}','A',2);`);
    expect((await current()).balances![1]).toMatchObject({ remaining: 2, onHand: 6, fixed: 5 });
    await db.exec("BEGIN");
    await ledger(
      `UPDATE sale_items SET refunded_qty=1 WHERE id='${item}'; SET CONSTRAINTS ALL IMMEDIATE;`,
    );
    expect((await current()).balances![1]).toMatchObject({
      remaining: 2,
      onHand: 7,
      fixed: 5,
      sold: 1,
    });
    await ledger(`UPDATE sales SET exchanged_to_bill_number='X' WHERE id='${receipt}';
      INSERT INTO sales(id,store_id,bill_number,original_bill_number) VALUES ('${x}','A','X','S');
      INSERT INTO sale_items(id,sale_id,product_id,variant_code,quantity) VALUES(gen_random_uuid(),'${x}','${id}','abcd',-1);`);
    expect((await current()).balances![1]).toMatchObject({
      remaining: 3,
      onHand: 8,
      fixed: 5,
      sold: 1,
    });
    expect(await call({ ...view, receipts: [x] })).toMatchObject([{ qty: -1, prior: -1 }]);
    await db.exec("ROLLBACK");
    await expect(call({ ...close, counts: counts(0, 6, 5) })).rejects.toThrow(/remaining/);
    const remove = { ...close, counts: counts(0, 6, 4) };
    await call(remove);
    await call(remove);
    const closed = await current();
    expect(Number.isFinite(closed.until)).toBe(true);
    expect(closed.balances![1]).toMatchObject({
      fixed: 5,
      sold: 1,
      left: 4,
      entries: [{ units: 5 }, { units: -4 }],
    });
    expect(await stock()).toEqual({ stock_by_store: { A: 2, B: 11 } });
    const rules = readVisibility(await call(view), ["A"], true);
    acceptAllocations(rules, [receipt], await allocations());
    await db.exec("RESET ROLE");
    const { created_at: createdAt } = (
      await db.query<{ created_at: Date }>("SELECT created_at FROM sales WHERE bill_number='S'")
    ).rows[0]!;
    expect(
      sizeShare(
        rules.get("A")!,
        {
          id: receipt,
          createdAt: createdAt.toISOString(),
          lines: [{ productId: id, saleItemId: item, variantCode: "abcd", qty: 3 }],
        } as Sale,
        0,
      ),
    ).toBe(1);
    expect(
      (
        await db.query(
          "SELECT delta,previous_stock,updated_stock, cost_impact::int AS cost FROM stock_adjustments ORDER BY created_at",
        )
      ).rows,
    ).toEqual([
      { delta: 5, previous_stock: 2, updated_stock: 7, cost: 15 },
      { delta: -4, previous_stock: 6, updated_stock: 2, cost: -12 },
    ]);
    expect((await db.query("SELECT count(*)::int AS n FROM private.size_changes")).rows).toEqual([
      { n: 2 },
    ]);
    // The deployed trigger archives the zero-opening row before its first delta.
    const lifecycle = file("20261009052645_restore_stocked_products_automatically");
    await db.exec(`
      ALTER TABLE products ADD COLUMN archived_at timestamptz;
      CREATE TABLE pos_settings(id integer PRIMARY KEY, integration_settings jsonb);
      INSERT INTO pos_settings VALUES(1,'{"autoArchiveZeroStock":true}');
    `);
    await db.exec(
      lifecycle.slice(
        lifecycle.indexOf("CREATE OR REPLACE FUNCTION public.apply_zero_stock_catalog_lifecycle"),
        lifecycle.indexOf(
          "CREATE OR REPLACE FUNCTION public.backfill_zero_stock_catalog_lifecycle",
        ),
      ),
    );
    const added = {
      ...intake,
      operation: crypto.randomUUID(),
      product: crypto.randomUUID(),
      price: "12.50",
      name: "New bag",
      barcode: "00042",
      counts: [{ code: "", qty: 0, units: 5 }],
    };
    await db.exec("SET ROLE authenticated; SET fixture.denied='can_add_new_product'");
    await expect(call(added)).rejects.toThrow(/permissions/);
    await db.exec("SET fixture.denied='none'");
    await expect(call({ ...added, barcode: "123" })).rejects.toThrow(/unavailable/);
    await call(added);
    await expect(
      call({
        ...added,
        operation: crypto.randomUUID(),
        product: crypto.randomUUID(),
        barcode: "00043",
        counts: [{ code: "", qty: 1, units: 5 }],
      }),
    ).rejects.toThrow(/stock/);
    await call(added);
    const status = async () =>
      (await db.query("SELECT is_archived FROM products WHERE id=$1", [added.product])).rows[0];
    expect(await status()).toEqual({ is_archived: false });
    const more = {
      ...added,
      price: undefined,
      operation: crypto.randomUUID(),
      run: added.operation,
      counts: [{ code: "", qty: 5, units: 2 }],
    };
    await call(more);
    expect(
      (
        await db.query("SELECT stock_quantity,selling_price FROM products WHERE id=$1", [
          added.product,
        ])
      ).rows,
    ).toEqual([{ stock_quantity: 7, selling_price: "12.50" }]);
    const all = {
      ...more,
      operation: crypto.randomUUID(),
      sizeAction: "stockOut",
      reason: "Removed",
      counts: [{ code: "", qty: 7, units: 7 }],
    };
    await call(all);
    expect(
      (await db.query("SELECT stock_quantity FROM products WHERE id=$1", [added.product])).rows,
    ).toEqual([{ stock_quantity: 0 }]);
    expect(await status()).toEqual({ is_archived: true });
    // An existing archived product cannot be restored by sending a creation price.
    await expect(call({ ...added, operation: crypto.randomUUID() })).rejects.toThrow(/unavailable/);
    await expect(
      call({ ...added, price: undefined, operation: crypto.randomUUID() }),
    ).rejects.toThrow(/Refresh/);
    // Restocking needs explicit consent on the existing barcode. Check the old
    // rejection above, then retry against the new writer in a disposable scope.
    await ledger(file("20261230084500_zero_stock_report_intake"));
    const restock = {
      ...added,
      price: undefined,
      restoreArchived: true,
      operation: crypto.randomUUID(),
      counts: [{ code: "", qty: 0, units: 1 }],
    };
    await expect(call({ ...restock, restoreArchived: undefined })).rejects.toThrow(/Refresh/);
    await expect(call({ ...restock, restoreArchived: "true" })).rejects.toThrow(/permissions/);
    await expect(call({ ...restock, price: "1" })).rejects.toThrow(/permissions/);
    await db.exec("SET fixture.denied='can_restore_product'");
    expect(await call(read)).toMatchObject([{ restoreIntake: false }]);
    await expect(call(restock)).rejects.toThrow(/permissions/);
    await db.exec("SET fixture.denied='none'");
    expect(await call(read)).toMatchObject([{ restoreIntake: true }]);
    expect(await call(view)).toMatchObject([{ restoreIntake: false }]);
    await expect(call({ ...restock, branches: ["C"] })).rejects.toThrow(/access/);
    await expect(call({ ...restock, barcode: "00043" })).rejects.toThrow(/Refresh/);
    await expect(call({ ...restock, counts: [{ code: "", qty: 1, units: 1 }] })).rejects.toThrow(
      /stock/,
    );
    await db.exec("BEGIN");
    await call(restock);
    await call(restock);
    await expect(call({ ...restock, operation: crypto.randomUUID() })).rejects.toThrow(
      /Refresh|zero stock/,
    );
    await db.exec("ROLLBACK; SET ROLE authenticated; BEGIN");
    await call(restock);
    await call(restock);
    expect(await status()).toEqual({ is_archived: false });
    expect(
      (
        await db.query("SELECT stock_quantity, selling_price FROM products WHERE id=$1", [
          added.product,
        ])
      ).rows,
    ).toEqual([{ stock_quantity: 1, selling_price: "12.50" }]);
    const mixed = crypto.randomUUID();
    await ledger(`INSERT INTO item_activity_logs VALUES(gen_random_uuid(),'A','${added.product}','receive','00042',2);
      SELECT public.stock_apply_delta(gen_random_uuid(),'${added.product}','A',2);
      INSERT INTO sales(id,store_id,bill_number) VALUES ('${mixed}','A','MIX');
      INSERT INTO sale_items(id,sale_id,product_id,quantity) VALUES(gen_random_uuid(),'${mixed}','${added.product}',3);
      SELECT public.stock_apply_delta(gen_random_uuid(),'${added.product}','A',-3);
      SET CONSTRAINTS ALL IMMEDIATE;`);
    expect(await call({ ...view, receipts: [mixed] })).toMatchObject([
      { qty: 3, prior: 2, separate: true },
    ]);
    expect(await status()).toEqual({ is_archived: true });
    await ledger(`UPDATE sales SET is_refunded=true WHERE id='${mixed}';
      SELECT public.stock_apply_delta(gen_random_uuid(),'${added.product}','A',3);`);
    const restored = readVisibility(await call(read), ["A"], true)
      .get("A")!
      .sizes!.get(added.product)!
      .at(-1)!;
    expect(restored.balances).toMatchObject([{ onHand: 3, remaining: 2, left: 1 }]);
    await db.exec("ROLLBACK; SET ROLE authenticated; BEGIN");
    await ledger(`UPDATE pos_settings SET integration_settings='{"autoArchiveZeroStock":false}';
      UPDATE products SET stock_by_store='{"A":0,"B":2}',stock_quantity=2 WHERE id='${added.product}';`);
    await expect(call(restock)).rejects.toThrow(/zero stock/);
    await db.exec("ROLLBACK; SET ROLE authenticated; BEGIN");
    await ledger(`UPDATE pos_settings SET integration_settings='{"autoArchiveZeroStock":false}';`);
    await call(restock);
    expect(await status()).toEqual({ is_archived: false });
    await db.exec("ROLLBACK; SET ROLE authenticated");
    // Active products must not need a restore grant, even with no opening stock.
    for (const opening of [0, 2]) {
      await db.exec("BEGIN");
      await ledger(`UPDATE pos_settings SET integration_settings='{"autoArchiveZeroStock":false}';
        UPDATE products SET is_archived=false,stock_by_store=jsonb_build_object('A',${opening}),
          stock_quantity=${opening} WHERE id='${added.product}';
        SET fixture.denied='can_restore_product';`);
      const active = {
        ...more,
        operation: crypto.randomUUID(),
        run: undefined,
        counts: [{ code: "", qty: opening, units: 5 }],
      };
      await call(active);
      await call(active);
      const check = readVisibility(await call(read), ["A"], true)
        .get("A")!
        .sizes!.get(added.product)!
        .find((p) => p.run === active.operation)!;
      expect(check.balances).toMatchObject([
        { onHand: opening + 5, remaining: opening, fixed: 5, left: 5 },
      ]);
      expect(
        (await db.query("SELECT stock_quantity, selling_price, is_archived FROM products WHERE id=$1", [
          added.product,
        ])).rows,
      ).toEqual([{ stock_quantity: opening + 5, selling_price: "12.50", is_archived: false }]);
      await db.exec("ROLLBACK; SET ROLE authenticated");
    }
    await ledger(`UPDATE pos_settings SET integration_settings='{"autoArchiveZeroStock":false}';
      UPDATE products SET is_archived=false WHERE id='${added.product}';
      SELECT public.stock_apply_delta(gen_random_uuid(),'${added.product}','A',-1);`);
    const negative = {
      ...more,
      operation: crypto.randomUUID(),
      run: undefined,
      counts: [{ code: "", qty: -1, units: 4 }],
    };
    await call(negative);
    const negativeSale = crypto.randomUUID();
    await ledger(`INSERT INTO sales(id,store_id,bill_number) VALUES ('${negativeSale}','A','PAST-ZERO');
      INSERT INTO sale_items(id,sale_id,product_id,quantity) VALUES (gen_random_uuid(),'${negativeSale}','${added.product}',5);
      SELECT public.stock_apply_delta(gen_random_uuid(),'${added.product}','A',-5);`);
    expect(await call({ ...view, receipts: [negativeSale] })).toMatchObject([{ qty: 5, prior: 1 }]);
    const last = async () =>
      readVisibility(await call(read), ["A"], true)
        .get("A")!
        .sizes!.get(added.product)!
        .at(-1)!.balances![0];
    expect(await last()).toMatchObject({ onHand: -2, fixed: 4, left: 0, remaining: 0, sold: 4 });
    await ledger(`UPDATE sales SET is_refunded=true WHERE id='${negativeSale}';
      SELECT public.stock_apply_delta(gen_random_uuid(),'${added.product}','A',5);`);
    expect(await last()).toMatchObject({ onHand: 3, fixed: 4, left: 4, remaining: 0 });
    await expect(db.query("SELECT * FROM private.report_stock_entries")).rejects.toThrow(
      /permission/,
    );
  } finally {
    await db.close();
  }
}, 25000);
