// Only for disposable PostgreSQL instances owned by the automated tests.
const { readFileSync } = require("node:fs");
async function prepareFixture(db, { admin, item, shipmentId, second }) {
  const schema = readFileSync("supabase/schema.sql", "utf8");
  const start = schema.indexOf("CREATE OR REPLACE FUNCTION public.stock_apply_delta(");
  const stock = schema.slice(start, schema.indexOf("$$;", start) + 3);
  const migration = readFileSync("supabase/migrations/20261218143000_wholesale_documents.sql", "utf8");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE app_users(id uuid, is_active bool, full_name text, store_id text, role text, role_slug text);
    CREATE TABLE stores(id text,name text,group_id text,address text,phone text,is_active bool,archived_at timestamptz,deleted_at timestamptz);
    CREATE TABLE store_groups(id text,name text,is_active bool,archived_at timestamptz);
    CREATE TABLE products(id uuid PRIMARY KEY,name text,barcode text,sku text,selling_price numeric,stock_by_store jsonb,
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
  await db.exec(
    "create table public.terminal_tokens(id uuid,location_id text,platform text,status text,claimed_by_device text,claimed_at timestamptz,activated_at timestamptz,revoked_at timestamptz,replaced_by uuid)",
  );
  await db.exec(
    "ALTER TABLE terminal_tokens ADD COLUMN app_version text, ADD COLUMN last_seen_at timestamptz",
  );
  await db.exec(readFileSync("supabase/migrations/20261218151500_wholesale_till_reservations.sql", "utf8"));
}
module.exports = { prepareFixture };
