import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const schema = readFileSync("scripts/preparation/inventory-catalogue-totals.sql", "utf8");
const setup = `
  CREATE SCHEMA private;
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;
  GRANT USAGE ON SCHEMA private TO service_role;
  CREATE TABLE stores (
    id text PRIMARY KEY, group_id text, is_active boolean DEFAULT true,
    deleted_at timestamptz, archived_at timestamptz, private_catalogue boolean DEFAULT true
  );
  CREATE TABLE products (id uuid PRIMARY KEY, owner_store_id text, stock_by_store jsonb, deleted_at timestamptz);
  CREATE TABLE stock_transfers (id uuid PRIMARY KEY, to_store_id text, posted_at timestamptz, status text);
  CREATE TABLE stock_transfer_items (
    transfer_id uuid, product_id uuid, quantity_verified numeric, quantity_received numeric
  );
  CREATE TABLE receiving_evidence (product_id uuid, store_id text);
  CREATE VIEW verified_purchase_catalogue_receipts AS SELECT * FROM receiving_evidence;
  CREATE FUNCTION branch_catalogue_is_private(p_id text) RETURNS boolean LANGUAGE sql STABLE AS
    'SELECT private_catalogue FROM public.stores WHERE id = p_id';
  INSERT INTO stores(id,group_id) VALUES
    ('a1111111-1111-1111-1111-111111111111','main'),
    ('warehouse','main'),('foreign','other'),('new-location','new');
  INSERT INTO products VALUES
    ('20000000-0000-0000-0000-000000000001','foreign','{}',NULL),
    ('20000000-0000-0000-0000-000000000002','foreign','{}',NULL),
    ('20000000-0000-0000-0000-000000000003','warehouse','{"A1111111-1111-1111-1111-111111111111":2,"a1111111-1111-1111-1111-111111111111":-2}',NULL),
    ('20000000-0000-0000-0000-000000000004',NULL,'{"warehouse":-2}',NULL),
    ('20000000-0000-0000-0000-000000000005',NULL,'{"warehouse":0}',NULL),
    ('20000000-0000-0000-0000-000000000006','warehouse','{}',now()),
    ('20000000-0000-0000-0000-000000000007','warehouse','{"A1111111-1111-1111-1111-111111111111":2,"a1111111-1111-1111-1111-111111111111":-1}',NULL);
  INSERT INTO stock_transfers VALUES
    ('30000000-0000-0000-0000-000000000001','warehouse',now(),'completed'),
    ('30000000-0000-0000-0000-000000000002','warehouse',NULL,'approved');
  INSERT INTO stock_transfer_items VALUES
    ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',1,1),
    ('30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002',1,1);
  INSERT INTO receiving_evidence VALUES
    ('20000000-0000-0000-0000-000000000001','warehouse'),
    ('20000000-0000-0000-0000-000000000001','warehouse');
`;

it("counts the complete authorized catalogue independently of the renderer limit", async () => {
  const db = new PGlite();
  const branch = "a1111111-1111-1111-1111-111111111111";
  try {
    await db.exec(setup);
    await db.exec(schema);
    const count = async (id: string) => (await db.query<{ result: unknown }>(
      "SELECT public.pos_inventory_catalogue_totals($1) AS result", [id],
    )).rows[0].result;
    expect(await count(branch)).toEqual({ branchId: branch, total: 4, active: 1, archived: 3 });
    expect(await count("warehouse")).toEqual({ branchId: "warehouse", total: 4, active: 0, archived: 4 });
    expect(await count("foreign")).toEqual({ branchId: "foreign", total: 2, active: 0, archived: 2 });
    expect(await count("new-location")).toEqual({ branchId: "new-location", total: 0, active: 0, archived: 0 });
    expect(await count("unknown")).toBeNull();
    const privileges = await db.query<{ anon: boolean; staff: boolean; service: boolean }>(`
      SELECT has_function_privilege('anon','public.pos_inventory_catalogue_totals(text)','execute') AS anon,
        has_function_privilege('authenticated','public.pos_inventory_catalogue_totals(text)','execute') AS staff,
        has_function_privilege('service_role','public.pos_inventory_catalogue_totals(text)','execute') AS service`);
    expect(privileges.rows[0]).toEqual({ anon: false, staff: false, service: true });
    await db.exec("SET ROLE service_role");
    expect(await count("new-location")).toEqual({ branchId: "new-location", total: 0, active: 0, archived: 0 });
    await db.exec("RESET ROLE");

    let prior = 4;
    for (const size of [100_000, 200_000, 1_000_000]) {
      await db.query(`INSERT INTO public.products(id,owner_store_id,stock_by_store)
        SELECT lpad(to_hex(n),32,'0')::uuid,$3,CASE WHEN n%2=0 THEN jsonb_build_object($3::text,1) ELSE '{}'::jsonb END
        FROM generate_series($1::integer,$2::integer) n`, [prior - 3, size - 4, branch]);
      const active = (size - 4) / 2 + 1;
      expect(await count(branch)).toEqual({ branchId: branch, total: size, active, archived: size - active });
      prior = size;
    }
  } finally {
    await db.close();
  }
}, 120_000);
