import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("restricts direct completed reads to a reviewer, the requester or scoped admins", async () => {
  const db = new PGlite();
  const sql = readFileSync("supabase/migrations/20261212125000_approval_history_scope.sql", "utf8");
  expect(readFileSync("supabase/schema.sql", "utf8").replaceAll("\r\n","\n")).toContain(sql.replaceAll("\r\n","\n"));
  try {
    await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon;
      CREATE SCHEMA private; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-4000-8000-000000000001'::uuid $$;
      CREATE TABLE app_users(user_id text, auth_user_id uuid, role text, role_slug text, store_id text, permissions jsonb, is_active boolean);
      INSERT INTO app_users VALUES('maya',auth.uid(),'manager','supervisor',NULL,'{}',true);
      CREATE TABLE authorization_log(store_id text,authorized_by text,outcome text);
      CREATE TABLE authorization_requests(store_id text,decided_by text,requested_by text,status text);
      ALTER TABLE authorization_log ENABLE ROW LEVEL SECURITY;
      ALTER TABLE authorization_requests ENABLE ROW LEVEL SECURITY;
      CREATE POLICY baseline ON authorization_log FOR SELECT TO authenticated USING (store_id <> 'private');
      CREATE POLICY baseline ON authorization_requests FOR SELECT TO authenticated USING (store_id <> 'private');
      GRANT SELECT ON authorization_log, authorization_requests TO authenticated;
      INSERT INTO authorization_log VALUES ('demo','maya','approved'),('demo','sam','approved'),
        ('north','sam','approved'),('private','maya','approved'),('demo',NULL,'approved');
      INSERT INTO authorization_requests VALUES ('demo','maya','till','approved'),('demo','sam','till','approved'),
        ('demo','sam','maya','approved'),('demo',NULL,'till','pending');`);
    await db.exec(sql);
    await db.exec(sql);
    const counts = async () => {
      await db.exec("SET ROLE authenticated");
      const result = await db.query("SELECT (SELECT count(*) FROM authorization_log)::int logs,(SELECT count(*) FROM authorization_requests)::int requests");
      await db.exec("RESET ROLE");
      return result.rows[0];
    };
    expect(await counts()).toEqual({ logs: 1, requests: 3 });
    await db.exec("UPDATE app_users SET role='admin'");
    expect(await counts()).toEqual({ logs: 4, requests: 4 });
    await db.exec("UPDATE app_users SET permissions='{\"approval_scope:configured\":true,\"approval_scope:branch:north\":true}'");
    expect(await counts()).toEqual({ logs: 1, requests: 1 });
    await db.exec("UPDATE app_users SET is_active=false");
    expect(await counts()).toEqual({ logs: 0, requests: 1 });
    expect((await db.query("SELECT * FROM authorization_log")).rows).toHaveLength(5);
  } finally { await db.close(); }
}, 30000);
