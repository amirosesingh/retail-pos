// Disposable fixtures only. Both suites install the real report writers.
export const visibilityDatabase = (id: string) => `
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

 ALTER TABLE app_users ADD COLUMN permissions jsonb DEFAULT '{}';
 UPDATE products SET stock_by_store='{"A":5,"B":11}',stock_quantity=16;
 CREATE TABLE sales(id uuid primary key,store_id text,created_at timestamptz default clock_timestamp(),is_refunded boolean default false,bill_number text,original_bill_number text,exchanged_to_bill_number text);
 CREATE TABLE sale_items(id uuid primary key,sale_id uuid references sales,product_id uuid,variant_code text,quantity int,refunded_qty int default 0);
 CREATE TABLE item_activity_logs(id uuid primary key,store_id text,product_id uuid,activity_type text,barcode text,quantity_delta int,reference text);
 CREATE TABLE purchase_orders(id uuid PRIMARY KEY,store_id text,status text,reference text,po_number text);
 CREATE TABLE purchase_order_items(id uuid PRIMARY KEY,po_id uuid REFERENCES purchase_orders,product_id uuid,barcode text,quantity_received int);
 `;

export const intakeDatabase = `
ALTER TABLE app_users ADD COLUMN full_name text DEFAULT 'Test operator';
ALTER TABLE products ADD COLUMN cost_price numeric NOT NULL DEFAULT 3, ADD COLUMN is_archived boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS row_version bigint NOT NULL DEFAULT 1;
CREATE FUNCTION public.store_visible(text) RETURNS boolean LANGUAGE sql AS $$ SELECT public.user_has_store_access($1) $$;
CREATE TABLE public.stock_delta_applied(movement_id uuid PRIMARY KEY,product_id uuid,store_id text,delta integer);
CREATE TABLE public.stock_adjustments(id uuid PRIMARY KEY,product_id uuid,product_name text,sku text,barcode text,
 store_id text,reason text,note text,previous_stock int,updated_stock int,delta int,cost_impact numeric,
 staff_id text,staff_name text,role text,created_at timestamptz);
`;
