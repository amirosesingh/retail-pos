import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { CASHIER_PERMISSIONS, SUPERVISOR_PERMISSIONS, normalizePermissions } from "../permissions";
it("seeds missing roles idempotently without replacing a saved preset", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create table staff_roles(slug text primary key,name text,base_level text,permissions jsonb,is_core boolean);insert into staff_roles values('cashier','My cashier','cashier','{"can_process_sale":false}',true);`);
    const migration = readFileSync("supabase/migrations/20261026110000_seed_missing_staff_role_defaults.sql", "utf8");
    await db.exec(migration); await db.exec(migration);
    const { rows } = await db.query<{slug:string;permissions:Record<string,boolean>}>("select slug,permissions from staff_roles order by slug");
    expect(rows).toHaveLength(5);
    expect(rows.find(row => row.slug === "cashier")?.permissions).toEqual({can_process_sale:false});
    // The historical seed predates both opt-in visibility actions. Check all
    // original keys, then verify absent grants resolve to false on actual load.
    const missing = { can_view_filtered_sales:false, can_manage_report_visibility:false };
    const manager = rows.find(row => row.slug === "manager")!.permissions;
    expect({...missing,...manager}).toEqual(SUPERVISOR_PERMISSIONS);
    expect(normalizePermissions(manager,"supervisor")).toEqual(SUPERVISOR_PERMISSIONS);
    await db.exec("delete from staff_roles where slug='cashier'"); await db.exec(migration);
    const cashier = (await db.query<{permissions:Record<string,boolean>}>("select permissions from staff_roles where slug='cashier'")).rows[0].permissions;
    expect({...missing,...cashier}).toEqual(CASHIER_PERMISSIONS);
    expect(normalizePermissions(cashier,"cashier")).toEqual(CASHIER_PERMISSIONS);
  } finally { await db.close(); }
});
