// Isolated PostgreSQL execution only. Never opens a live database connection.
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const schema = await readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8");
const migration = await readFile(new URL("../supabase/migrations/20261029073121_add_missed_bill_historical_entry.sql", import.meta.url), "utf8");
const table = name => {
  const start = schema.indexOf(`CREATE TABLE IF NOT EXISTS public.${name} (`);
  assert(start >= 0, name);
  return schema.slice(start, schema.indexOf("\n);", start) + 3);
};
const productId = "11111111-1111-4111-8111-111111111111";
const shiftId = "22222222-2222-4222-8222-222222222222";
async function fixture() {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TYPE public.app_role AS ENUM('admin','staff','manager');
    ${table("app_users")}${table("stores")}${table("shifts")}${table("sales")}${table("sale_items")}${table("payment_transactions")}
    ALTER TABLE sales ADD PRIMARY KEY(id); ALTER TABLE stores ADD PRIMARY KEY(id); ALTER TABLE shifts ADD PRIMARY KEY(id);
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS deleted_at timestamptz; ALTER TABLE stores ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true;
    ALTER TABLE sale_items ADD COLUMN branch_id text;
    CREATE TABLE products(id uuid PRIMARY KEY,name text,owner_store_id text,deleted_at timestamptz,stock_by_store jsonb,stock_quantity numeric);
    CREATE TABLE terminal_tokens(id uuid,location_id text,status text,revoked_at timestamptz);
    CREATE TABLE pos_store_settings(store_id text PRIMARY KEY,prevent_negative_stock_sale boolean);
    CREATE TABLE stock_delta_applied(movement_id uuid PRIMARY KEY,product_id uuid,store_id text,delta int);
    CREATE TABLE item_activity_logs(id uuid PRIMARY KEY,product_id uuid,store_id text,activity_type text,reference text,quantity_delta int,staff_name text,note text);
    ${table("record_edits")}
    CREATE FUNCTION product_available_in_catalogue(pid uuid,branch text) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT EXISTS(SELECT 1 FROM products WHERE id=pid AND owner_store_id=branch AND deleted_at IS NULL) $$;
    CREATE FUNCTION stock_apply_delta(mid uuid,pid uuid,branch text,change int) RETURNS integer LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO stock_delta_applied VALUES(mid,pid,branch,change) ON CONFLICT DO NOTHING;
      IF FOUND THEN UPDATE products SET stock_by_store=jsonb_set(stock_by_store,ARRAY[branch],to_jsonb((stock_by_store->>branch)::int+change)),stock_quantity=stock_quantity+change WHERE id=pid; END IF;
      RETURN (SELECT (stock_by_store->>branch)::int FROM products WHERE id=pid); END $$;
    CREATE FUNCTION guard_fixture_shift() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.shift_id IS NOT NULL THEN RAISE EXCEPTION 'Historical entry must not post to any drawer'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER guard_fixture_shift BEFORE INSERT ON sales FOR EACH ROW EXECUTE FUNCTION guard_fixture_shift();
    INSERT INTO app_users(user_id,full_name,email,role,role_slug,store_id) VALUES
      ('admin','Admin','admin@example.test','admin','admin',NULL),('cashier','Cashier','cashier@example.test','staff','cashier','a'),('staff','Staff','staff@example.test','staff','cashier','a');
    INSERT INTO stores(id,code,name) VALUES('a','A','Branch A'),('b','B','Branch B');
    INSERT INTO shifts(id,store_id,opened_at,closed_at,status) VALUES('${shiftId}','a','2000-01-01Z',now(),'CLOSED');
    INSERT INTO products VALUES('${productId}','Product','a',NULL,'{"a":5,"b":9}',14);
    INSERT INTO pos_store_settings VALUES('',false),('a',true);`);
  await db.exec(migration);
  return db;
}
const checkoutUpgrade = await readFile(new URL("../supabase/migrations/20261215075959_missed_bill_checkout.sql",import.meta.url),"utf8");
const machine = {id:"counter-a",type:"card_machine",name:"Counter",bankName:"Sample",active:true,acceptedCards:["Configured A","Configured B"],storeIds:["a"]};
async function upgrade(db) {
  await db.exec(`
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS group_id text;
    CREATE TABLE pos_settings(id integer, integration_settings jsonb, time_zone text);
    CREATE TABLE settings_scoped(scope text,scope_id text,key text,value jsonb);
    CREATE TABLE settings_overrides(scope text,scope_id text,section text,patch jsonb);
    CREATE TABLE settings_locks(section text,locked boolean);
    CREATE TABLE payment_types(type_code text,name text,requires_reference boolean,is_active boolean,sort_order integer);
    INSERT INTO pos_settings VALUES(1,'{}','');
    UPDATE stores SET group_id='group-a' WHERE id='a';
  `);
  await db.query("insert into settings_scoped values ('GLOBAL','','pos_field:integration_settings',$1::jsonb)",[JSON.stringify({paymentAccounts:[machine,{...machine,id:'foreign',storeIds:['b']},{...machine,id:'disabled',active:false}]})]);
  await db.exec(checkoutUpgrade);
  await db.exec(await readFile(new URL("../supabase/migrations/20261215085515_missed_bill_daily_receipts.sql",import.meta.url),"utf8"));
}
const clearance = await readFile(new URL("../supabase/migrations/20261212093400_clearance_verified_receiving.sql",import.meta.url),"utf8");
const itemReview = await readFile(new URL("../supabase/migrations/20261217041826_missed_bill_item_review.sql",import.meta.url),"utf8");
async function reviewUpgrade(db) {
  await upgrade(db);
  await db.exec(`CREATE SCHEMA private;
    ALTER TABLE products ADD COLUMN is_archived boolean DEFAULT false;
    CREATE TABLE verified_purchase_catalogue_receipts(product_id uuid,store_id text);
    ${clearance.slice(0,clearance.indexOf("-- Match the importer's"))}
  `);
  await db.exec(itemReview);
}
export {fixture, upgrade, reviewUpgrade, itemReview, productId, shiftId, machine};
