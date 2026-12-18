import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { wholesaleCommand } from "../wholesale-input";
import type { WholesaleDocument } from "../wholesale-documents";

it("issues, settles and replays wholesale invoices independently of retail in a disposable database", async () => {
  const db = new PGlite();
  const admin = randomUUID(), item = randomUUID(), shipmentId = randomUUID(), second = randomUUID();
  const schema = readFileSync("supabase/schema.sql", "utf8");
  const start = schema.indexOf("CREATE OR REPLACE FUNCTION public.stock_apply_delta(");
  const stock = schema.slice(start, schema.indexOf("$$;", start) + 3);
  const migration = readFileSync("supabase/migrations/20261218143000_wholesale_documents.sql", "utf8");
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE app_users(id uuid, is_active bool, full_name text, store_id text, role text, role_slug text);
      CREATE TABLE stores(id text,name text,group_id text,address text,phone text,is_active bool,archived_at timestamptz,deleted_at timestamptz);
      CREATE TABLE store_groups(id text,name text,is_active bool,archived_at timestamptz);
      CREATE TABLE products(id uuid,name text,barcode text,sku text,selling_price numeric,stock_by_store jsonb,
        stock_quantity int, is_archived bool,deleted_at timestamptz,updated_at timestamptz);
      CREATE TABLE bookings(store_id text,status text,lines jsonb);
      CREATE TABLE stock_transfers(id uuid,ref text,from_store_id text,to_store_id text,kind text,status text,
        from_group_id text,to_group_id text,dispatched_at text);
      CREATE TABLE stock_transfer_items(id uuid,transfer_id uuid,product_id uuid,quantity_dispatched int);
      CREATE TABLE item_activity_logs(id uuid PRIMARY KEY,product_id uuid,store_id text,activity_type text,
        reference text,quantity_delta integer,staff_name text,note text,product_name text,sku text,barcode text,stock_before int,stock_after int);
      CREATE TABLE stock_delta_applied(movement_id uuid PRIMARY KEY,product_id uuid,store_id text,delta int);
      CREATE TABLE settings_scoped(scope text,scope_id text,key text,value jsonb);
      CREATE TABLE settings_locks(section text,locked bool);
      CREATE TABLE settings_overrides(section text,scope text,scope_id text,patch jsonb);
      CREATE TABLE pos_settings(id int,integration_settings jsonb);
      CREATE FUNCTION store_visible(text) RETURNS bool LANGUAGE sql AS 'SELECT true';
      CREATE FUNCTION product_available_in_catalogue(uuid,text) RETURNS bool LANGUAGE sql AS 'SELECT true';
      ${stock}
      INSERT INTO app_users VALUES ('${admin}',true,'Operator',null,'admin',null);
      INSERT INTO stores VALUES ('A','Warehouse','east','','',true,null,null),('B','Shop','west','','',true,null,null);
      INSERT INTO store_groups VALUES ('east','East',true,null),('west','West',true,null);
      INSERT INTO products VALUES ('${item}','Racket','001','r',10.99,'{"A":5,"B":7}',12,false,null,now());
      INSERT INTO bookings VALUES ('A','active','[{"productId":"${item}","qty":2}]');
      INSERT INTO stock_transfers VALUES ('${shipmentId}','TR-1','A','B','transfer','dispatched','east','west','2026-12-18'),
        ('${second}','TR-2','A','B','transfer','dispatched','east','west','2026-12-18');
      INSERT INTO stock_transfer_items VALUES(gen_random_uuid(),'${shipmentId}','${item}',6),(gen_random_uuid(),'${second}','${item}',6);
      INSERT INTO pos_settings VALUES (1,'{"paymentAccounts":[{"id":"01","type":"card_machine","active":true,"name":"Till 1","storeIds":["A"],"acceptedCards":["Visa"]}]}');
    `);
    await db.exec(migration);
    const call = async <T = WholesaleDocument>(cmd: object, scope: string | null = null) => {
      const input = wholesaleCommand.parse({ source: "A", ...cmd });
      return (await db.query<{ result: T }>("select public.pos_wholesale_v1($1,$2,$3)->'result' as result",
        [admin, scope, JSON.stringify(input)])).rows[0].result;
    };
    const read = (source = "A") => call<{ report: Record<string, number>; shipments: unknown[]; machines: unknown[] }>(
      { action: "load", offset: 0, query: "", source });
    const state = () => db.query("select stock_by_store, (select count(*)::int from item_activity_logs) as logs from products");
    await db.exec("set role authenticated");
    await expect(read()).rejects.toThrow(/permission denied/);
    await db.exec("reset role");
    await expect(call({ action: "load", offset: 0, query: "" }, "B")).rejects.toThrow(/Forbidden/);
    expect((await read()).machines).toHaveLength(1);
    expect((await read("B")).machines).toHaveLength(0);
    expect((await read()).shipments).toHaveLength(2);
    expect(await call({ action: "products", query: "001" })).toMatchObject([{ available: 3, retail: 1099 }]);
    const line = { productId: item, quantity: 2, method: "discount", value: "50", retail: 1099 };
    const bill = { action: "issue", operationId: randomUUID(), mode: "wholesale", customer: "Club",
      address: "", description: "Route 9", entries: [line], payment: { method: "cash", amount: 100, reference: "" } };
    await expect(call({ ...bill, entries: [{ ...line, quantity: 4 }] })).rejects.toThrow(/Insufficient/);
    await expect(call({ ...bill, entries: [{ ...line, retail: 1050 }] })).rejects.toThrow(/price changed/);
    await expect(call({ ...bill, payment: { ...bill.payment, amount: 1101 } })).rejects.toThrow(/balance/);
    expect((await state()).rows[0]).toEqual({ stock_by_store: { A: 5, B: 7 }, logs: 0 });
    const posted = await call(bill);
    expect(posted).toMatchObject({ total: 1100, collections: [{ amount: 100 }], lines: [{ unit: 550 }] });
    expect(await call(bill)).toEqual(posted);
    await expect(call({ ...bill, customer: "Other" })).rejects.toThrow(/different operation/);
    const collect = { action: "collect", invoiceId: posted.id, operationId: randomUUID(),
      payment: { method: "bank", amount: 500, reference: "TRX1" } };
    const payment = await call(collect);
    expect(await call(collect)).toEqual(payment);
    await expect(call({ ...collect, operationId: randomUUID() })).rejects.toThrow(/duplicate/);
    const card = { ...collect, operationId: randomUUID(), payment: { method: "card", reference: "SLIP",
      amount: 500, accountId: "01", cardType: "Visa" } };
    await expect(call({ ...card, payment: { ...card.payment, accountId: "x" } })).rejects.toThrow(/machine/);
    await call(card);
    expect((await read()).report).toEqual({ sales: 1100, outstanding: 0, collected: 1100, payable: 0 });
    await call({ action: "rule", from: "east", to: "west", mode: "internal", previous: null, operationId: randomUUID() });
    const link = { ...bill, payment: undefined, customer: "Shop", mode: "internal", defaultMode: "internal",
      shipmentId, operationId: randomUUID(), entries: [{ ...line, quantity: 6, method: "price", value: "5.25" }] };
    await expect(call({ ...link, entries: [line] })).rejects.toThrow(/match/);
    await expect(call({ ...link, defaultMode: "wholesale" })).rejects.toThrow(/rule changed/);
    const internal = await call(link);
    expect(internal.total).toBe(3150);
    await expect(call({ ...link, operationId: randomUUID() })).rejects.toThrow(/invoiced/);
    expect((await read()).report.sales).toBe(1100);
    expect((await read("B")).report.payable).toBe(0);
    const linked = await call({ ...link, shipmentId: second, mode: "wholesale", operationId: randomUUID() });
    expect((await read("B")).report.payable).toBe(3150);
    await call({ ...collect, invoiceId: linked.id, operationId: randomUUID(), payment: bill.payment });
    expect((await read("B")).report.payable).toBe(3050);
    expect((await read()).report.outstanding).toBe(3050);
    expect((await state()).rows[0]).toEqual({ stock_by_store: { A: 3, B: 7 }, logs: 1 });
    await db.exec("update app_users set is_active=false");
    await expect(call(bill)).rejects.toThrow(/Forbidden/);
  } finally { await db.close(); }
}, 60000);
