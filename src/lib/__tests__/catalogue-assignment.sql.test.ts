import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const db = new PGlite();
const admin = randomUUID(), staff = randomUUID(), globalAdmin = randomUUID();
const ids = Array.from({ length: 8 }, (_, index) => "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"));
type Review = { branchId: string; next: string | null; candidates: { product_id: string; evidence: string }[] };

async function query<T>(sql: string, params: unknown[] = []) {
  return (await db.query<{ payload: T }>(sql, params)).rows[0]!.payload;
}

const review = (branch: string, actor = admin) => query<Review>(
  "SELECT public.pos_legacy_catalogue_assignment($1,$2) AS payload", [actor, branch]);
const assign = (branch: string, operation: string, plan: Review["candidates"], actor = admin) => query(
  "SELECT public.pos_legacy_catalogue_assignment($1,$2,$3,$4::jsonb) AS payload",
  [actor, branch, operation, JSON.stringify(plan.map(({ product_id, evidence }) => ({ product_id, evidence })))]);
const rows = () => query<Record<string, unknown>[]>(
  "SELECT jsonb_agg(to_jsonb(p) ORDER BY id) AS payload FROM public.products p");

beforeAll(async () => {
  await db.exec("CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE SCHEMA private;");
  await db.exec([
    "CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('test.role', true) $$;",
    "SET test.role='service_role';",
    "CREATE TABLE public.stores(id text PRIMARY KEY,group_id text,is_active boolean,archived_at timestamptz,deleted_at timestamptz);",
    "CREATE TABLE public.app_users(id uuid PRIMARY KEY,store_id text,role text,role_slug text,is_active boolean,full_name text,user_id text);",
    "CREATE TABLE public.products(id uuid PRIMARY KEY,name text,sku text,owner_store_id text,is_archived boolean,deleted_at timestamptz,stock_quantity numeric,stock_by_store jsonb,selling_price numeric,cost_price numeric,row_version bigint DEFAULT 1,updated_at timestamptz);",
    "CREATE TABLE public.verified_purchase_catalogue_receipts(product_id uuid,store_id text);",
    "CREATE TABLE public.purchase_orders(id uuid PRIMARY KEY,store_id text,status text);",
    "CREATE TABLE public.purchase_order_items(po_id uuid,product_id uuid,quantity_received numeric);",
    "CREATE TABLE public.sales(id uuid PRIMARY KEY,store_id text);",
    "CREATE TABLE public.sale_items(sale_id uuid,product_id uuid,quantity numeric,is_return boolean);",
    "CREATE TABLE public.stock_delta_applied(product_id uuid,store_id text);",
    "CREATE TABLE public.stock_transfers(id uuid PRIMARY KEY,status text,from_store_id text,to_store_id text);",
    "CREATE TABLE public.stock_transfer_items(product_id uuid,transfer_id uuid);",
    "CREATE TABLE public.audit_logs(id uuid PRIMARY KEY,user_name text,user_id text,action_category text,action_name text,target_module text,details jsonb,store_id text,action text,entity text,before_state jsonb,after_state jsonb);",
    "INSERT INTO public.stores VALUES('A','one',true,NULL,NULL),('B','two',true,NULL,NULL);",
  ].join("\n"));
  await db.query("INSERT INTO public.app_users VALUES($1,'A','admin',NULL,true,'Fixture','fixture'),($2,NULL,'staff',NULL,true,'Staff','staff'),($3,NULL,'admin',NULL,true,'Global','global')",
    [admin, staff, globalAdmin]);
  for (const [index, id] of ids.entries()) {
    const receipt = randomUUID(), sale = randomUUID(), branch = index === 1 ? "B" : "A";
    await db.query("INSERT INTO public.products VALUES($1,'Fixture',NULL,NULL,true,NULL,$2,$3,123.125,4.0625,1,NULL)",
      [id, index === 4 ? 1 : 0, index === 4 ? '{"A":1}' : '{"A":0}']);
    await db.query("INSERT INTO public.purchase_orders VALUES($1,$2,$3)", [receipt, branch, index === 3 ? "draft" : "posted"]);
    await db.query("INSERT INTO public.purchase_order_items VALUES($1,$2,1)", [receipt, id]);
    await db.query("INSERT INTO public.sales VALUES($1,$2)", [sale, index === 2 ? "B" : branch]);
    await db.query("INSERT INTO public.sale_items VALUES($1,$2,1,false)", [sale, id]);
  }
  await db.query("INSERT INTO public.verified_purchase_catalogue_receipts VALUES($1,'A')", [ids[5]]);
  await db.query("INSERT INTO public.stock_delta_applied VALUES($1,'B')", [ids[6]]);
  const transfer = randomUUID();
  await db.query("INSERT INTO public.stock_transfers VALUES($1,'completed','B','A')", [transfer]);
  await db.query("INSERT INTO public.stock_transfer_items VALUES($1,$2)", [ids[7], transfer]);
  const sql = readFileSync("scripts/preparation/legacy-catalogue-assignment.sql", "utf8");
  await db.exec(sql);
  await db.exec(sql);
}, 30_000);
afterAll(() => db.close());

it("reviews and assigns only same-location records, preserving every other product field", async () => {
  expect(await query("SELECT has_function_privilege('authenticated','public.pos_legacy_catalogue_assignment(uuid,text,uuid,jsonb,uuid)','EXECUTE') AS payload")).toBe(false);
  await expect(review("A", staff)).rejects.toThrow("CATALOGUE_ASSIGNMENT_FORBIDDEN");
  await expect(review("B")).rejects.toThrow("CATALOGUE_ASSIGNMENT_FORBIDDEN");
  const b = await review("B", globalAdmin);
  expect(b.candidates.map(row => row.product_id)).toEqual([ids[1]]);
  const a = await review("A");
  expect(a.candidates.map(row => row.product_id)).toEqual([ids[0]]);
  const original = await rows();

  const operation = randomUUID();
  const forged = a.candidates.map(row => ({ ...row, evidence: "a".repeat(64) }));
  await expect(assign("A", operation, forged)).rejects.toThrow("CATALOGUE_ASSIGNMENT_REVIEW_CHANGED");
  expect(await rows()).toEqual(original);

  await db.query("UPDATE public.products SET selling_price=123.126 WHERE id=$1", [ids[0]]);
  await expect(assign("A", operation, a.candidates)).rejects.toThrow("CATALOGUE_ASSIGNMENT_REVIEW_CHANGED");
  const updated = await rows(), plan = (await review("A")).candidates;
  expect(await assign("A", operation, plan)).toMatchObject({ operationId: operation, branchId: "A", assigned: 1 });
  expect(await assign("A", operation, plan)).toMatchObject({ operationId: operation, branchId: "A", assigned: 1 });
  await expect(assign("A", operation, forged)).rejects.toThrow("CATALOGUE_ASSIGNMENT_REPLAY_MISMATCH");
  expect(await rows()).toEqual(updated.map(row => row.id === ids[0] ? { ...row, owner_store_id: "A", row_version: 2 } : row));
  expect((await review("A")).candidates).toEqual([]);
  expect(await query("SELECT count(*)::int AS payload FROM public.audit_logs")).toBe(1);
  expect(await assign("B", randomUUID(), b.candidates, globalAdmin)).toMatchObject({ branchId: "B", assigned: 1 });
});

it("rolls back an assignment when a trigger changes a price", async () => {
  const id = randomUUID(), receipt = randomUUID(), sale = randomUUID();
  await db.query("INSERT INTO public.products VALUES($1,'Fixture',NULL,NULL,true,NULL,0,'{}',20,5,1,NULL)", [id]);
  await db.query("INSERT INTO public.purchase_orders VALUES($1,'A','posted')", [receipt]);
  await db.query("INSERT INTO public.purchase_order_items VALUES($1,$2,1)", [receipt, id]);
  await db.query("INSERT INTO public.sales VALUES($1,'A')", [sale]);
  await db.query("INSERT INTO public.sale_items VALUES($1,$2,1,false)", [sale, id]);
  await db.exec("CREATE FUNCTION public.fixture_change_price() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.selling_price:=0; RETURN NEW; END $$; CREATE TRIGGER fixture_change_price BEFORE UPDATE OF owner_store_id ON public.products FOR EACH ROW EXECUTE FUNCTION public.fixture_change_price();");
  const operation = randomUUID(), plan = (await review("A")).candidates, before = await rows();
  await expect(assign("A", operation, plan)).rejects.toThrow("CATALOGUE_ASSIGNMENT_UNEXPECTED_CHANGE");
  expect(await rows()).toEqual(before);
  expect(await query("SELECT count(*)::int AS payload FROM public.audit_logs WHERE id=$1", [operation])).toBe(0);
  await db.exec("DROP TRIGGER fixture_change_price ON public.products");
});


it("uses a bounded review for a new location and preserves exact stock and prices in a batch", async () => {
  await db.exec("INSERT INTO public.stores VALUES('NEW','three',true,NULL,NULL)");
  const receipt = randomUUID(), sale = randomUUID();
  const batch = Array.from({ length: 41 }, () => randomUUID());
  await db.query("INSERT INTO public.purchase_orders VALUES($1,'NEW','posted')", [receipt]);
  await db.query("INSERT INTO public.sales VALUES($1,'NEW')", [sale]);
  await db.query("INSERT INTO public.products SELECT value,'Fixture',NULL,NULL,true,NULL,0,'{}',987.654321,12.125,1,NULL FROM unnest($1::uuid[]) value", [batch]);
  await db.query("INSERT INTO public.purchase_order_items SELECT $1,value,1 FROM unnest($2::uuid[]) value", [receipt, batch]);
  await db.query("INSERT INTO public.sale_items SELECT $1,value,1,false FROM unnest($2::uuid[]) value", [sale, batch]);

  const first = await review("NEW", globalAdmin);
  expect(first.candidates).toHaveLength(40);
  expect(first.next).toBe(first.candidates.at(-1)?.product_id);
  const second = await query<Review>(
    "SELECT public.pos_legacy_catalogue_assignment($1,'NEW',p_after=>$2) AS payload", [globalAdmin, first.next]);
  expect(second.candidates).toHaveLength(1);
  expect(second.next).toBeNull();
  expect([...first.candidates, ...second.candidates].map(row => row.product_id)).toEqual(batch.slice().sort());

  const exact = first.candidates.slice(0, 27);
  const before = (await rows()).filter(row => exact.some(item => item.product_id === row.id));
  expect(await assign("NEW", randomUUID(), exact, globalAdmin)).toMatchObject({ assigned: 27 });
  const after = (await rows()).filter(row => exact.some(item => item.product_id === row.id));
  expect(after).toEqual(before.map(row => ({ ...row, owner_store_id: "NEW", row_version: 2 })));
});
