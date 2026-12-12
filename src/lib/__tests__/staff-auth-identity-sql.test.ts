import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

const migrationPath = "../../../supabase/migrations/20261130014115_staff_auth_identity_status.sql";
const migration = await readFile(new URL(migrationPath, import.meta.url), "utf8");
const linked = "f1000010-0000-4000-8000-000000000001";
const missing = "f1000010-0000-4000-8000-000000000002";
const unlinked = "f1000010-0000-4000-8000-000000000003";

it("keeps the fresh Supabase schema in sync with the reviewed read-only migration", async () => {
  const schema = await readFile(new URL("../../../supabase/schema.sql", import.meta.url), "utf8");
  expect(schema.replaceAll("\r\n", "\n")).toContain(migration.replaceAll("\r\n", "\n").trim());
});

it("returns only bounded POS-linked sign-in metadata and permits only the service role", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (
        id uuid PRIMARY KEY,
        email text,
        last_sign_in_at timestamptz,
        email_confirmed_at timestamptz,
        encrypted_password text
      );
      CREATE TABLE public.app_users (auth_user_id uuid UNIQUE, user_id text PRIMARY KEY);
      INSERT INTO auth.users VALUES
        ('${linked}', 'staff@example.test', '2026-11-26T01:00:00Z', '2026-11-01T02:00:00Z', 'private'),
        ('${unlinked}', 'unlinked@example.test', now(), now(), 'private');
      INSERT INTO public.app_users VALUES ('${linked}', 'linked-staff'), ('${missing}', 'missing-till');
    `);
    await db.exec(migration);
    const lookup = (ids: string[]) => db.query(
      "SELECT * FROM public.staff_auth_identity_status($1::uuid[]) ORDER BY auth_user_id", [ids],
    );
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await expect(lookup([linked])).rejects.toThrow(/permission denied for function/);
      await db.exec("RESET ROLE");
    }

    await db.exec("SET ROLE service_role");
    await expect(db.query("SELECT encrypted_password FROM auth.users")).rejects.toThrow(/permission denied/);
    expect((await lookup([missing, linked, linked, unlinked])).rows).toEqual([
      { auth_user_id: linked, present: true, last_sign_in_at: new Date("2026-11-26T01:00:00Z"), email_confirmed: true },
      { auth_user_id: missing, present: false, last_sign_in_at: null, email_confirmed: null },
    ]);
    expect((await lookup([...Array<string>(100).fill(linked), missing])).rows).toHaveLength(1);
    expect((await lookup([])).rows).toEqual([]);

    await db.exec("RESET ROLE");
    expect((await db.query("SELECT user_id FROM public.app_users ORDER BY user_id")).rows)
      .toEqual([{ user_id: "linked-staff" }, { user_id: "missing-till" }]);
  } finally {
    await db.close();
  }
});
