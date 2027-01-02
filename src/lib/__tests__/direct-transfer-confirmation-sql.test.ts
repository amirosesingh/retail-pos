import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(p, "utf8");
const direct = read("docs/database/direct-transfer-confirmation-review.sql");
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
describe("direct outgoing transfer confirmation", () => {
  it("requires verified authority and exact scope/lines, preserves normal approvals, tracks release proof and never moves stock at confirmation", async () => {
    const db = new PGlite();
    try {
      await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA private; CREATE SCHEMA auth;
       CREATE TABLE public.app_users(id uuid PRIMARY KEY,user_id text,role text,permissions jsonb,is_active boolean,store_id text);
       CREATE TABLE public.stores(id text PRIMARY KEY,is_active boolean,archived_at timestamptz,deleted_at timestamptz);
       INSERT INTO stores VALUES ('A',true,null,null),('B',true,null,null),('C',false,null,null);
       CREATE TABLE public.stock_transfers(id uuid PRIMARY KEY, kind text, ref text, from_store_id text,to_store_id text,source_request_id uuid,status text,created_by text,approved_by text,approved_at timestamptz,dispatched_by text,dispatched_at text,received_by text,received_at timestamptz,verified_by text,verified_at timestamptz,posted_at timestamptz,closed_at text,fulfilment text,rejected_reason text,cancelled_reason text,discrepancy_reason text);
       CREATE TABLE public.stock_transfer_items(id uuid PRIMARY KEY,transfer_id uuid,product_id uuid,quantity int,quantity_approved int,quantity_dispatched int);
       CREATE TABLE public.stock_fixture(quantity int); INSERT INTO stock_fixture VALUES (100);
       CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('test.actor',true),'')::uuid$$;
       CREATE FUNCTION public.current_app_user() RETURNS SETOF public.app_users LANGUAGE sql STABLE AS $$SELECT * FROM public.app_users WHERE id=auth.uid()$$;
       CREATE FUNCTION public.has_perm(p text) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT coalesce((SELECT is_active AND (role='admin' OR permissions->p='true'::jsonb) FROM public.current_app_user()),false)$$;
       CREATE FUNCTION public.is_supervisor_now() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT coalesce((SELECT is_active AND role='admin' FROM public.current_app_user()),false)$$;
       CREATE FUNCTION public.user_has_store_access(p text) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT coalesce((SELECT is_active AND (store_id=p OR store_id IS NULL) FROM public.current_app_user()),false)$$;
       CREATE FUNCTION public.stock_transfer_approval_required(text,text) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
       CREATE FUNCTION public.is_cross_group_transfer(text,text) RETURNS boolean LANGUAGE sql AS $$SELECT $1<>$2$$;
       CREATE FUNCTION public.may_approve_cross_group_transfer() RETURNS boolean LANGUAGE sql AS $$SELECT public.has_perm('can_approve_transfer')$$;
       CREATE FUNCTION private.transfer_dispatch_completes_request(public.stock_transfers,public.stock_transfers) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
       CREATE FUNCTION private.native_transfer_approver(uuid) RETURNS uuid LANGUAGE sql AS $$SELECT NULL::uuid$$;
       INSERT INTO public.app_users VALUES
        ('${id(1)}','admin','admin','{}',true,null),
        ('${id(2)}','direct','staff','{"can_create_transfer":true,"can_release_transfer_without_approval":true}',true,'A'),
        ('${id(3)}','creator','staff','{"can_create_transfer":true}',true,'A'),
        ('${id(4)}','approver','staff','{"can_approve_transfer":true}',true,'A'),
        ('${id(5)}','receiver','staff','{"can_receive_transfer":true}',true,'A'),
        ('${id(6)}','direct-no-create','staff','{"can_release_transfer_without_approval":true}',true,'A'),
        ('${id(7)}','revoked','admin','{}',false,null),
        ('${id(8)}','other-branch','staff','{"can_create_transfer":true,"can_release_transfer_without_approval":true}',true,'B'),
        ('${id(9)}','hidden-page','staff','{"can_create_transfer":true,"can_release_transfer_without_approval":true,"page:transfers":false}',true,'A');`);
      await db.exec(read("src/lib/__tests__/fixtures/direct-transfer-lifecycle-beta-original.sql"));
      await db.exec("CREATE TRIGGER lifecycle BEFORE INSERT OR UPDATE ON public.stock_transfers FOR EACH ROW EXECUTE FUNCTION public.stock_transfers_enforce_lifecycle()");
      await db.exec(direct);
      await db.exec("BEGIN");
      await db.exec(read("docs/database/direct-transfer-confirmation-rollback-review.sql"));
      expect((await db.query("select encode(sha256(convert_to(prosrc,'UTF8')),'hex') hash from pg_proc where oid='public.stock_transfers_enforce_lifecycle()'::regprocedure")).rows).toEqual([{hash:"78a16fa8640d10c42ff042530b3a0b39ae28c599e6fc8c6f9ecf263963fd3d06"}]);
      await db.exec("ROLLBACK");
      expect((await db.query("select stock_transfer_direct_release_available() available")).rows).toEqual([{available:false}]);
      const actor = (n: number) => db.query("select set_config('test.actor',$1,false)",[n ? id(n) : ""]);
      const make = async (n:number,kind="transfer",to="B",createdBy="admin") => {
        await db.query("insert into stock_transfers(id,kind,ref,from_store_id,to_store_id,status,created_by) values($1::uuid,$2,$1::uuid::text,'A',$3,'awaiting_approval',$4)",[id(n),kind,to,createdBy]);
        await db.query("insert into stock_transfer_items values($1,$2,$3,7,null,null)",[id(n+100),id(n),id(50)]);
      };
      const confirm = (n:number,from="A",to="B",qty=7) => db.query("select stock_transfer_confirm_direct($1,$2,$3,$4::jsonb)",[id(n),from,to,JSON.stringify([{product_id:id(50),qty}])]);
      const status = async (n:number) => (await db.query<{status:string}>("select status from stock_transfers where id=$1",[id(n)])).rows[0].status;
      await make(10); for (const n of [0,3,4,5,6,7,8,9]) { await actor(n); await expect(confirm(10)).rejects.toThrow(); expect(await status(10)).toBe("awaiting_approval"); }
      await actor(1); expect((await db.query("select stock_transfer_direct_release_available() available")).rows).toEqual([{available:true}]); await expect(confirm(10,"B","B")).rejects.toThrow(); await expect(confirm(10,"A","B",8)).rejects.toThrow(); expect(await status(10)).toBe("awaiting_approval");
      await confirm(10); await confirm(10); expect(await status(10)).toBe("approved");
      expect((await db.query("select actor_label,confirmed_lines from private.direct_transfer_releases")).rows).toEqual([{actor_label:"admin",confirmed_lines:[{product_id:id(50),qty:7}]}]);
      expect((await db.query("select quantity from stock_fixture")).rows).toEqual([{quantity:100}]);
      await db.query("update stock_transfer_items set quantity_dispatched=7 where transfer_id=$1",[id(10)]);
      await db.query("update stock_transfers set status='dispatched' where id=$1",[id(10)]); expect(await status(10)).toBe("dispatched");
      await make(11,"transfer","B","direct"); await actor(2); await confirm(11); expect(await status(11)).toBe("approved");
      await db.query("update stock_transfer_items set quantity_approved=6 where transfer_id=$1",[id(11)]); await expect(db.query("update stock_transfers set status='dispatched' where id=$1",[id(11)])).rejects.toThrow(/confirmation no longer matches/);
      await actor(1); await make(12,"request"); await expect(confirm(12)).rejects.toThrow(); await make(13,"transfer","C"); await expect(confirm(13,"A","C")).rejects.toThrow(/inactive/);
      await make(14,"transfer","B","approver"); await actor(4); await expect(db.query("update stock_transfers set status='approved',approved_by='approver' where id=$1",[id(14)])).rejects.toThrow(/someone other/);
      expect((await db.query("select has_function_privilege('anon','public.stock_transfer_confirm_direct(uuid,text,text,jsonb)','execute') allowed")).rows).toEqual([{allowed:false}]);
      expect((await db.query("select has_table_privilege('authenticated','private.direct_transfer_releases','INSERT') allowed")).rows).toEqual([{allowed:false}]);
      await db.exec(read("docs/database/direct-transfer-confirmation-rollback-review.sql"));
      expect((await db.query("select has_function_privilege('authenticated','public.stock_transfer_confirm_direct(uuid,text,text,jsonb)','execute') allowed")).rows).toEqual([{allowed:false}]);
      expect((await db.query("select count(*)::int n from private.direct_transfer_releases")).rows).toEqual([{n:2}]);
    } finally { await db.close(); }
  }, 30000);
});
