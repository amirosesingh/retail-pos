import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { visibilityDatabase, intakeDatabase } from "./fixtures/visibility-database";
import { expect, it } from "vitest";

it("counts, receives and issues each size once, reverses exact credits and rejects other branches", async () => {
  const db = new PGlite();
  const id = "00000000-0000-4100-8000-000000000002";
  const operation = crypto.randomUUID();
  const req = {
    staff: "operator",
    branches: ["A"],
    version: 2,
    sizeVersion: 1,
    purpose: "manage",
    scope: "read",
  };
  const open = {
    ...req,
    sizeAction: "open",
    operation,
    product: id,
    barcode: "0089",
    counts: [
      { code: "", qty: 3, separate: false },
      { code: "abcd", qty: 2, separate: true },
    ],
  };
  const call = async (payload: object) =>
    (
      await db.query<{
        r: { sizePeriods: { balances: import("../size-stock").SizeBalance[]; until?: string }[] }[];
      }>("SELECT public.sales_report_visibility($1) r", [JSON.stringify(payload)])
    ).rows[0]!.r;
  const balances = async () => (await call(req))[0].sizePeriods[0].balances;
  const read = () => db.query("select * from private.size_balances");
  try {
    await db.exec("CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;");
    await db.exec(visibilityDatabase(id));
    const file = (name: string) => readFileSync("supabase/migrations/" + name + ".sql", "utf8");
    await db.exec(file("20261225075047_sales_report_visibility"));
    await db.exec(file("20261225090801_management_report_periods"));
    const migration = file("20261225094737_branch_size_stock");
    await db.exec("BEGIN");
    await db.exec(migration);
    await db.exec("ROLLBACK");
    await db.exec(migration);
    const earlier = crypto.randomUUID();
    await db.exec(`INSERT INTO sales(id,store_id,bill_number,created_at) VALUES ('${earlier}','A','BEFORE',now()-interval '1 day');
    INSERT INTO sale_items(id,sale_id,product_id,quantity) VALUES(gen_random_uuid(),'${earlier}','${id}',2);`);
    await db.exec("SET ROLE authenticated");
    await expect(read()).rejects.toThrow(/permission denied/);
    await expect(call({ ...open, branches: ["C"] })).rejects.toThrow(/access/);
    await expect(call({ ...open, purpose: "view" })).rejects.toThrow(/permission/);
    await db.exec("SET fixture.denied='can_adjust_stock'");
    await expect(call(open)).rejects.toThrow(/permission/);
    await db.exec("SET fixture.denied='none'");
    await expect(
      call({ ...open, counts: [{ code: "", qty: 2, separate: false }] }),
    ).rejects.toThrow(/barcodes/);
    await expect(
      call({ ...open, counts: open.counts.map((c) => ({ ...c, qty: 1 })) }),
    ).rejects.toThrow(/Stock/);
    const whole = {
      ...req,
      scope: "branch",
      branch: "A",
      hidden: true,
      operation: crypto.randomUUID(),
      items: [{ id, name: "Boots", barcode: "0089", before: [], revisions: {} }],
    };
    expect(await call(open)).toEqual({ operation });
    // Existing delivery rules and confirmed retries survive the upgrade.
    await db.exec("RESET ROLE");
    await db.exec(intakeDatabase);
    await db.exec(file("20261225114500_fixed_report_quantities"));
    await db.exec("SET ROLE authenticated");
    await expect(call({ ...open, operation: crypto.randomUUID() })).rejects.toThrow(/Update the POS/);
    await expect(call(whole)).rejects.toThrow(/size tracking dates/);
    expect(await call(open)).toEqual({ operation });
    expect((await db.query("select stock_by_store from products")).rows[0]).toEqual({
      stock_by_store: { A: 5, B: 11 },
    });
    await expect(call({ ...req, sizeVersion: undefined })).rejects.toThrow(/Update the POS/);
    expect((await call({ ...req, purpose: "view" }))[0].sizePeriods[0].balances).toBeUndefined();
    const sale = crypto.randomUUID(),
      item = crypto.randomUUID(),
      exchange = crypto.randomUUID();
    const activity = crypto.randomUUID();
    await db.exec(`RESET ROLE;
 INSERT INTO item_activity_logs VALUES('${activity}','A','${id}','receive','abcd',5);
 INSERT INTO item_activity_logs VALUES('${activity}','A','${id}','receive','abcd',5) ON CONFLICT(id) DO UPDATE SET quantity_delta=excluded.quantity_delta;
 INSERT INTO sales(id,store_id,bill_number) VALUES ('${sale}','A','TEST');
 INSERT INTO sale_items(id,sale_id,product_id,variant_code,quantity) VALUES ('${item}','${sale}','${id}','abcd',3);
 UPDATE sale_items SET quantity=3 WHERE id='${item}';
 SET ROLE authenticated;`);
    expect(await balances()).toMatchObject([
      { remaining: 3, onHand: 3 },
      { remaining: 0, onHand: 4 },
    ]);
    expect(await call({ ...req, purpose: "view", receipts: [sale] })).toMatchObject([
      { prior: 2, qty: 3, code: "abcd", separate: true },
    ]);
    expect(await call({ ...req, branches: ["B"], purpose: "view", receipts: [sale] })).toEqual([]);
    // Rehearse the alternative return path on the same 2+1 line. Roll the
    // disposable transaction back before testing an exchange on this receipt.
    await db.exec(`RESET ROLE; BEGIN; SET CONSTRAINTS ALL IMMEDIATE;
      UPDATE sale_items SET refunded_qty=1 WHERE id='${item}'; SET ROLE authenticated;`);
    expect((await balances())[1]).toMatchObject({ remaining: 0, onHand: 5 });
    await db.exec(
      `RESET ROLE; UPDATE sale_items SET refunded_qty=2 WHERE id='${item}'; SET ROLE authenticated;`,
    );
    expect((await balances())[1]).toMatchObject({ remaining: 1, onHand: 6 });
    await db.exec(
      `RESET ROLE; UPDATE sales SET is_refunded=true WHERE id='${sale}'; SET ROLE authenticated;`,
    );
    expect((await balances())[1]).toMatchObject({ remaining: 2, onHand: 7 });
    await db.exec("ROLLBACK; SET ROLE authenticated");
    expect((await balances())[1]).toMatchObject({ remaining: 0, onHand: 4 });
    await db.exec(`RESET ROLE;
 BEGIN;
 INSERT INTO sales(id,store_id,bill_number,original_bill_number) VALUES ('${exchange}','A','EX','TEST');
 INSERT INTO sale_items(id,sale_id,product_id,variant_code,quantity) VALUES
  (gen_random_uuid(),'${exchange}','${id}','abcd',-1),(gen_random_uuid(),'${exchange}','${id}',null,1);
 UPDATE sales SET exchanged_to_bill_number='EX' WHERE id='${sale}';
 COMMIT;
 SET ROLE authenticated;`);
    expect(await balances()).toMatchObject([
      { remaining: 2, onHand: 2 },
      { remaining: 0, onHand: 5 },
    ]);
    expect(await call({ ...req, purpose: "view", receipts: [exchange] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ prior: 0, qty: -1, code: "abcd" })]),
    );
    const second = crypto.randomUUID();
    await db.exec(`RESET ROLE;
 INSERT INTO sales(id,store_id,bill_number) VALUES ('${second}','A','S2');
 INSERT INTO sale_items(id,sale_id,product_id,quantity) VALUES (gen_random_uuid(),'${second}','${id}',2);
 UPDATE sale_items SET refunded_qty=1 WHERE sale_id='${second}';
 SET ROLE authenticated;`);
    expect((await balances())[0]).toMatchObject({ remaining: 1, onHand: 1 });
    await db.exec(`RESET ROLE; BEGIN;
 UPDATE sale_items SET refunded_qty=2 WHERE sale_id='${second}';
 UPDATE sales SET is_refunded=true WHERE id='${second}'; COMMIT; SET ROLE authenticated;`);
    expect((await balances())[0]).toMatchObject({ remaining: 2, onHand: 2 });
    await expect(call({ ...req, receipts: [sale] })).rejects.toThrow(/authorized/);
    await expect(
      call({ ...req, purpose: "view", receipts: Array(251).fill(sale) }),
    ).rejects.toThrow(/250/);
    await expect(call({ ...open, counts: open.counts.slice().reverse() })).rejects.toThrow(
      /Different/,
    );
    await db.exec(`RESET ROLE;
    UPDATE sale_items SET refunded_qty=1 WHERE sale_id='${earlier}';
    UPDATE sales SET is_refunded=true WHERE id='${earlier}';
    SET ROLE authenticated;`);
    expect((await balances())[0]).toMatchObject({ remaining: 4, onHand: 4 });
    expect(await call({ ...req, purpose: "view", receipts: [earlier] })).toEqual([]);
    await db.exec(`RESET ROLE;
      INSERT INTO item_activity_logs VALUES(gen_random_uuid(),'B','${id}','adjustment',null,1);
      SET ROLE authenticated;`);
    expect((await call(req))[0].sizePeriods[0]).toMatchObject({ review: false });
    const po = crypto.randomUUID();
    // Posting the final version of a draft can change a size. Match the
    // committed receiving movements before treating it as a correction.
    await db.exec(`RESET ROLE;
      INSERT INTO purchase_orders VALUES('${po}','A','draft','PO-TEST','001');
      INSERT INTO purchase_order_items VALUES(gen_random_uuid(),'${po}','${id}','abcd',1),
        (gen_random_uuid(),'${po}','${id}','0089',2);
      UPDATE purchase_order_items SET quantity_received=3 WHERE barcode='abcd';
      BEGIN;
      UPDATE purchase_orders SET status='posted';
      UPDATE purchase_order_items SET quantity_received=2 WHERE barcode='abcd';
      INSERT INTO item_activity_logs VALUES
       (gen_random_uuid(),'A','${id}','receive','abcd',2,'PO-TEST'),
       (gen_random_uuid(),'A','${id}','receive','0089',2,'PO-TEST');
      COMMIT; SET ROLE authenticated;`);
    expect((await call(req))[0].sizePeriods[0]).toMatchObject({ review: false });
    await db.exec(`RESET ROLE; BEGIN;
      UPDATE purchase_order_items SET quantity_received=CASE WHEN barcode='abcd' THEN 3 ELSE 1 END;
      SET CONSTRAINTS ALL IMMEDIATE; SET ROLE authenticated;`);
    expect((await call(req))[0].sizePeriods[0]).toMatchObject({ review: true });
    await db.exec(`ROLLBACK; RESET ROLE;
      INSERT INTO item_activity_logs VALUES(gen_random_uuid(),'A','${id}','transfer_out',null,-1);
      SET ROLE authenticated;`);
    expect((await call(req))[0].sizePeriods[0]).toMatchObject({ review: true });
    const stop = {
      ...req,
      operation: crypto.randomUUID(),
      product: id,
      sizeAction: "close",
      run: operation,
    };
    await expect(call({ ...stop, run: crypto.randomUUID() })).rejects.toThrow(/changed/);
    await call(stop);
    await call(stop);
    expect((await call(req))[0].sizePeriods[0].until).toBeTruthy();
    await expect(call({ ...whole, from: "2025-01-01T00:00:00.000Z" })).rejects.toThrow(
      /size tracking dates/,
    );
    expect(await call(whole)).toMatchObject({ count: 1 });
    expect(await call(whole)).toMatchObject({ count: 1 });
    expect(await call({ ...req, purpose: "view", receipts: [sale] })).toHaveLength(1);
  } finally {
    await db.close();
  }
}, 25000);
