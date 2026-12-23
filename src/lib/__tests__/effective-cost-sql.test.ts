import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { it, expect } from "vitest";
import { firstCosts, profitReport } from "../profit-report";
import type { Product, Sale } from "@/core/types/pos-types";

it("reviews, commits and replays dated cost corrections in disposable PostgreSQL", async () => {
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
      CREATE TABLE products(id uuid PRIMARY KEY,created_at timestamptz DEFAULT '2026-01-01',cost_price numeric,
        selling_price numeric DEFAULT 100,updated_at timestamptz,deleted_at timestamptz,row_version int DEFAULT 1);
      CREATE TABLE sale_items(id uuid DEFAULT gen_random_uuid(),sale_id uuid,product_id uuid,unit_cost numeric,quantity int,variant_code text);
      CREATE TABLE sales(id uuid,store_id text,created_at timestamptz,is_refunded boolean DEFAULT false,total_amount numeric DEFAULT 100,tax_amount numeric DEFAULT 0);
      CREATE TABLE settings_scoped(key text,scope text,scope_id text,value jsonb);
      CREATE TABLE stock_transfers(id uuid,to_store_id text,status text,posted_at timestamptz);
      CREATE TABLE stock_transfer_items(transfer_id uuid,product_id uuid,quantity_received int,quantity_verified int);
      CREATE TABLE item_activity_logs(id uuid,product_id uuid,store_id text,activity_type text,quantity_delta int,created_at timestamptz);
      CREATE TABLE stock_delta_applied(movement_id uuid,product_id uuid,store_id text,delta int);
      CREATE TABLE change_history(entity_type text,entity_id text,action text,old_value jsonb,new_value jsonb,server_timestamp timestamptz);
      CREATE FUNCTION capture() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO public.change_history VALUES('products',NEW.id::text,'update',to_jsonb(OLD),to_jsonb(NEW),now()); RETURN NEW; END $$;
      CREATE TRIGGER capture AFTER UPDATE ON products FOR EACH ROW EXECUTE FUNCTION capture();
      CREATE FUNCTION is_staff_now() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION user_has_store_access(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='A' $$;
      CREATE FUNCTION product_available_in_catalogue(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1<>md5('9')::uuid $$;
      CREATE FUNCTION verified_receiving_catalogue_store_ids(products) RETURNS text[] LANGUAGE sql AS $$ SELECT ARRAY[]::text[] $$;
      CREATE FUNCTION private.clearance_received_product_ids(text[]) RETURNS SETOF uuid LANGUAGE sql AS $$ SELECT NULL::uuid WHERE false $$;
      CREATE FUNCTION has_perm(text) RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('fixture.allowed')='yes' $$;
      SET fixture.allowed='yes';
      GRANT SELECT ON products TO authenticated;
      INSERT INTO products(id,cost_price) SELECT md5(i::text)::uuid,CASE WHEN i IN (2,3,7) THEN 0 ELSE 60 END FROM generate_series(1,11) i;
      INSERT INTO sales(id,store_id,created_at) VALUES(md5('bill1')::uuid,'A','2026-01-02'),(md5('bill2')::uuid,'A','2026-01-06'),
        (md5('bill3')::uuid,'B','2026-01-06'),(md5('bill4')::uuid,'A','2026-01-10');
      INSERT INTO sale_items(sale_id,product_id,unit_cost,quantity,variant_code) SELECT s.id,p.id,p.cost_price,1,NULL FROM sales s CROSS JOIN products p;
      UPDATE sale_items SET unit_cost=0 WHERE product_id IN (md5('10')::uuid,md5('11')::uuid)
        AND sale_id IN (md5('bill1')::uuid,md5('bill2')::uuid);
      INSERT INTO change_history VALUES('products',md5('11')::uuid::text,'update','{"cost_price":0}','{"cost_price":60}','2026-01-08');
      INSERT INTO item_activity_logs VALUES(md5('c')::uuid,md5('10')::uuid,'A','receive',4,'2026-01-03');
      INSERT INTO stock_delta_applied VALUES(md5('c')::uuid,md5('10')::uuid,'A',4);
      UPDATE sale_items SET unit_cost=75 WHERE product_id=md5('6')::uuid AND sale_id=md5('bill4')::uuid;
      INSERT INTO change_history VALUES('products',md5('4')::uuid::text,'update','{"cost_price":10}','{"cost_price":60}','2026-01-08');
      INSERT INTO item_activity_logs VALUES(md5('a')::uuid,md5('1')::uuid,'A','receive',4,'2026-01-03'),
        (md5('b')::uuid,md5('1')::uuid,'A','receive',1,'2026-01-01');
      INSERT INTO stock_delta_applied VALUES(md5('a')::uuid,md5('1')::uuid,'A',4);
    `);
    const receipts = () => db.query("SELECT * FROM sales s JOIN sale_items i ON i.sale_id=s.id ORDER BY i.id");
    const original = (await receipts()).rows;
    const cutoff = (await db.query<{t:Date}>("SELECT created_at t FROM sales WHERE id=md5('bill4')::uuid")).rows[0]!.t;
    for (const file of ["20261222033131_first_purchase_cost_evidence","20261222052609_scoped_cost_access","20261222053437_dated_purchase_costs","20261222053534_cost_feature_read_gate"])
      await db.exec(readFileSync("supabase/migrations/" + file + ".sql","utf8"));
    const ids = (await db.query<{id:string}>("SELECT md5(i::text)::uuid id FROM generate_series(1,11) i")).rows;
    const change = (i:number, next=30, cost=60) => ({...ids[i-1], next, cost, price:100});
    const request = (mode:string, ...items:ReturnType<typeof change>[]) => ({ staff:"operator",items,mode,at:"2026-01-05T00:00:00.000Z" });
    const run = async (body:ReturnType<typeof request>, expected:unknown=null, op:string|null=null, branch="A") =>
      (await db.query<{data:{plan:{id:string;source:string;from:string;until:string|null;bills:number;keepCurrent:boolean}[]}}>(
        "SELECT review_purchase_costs($1,$2,$3,$4) AS data",[branch,JSON.stringify(body),op,expected && JSON.stringify(expected)])).rows[0]!.data;
    const read = async (i:number) => (await db.query<Product>("SELECT id,cost_price cost,initial_purchase_cost(p) AS \"initialPurchaseCost\" FROM products p WHERE id=$1",[ids[i-1]!.id])).rows[0]!;
    await db.exec("SET ROLE authenticated");
    const historical = request("first", change(10), change(11));
    const oldPlan = (await run(historical)).plan;
    expect(oldPlan.find(w => w.id === ids[9]!.id)).toMatchObject({bills:2,keepCurrent:false});
    await db.exec("RESET ROLE");
    await db.exec(readFileSync("supabase/migrations/20261223033800_protect_known_purchase_costs.sql","utf8"));
    expect((await receipts()).rows).toEqual(original);
    await db.exec("SET ROLE authenticated");
    const safe = (await run(historical)).plan;
    const protectedWindow = safe.find(w => w.id === ids[9]!.id)!;
    expect(protectedWindow).toMatchObject({bills:1,keepCurrent:true,source:"first"});
    expect(safe.find(w => w.id === ids[10]!.id)?.bills).toBe(2);
    expect(Date.parse(protectedWindow.until!)).toBe(cutoff.getTime());
    const chosen = (await run(request("custom",change(10)))).plan[0]!;
    expect(chosen).toMatchObject({bills:1,keepCurrent:true,until:protectedWindow.until});
    const decision = crypto.randomUUID();
    await expect(run(historical,oldPlan,decision)).rejects.toThrow(/data changed/);
    const accepted = await run(historical,safe,decision);
    expect(await run(historical,safe,decision)).toEqual(accepted);
    expect(Number((await read(10)).cost)).toBe(60);
    expect(Number((await read(11)).cost)).toBe(60);
    const batch = request("first", change(1),change(4),change(6));
    const {plan} = await run(batch);
    expect(plan.find(r=>r.id===ids[0]!.id)).toMatchObject({source:"first",bills:2,keepCurrent:false});
    expect(plan.find(r=>r.id===ids[3]!.id)).toMatchObject({source:"created",bills:2,keepCurrent:true});
    expect(plan.find(r=>r.id===ids[5]!.id)).toMatchObject({bills:2,keepCurrent:true});
    expect(Number((await read(1)).cost)).toBe(60);
    const op = crypto.randomUUID();
    await expect(run(batch,plan,op,"B")).rejects.toThrow(/administrator/);
    await expect(run(request("first",change(9)))).rejects.toThrow(/unavailable/);
    await expect(run(request("now",change(1),change(1)))).rejects.toThrow(/distinct/);
    await expect(run({...batch,staff:"wrong"})).rejects.toThrow(/administrator/);
    await expect(run({...batch,mode:"custom",at:"2099-01-01T00:00:00.000Z"})).rejects.toThrow(/Future/);
    await expect(run(batch,[],op)).rejects.toThrow(/data changed/);
    await db.exec("SET fixture.allowed='no'");
    await expect(run(batch,plan,op)).rejects.toThrow(/administrator/);
    await db.exec("SET fixture.allowed='yes'");
    const result = await run(batch,plan,op);
    expect(await run(batch,plan,op)).toEqual(result);
    await expect(run({...batch,mode:"custom"},plan,op)).rejects.toThrow(/different/);
    expect(Number((await read(4)).cost)).toBe(60);
    expect(Number((await read(1)).cost)).toBe(30);
    const record = await read(1);
    const bill = (day:string,storeId="A") => ({ id:day,createdAt:"2026-01-"+day+"T00:00:00Z",storeId,
      lines:[{ productId:record.id,cost:60,qty:1 }],total:102,tax:2 } as Sale);
    const profit = (p:Product) => profitReport([bill("02"),bill("03"),bill("06"),bill("06","B")],"purchase",undefined,firstCosts([p]));
    expect(profit(record).totals).toEqual({revenue:400,cogs:180,profit:220,marginPct:expect.closeTo(55,10)});
    const custom = request("custom",change(1,40,30));
    await run(custom,(await run(custom)).plan,crypto.randomUUID());
    expect(profit(await read(1)).totals.profit).toBe(210);
    const back = request("first",change(1,20,30));
    const backPlan = (await run(back)).plan;
    expect(backPlan[0]?.until).toContain("2026-01-05");
    await run(back,backPlan,crypto.randomUUID());
    expect(profit(await read(1)).totals.profit).toBe(220);
    for (const [mode,i] of [["now",2],["default",3],["custom",7]] as const) {
      const req=request(mode,change(i,25,0));
      await run(req,(await run(req)).plan,crypto.randomUUID());
    }
    expect((await read(2)).initialPurchaseCost).toBeNull();
    expect((await read(3)).initialPurchaseCost?.cost).toBe(25);
    expect((await read(7)).initialPurchaseCost?.periods?.[0]?.from).toContain("2026-01-05");
    const stale = request("now",change(5),change(8));
    const old = await run(stale);
    await db.exec("RESET ROLE; UPDATE products SET cost_price=50 WHERE id=md5('8')::uuid; SET ROLE authenticated");
    await expect(run(stale,old.plan,crypto.randomUUID())).rejects.toThrow(/price/);
    expect(Number((await read(5)).cost)).toBe(60);
    await db.exec("SET fixture.allowed='no'");
    expect((await read(1)).initialPurchaseCost).toBeNull();
    await db.exec("RESET ROLE");
    expect((await receipts()).rows).toEqual(original);
    expect((await db.query("SELECT count(*)::int n FROM private.purchase_cost_decisions")).rows).toEqual([{n:7}]);
  } finally { await db.close(); }
}, 45000);
