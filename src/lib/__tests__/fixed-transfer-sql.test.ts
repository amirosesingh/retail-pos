import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { it, expect } from "vitest";

const fixture = (await import(
  new URL("../../../scripts/fixtures/transfer-dispatch-fixture.mjs", import.meta.url).href
)) as {
  fixtureSql: string;
  migration: string;
  ids: { child: string; product: string };
  seedSql: (options: { stock: number; cross: boolean; extra?: string }) => string;
  nativeIdentity: string;
  dispatchSql: (quantity: number, child: string, native: boolean) => string;
};
const sql = (name: string) =>
  readFileSync("supabase/migrations/" + name + ".sql", "utf8").replaceAll("\r\n", "\n");

it("enforces regular quantities before web and registered-till dispatch without changing the original proof", async () => {
  const db = new PGlite();
  const id = fixture.ids.product;
  try {
    await db.exec(fixture.fixtureSql);
    await db.exec(fixture.migration);
    await db.exec(`
     CREATE TABLE public.sales(id uuid PRIMARY KEY,is_refunded boolean);
     CREATE TABLE public.sale_items(id uuid PRIMARY KEY);
     CREATE TABLE public.purchase_order_items(id uuid PRIMARY KEY);
     ALTER TABLE public.item_activity_logs ADD COLUMN IF NOT EXISTS barcode text;

   `);
    const size = sql("20261225094737_branch_size_stock");
    await db.exec(size.slice(0, size.indexOf("ALTER FUNCTION private.sales_report_visibility")));
    const intake = sql("20261225114500_fixed_report_quantities");
    await db.exec(
      intake.slice(0, intake.indexOf("CREATE OR REPLACE FUNCTION private.sales_report_visibility")),
    );

    await db.exec(sql("20261225123500_regular_stock_transfers"));
    for (const native of [false, true]) {
      await db.exec("BEGIN");
      await db.exec(fixture.seedSql({ stock: 7, cross: native }));
      const run = crypto.randomUUID();
      await db.exec(`INSERT INTO private.size_counts(operation,branch,product,starts_at) VALUES('${run}','A','${id}',now());
      INSERT INTO private.size_balances(run,code,opening,on_hand,remaining,separate,fixed_quantity,fixed_left)
      VALUES('${run}','',2,7,2,true,5,5);`);
      if (native) await db.exec(fixture.nativeIdentity);
      const move = (qty: number) =>
        db.query<{ proof: { replayed: boolean } }>(
          fixture.dispatchSql(qty, fixture.ids.child, native),
        );
      const state = async () =>
        (
          await db.query(`select t.status,p.stock_by_store->>'A' physical, b.remaining::int regular,b.fixed_left,c.review,
       (select count(*)::int from item_activity_logs where activity_type='transfer_out') as movements
       from stock_transfers t,products p,private.size_counts c join private.size_balances b on b.run=c.operation
       where t.id='${fixture.ids.child}' and p.id='${id}'`)
        ).rows[0];
      await db.exec("SAVEPOINT attempt");
      await expect(move(3)).rejects.toMatchObject({
        code: "23514",
        message: expect.stringContaining("Short by 1"),
      });
      await db.exec("ROLLBACK TO SAVEPOINT attempt");
      expect(await state()).toMatchObject({
        status: "approved",
        physical: "7",
        regular: 2,
        fixed_left: 5,
        review: false,
        movements: 0,
      });
      await db.exec("SAVEPOINT disputed");
      await db.exec("UPDATE private.size_counts SET review=true");
      await expect(move(1)).rejects.toMatchObject({ code: "23514" });
      await db.exec("ROLLBACK TO SAVEPOINT disputed");
      await move(2);
      await db.exec("SET CONSTRAINTS ALL IMMEDIATE");
      expect((await move(2)).rows[0]!.proof.replayed).toBe(true);
      expect(await state()).toMatchObject({
        status: "dispatched",
        physical: "5",
        regular: 0,
        fixed_left: 5,
        review: false,
        movements: 1,
      });
      await db.exec(`UPDATE products SET stock_by_store='{"A":7}',stock_quantity=7 WHERE id='${id}';
        INSERT INTO item_activity_logs(product_id,product_name,store_id,activity_type,reference,quantity_delta,stock_before,stock_after,unit_cost,staff_name,note)
        VALUES('${id}','Fixture product','A','transfer_in','incoming',2,5,7,0,'Test','');`);
      expect(await state()).toMatchObject({
        physical: "7",
        regular: 2,
        fixed_left: 5,
        review: false,
      });
      await db.exec("ROLLBACK");
    }
    // Exhaust the transferable part of a sub-warehouse first. Leave its
    // separate units untouched and finish picking in the parent warehouse.
    await db.exec("BEGIN");
    const sub = crypto.randomUUID();
    await db.exec(
      fixture.seedSql({
        stock: 2,
        cross: false,
        extra: `
      INSERT INTO stores(id,name,code,group_id,parent_id,location_type)
       VALUES('A-SUB','Warehouse shelf','SUB','sports','A','sub_warehouse');
      UPDATE products SET stock_by_store='{"A":2,"A-SUB":6}',stock_quantity=8 WHERE id='${id}';
      INSERT INTO private.size_counts(operation,branch,product,starts_at) VALUES('${sub}','A-SUB','${id}',now());
      INSERT INTO private.size_balances(run,code,opening,on_hand,remaining,separate,fixed_quantity,fixed_left)
        VALUES('${sub}','',1,6,1,true,5,5);`,
      }),
    );
    await db.query(fixture.dispatchSql(3, fixture.ids.child, false));
    await db.exec("SET CONSTRAINTS ALL IMMEDIATE");
    expect(
      (
        await db.query(`SELECT stock_by_store, fixed_left, remaining::int regular,review
      FROM products p JOIN private.size_counts c ON c.product=p.id JOIN private.size_balances b ON b.run=c.operation
      WHERE p.id='${id}'`)
      ).rows,
    ).toEqual([{ stock_by_store: { A: 0, "A-SUB": 5 }, fixed_left: 5, regular: 0, review: false }]);
    await db.exec("ROLLBACK");
  } finally {
    await db.close();
  }
}, 30000);
