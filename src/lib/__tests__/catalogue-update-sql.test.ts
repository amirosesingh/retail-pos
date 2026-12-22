import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { it, expect } from "vitest";

it("previews and commits authorized catalogue batches without touching stock, costs or other branches", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
      CREATE SCHEMA private; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT md5('admin')::uuid $$;
      CREATE TABLE app_users(auth_user_id uuid, user_id text, role text, role_slug text, is_active boolean, store_id text);
      INSERT INTO app_users VALUES(auth.uid(),'operator','admin',NULL,true,NULL);
      CREATE TABLE stores(id text, is_active boolean, deleted_at timestamptz, group_id text);
      INSERT INTO stores VALUES('A',true,NULL,NULL),('B',true,NULL,NULL);
      CREATE TABLE products(id uuid PRIMARY KEY, name text,sku text,barcode text,category text,product_group text,
        sub_category text,brand text,unit text,reorder_level int,tax_rate numeric,barcode_aliases text[],barcode_variants jsonb,
        is_archived bool,stock_quantity int,cost_price numeric DEFAULT 40,selling_price numeric DEFAULT 100,
        ecom_price numeric,ecom_visible boolean,updated_at timestamptz,deleted_at timestamptz,row_version int DEFAULT 1);
      CREATE FUNCTION bump() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.row_version:=OLD.row_version+1;RETURN NEW;END $$;
      CREATE TRIGGER bump BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION bump();
      CREATE TABLE settings_scoped(scope text,scope_id text,key text,value jsonb,row_version int,updated_by text,updated_at timestamptz,
        is_overridden boolean,PRIMARY KEY(scope,scope_id,key));
      CREATE FUNCTION is_staff_now() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION user_has_store_access(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='A' $$;
      CREATE FUNCTION product_available_in_catalogue(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1<>md5('9')::uuid $$;
      CREATE FUNCTION private.clearance_received_product_ids(text[]) RETURNS SETOF uuid LANGUAGE sql AS $$ SELECT NULL::uuid WHERE false $$;
      CREATE FUNCTION has_perm(text) RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('fixture.denied')<>$1 $$;
      SET fixture.denied='none';
      INSERT INTO products(id,name,barcode,sku,is_archived,stock_quantity,barcode_aliases)
        SELECT md5(i::text)::uuid,'Product '||i,'000'||i,'SKU'||i,i<3,i-2,ARRAY['alias'||i] FROM generate_series(1,9) i;
      GRANT SELECT ON products,settings_scoped TO authenticated;
    `);
    await db.exec(readFileSync("supabase/migrations/20261222061000_catalogue_update_sheet.sql","utf8"));
    const ids=(await db.query<{id:string}>("SELECT id FROM products ORDER BY barcode")).rows;
    const rows=async()=> (await db.query("SELECT name,barcode,selling_price,cost_price,stock_quantity,is_archived,row_version FROM products ORDER BY stock_quantity")).rows;
    const item=(i:number,values:Record<string,unknown>,revision="1")=>({...ids[i-1],line:i+1,revision,values});
    const body=(scope:string,...items:ReturnType<typeof item>[])=>({scope,staff:"operator",items});
    const run=async (request:ReturnType<typeof body>, expected:unknown=null,op:string|null=null,branch="A") =>
      (await db.query<{r:{plan:{id:string;effectivePrice:number}[]}}>("SELECT review_catalogue_sheet($1,$2,$3,$4) AS r",
        [branch,JSON.stringify(request),op,expected && JSON.stringify(expected)])).rows[0]!.r;
    await db.exec("SET ROLE authenticated");
    const original=await rows();
    const shared=body("shared",item(1,{new_name:"Revised",new_barcode:"00001",category:"Shoes",price:111.25,tax_rate_percent:6}),
      item(2,{reorder_level:5,new_sku:"SK2",ecom_visible:false,brand:"Brand"}));
    const {plan}=await run(shared);
    expect(await rows()).toEqual(original);
    await expect(run(shared,plan,crypto.randomUUID(),"B")).rejects.toThrow(/authorized/);
    await expect(run(body("shared",item(9,{price:15})))).rejects.toThrow(/unavailable/);
    for (const invalid of [{cost:2},{stock_quantity:9},{price:1.333},{tax_rate_percent:101},{new_barcode:"alias2"},{new_sku:"0002"}])
      await expect(run(body("shared",item(1,invalid)))).rejects.toThrow();
    await db.exec("SET fixture.denied='can_edit_product_price'");
    await expect(run(shared,plan,crypto.randomUUID())).rejects.toThrow(/denied/);
    await db.exec("SET fixture.denied='none'");
    const op=crypto.randomUUID();
    await expect(run(shared,[],op)).rejects.toThrow(/Review/);
    const ack=await run(shared,plan,op);
    expect(await run(shared,plan,op)).toEqual(ack);
    expect((await rows())[0]).toMatchObject({name:"Revised",barcode:"00001",selling_price:"111.25",stock_quantity:-1,is_archived:true,cost_price:"40",row_version:2});
    await expect(run(shared,plan,crypto.randomUUID())).rejects.toThrow(/changed/);
    const change=body("branch",item(1,{price:77,ecom_price:80},"2"));
    const branchPlan=await run(change);
    await run(change,branchPlan.plan,crypto.randomUUID());
    expect((await rows())[0]).toMatchObject({selling_price:"111.25",row_version:2});
    const other=body("branch",item(1,{price:73},"2"));
    const next=body("shared",item(1,{price:120},"2"));
    const before=await run(next);
    expect(before.plan[0]?.effectivePrice).toBe(77);
    await run(other,(await run(other)).plan,crypto.randomUUID());
    await expect(run(next,before.plan,crypto.randomUUID())).rejects.toThrow(/changed/);
    await run(next,(await run(next)).plan,crypto.randomUUID());
    expect((await db.query("SELECT scope_id,value FROM settings_scoped")).rows).toEqual([{scope_id:"A",value:{selling_price:73,ecom_price:80}}]);
    expect((await rows())[0]).toMatchObject({selling_price:"120",cost_price:"40",stock_quantity:-1});
    await db.exec("RESET ROLE");
    expect((await db.query("SELECT count(*)::int n FROM private.catalogue_sheet_receipts")).rows).toEqual([{n:4}]);
  } finally { await db.close(); }
},45000);
