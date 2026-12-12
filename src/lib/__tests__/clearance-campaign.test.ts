import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { CLEARANCE_BUCKET, clearanceFromBuckets, clearanceEdit } from "../clearance-campaign";
import { itemSaleOffers, priceItemSales } from "../item-sales";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const branch = { scope: "BRANCH", scopeId: "A" },
  cluster = { scope: "CLUSTER", scopeId: "west" };
const value = {
  name: "Winter clearance",
  active: true,
  percent: 40,
  startsAt: "2026-12-09T02:00:00.000Z",
  endsAt: "2026-12-10T02:00:00.000Z",
  productIds: [id(1), id(2)],
  revision: id(4),
};
const row = (target: typeof branch, v: typeof value) => ({
  scope: target.scope,
  scope_id: target.scopeId,
  key: CLEARANCE_BUCKET,
  value: { [id(3)]: v },
});
it("prices the selected units together and restores the ordinary price on pause or expiry", () => {
  const start = Date.parse(value.startsAt),
    end = Date.parse(value.endsAt);
  const read = (target: typeof branch, b: string, c: string, t: number, v = value) =>
    itemSaleOffers(clearanceFromBuckets([row(target, v)]), "2026-12-09", c, b, t);
  expect([...read(branch, "A", "west", start).keys()]).toEqual(value.productIds);
  expect(read(branch, "B", "west", start).size).toBe(0);
  expect(read(cluster, "B", "west", end - 1).size).toBe(2);
  expect(read(cluster, "C", "east", start).size).toBe(0);
  expect(read(cluster, "B", "west", end).size).toBe(0);
  expect(read(cluster, "B", "west", start - 1).size).toBe(0);
  const lines = [1, 2, 7].map((n) => ({
    productId: id(n),
    name: "item",
    price: 100,
    qty: 1,
    discount: 0,
    taxRate: 0,
  }));
  const discounted = priceItemSales(lines, read(branch, "A", "west", start));
  expect(discounted.map((l) => l.price)).toEqual([60, 60, 100]);
  expect(
    priceItemSales(discounted, read(branch, "A", "west", start, { ...value, active: false })),
  ).toEqual(lines);
  expect(
    clearanceEdit.safeParse({
      id: id(3),
      previous: null,
      target: branch,
      value: { ...value, endsAt: value.startsAt },
    }).success,
  ).toBe(false);
});
it("saves one scoped record, retries without rewriting, moves both items, and rejects stale or unauthorized writes", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create table settings_scoped(scope text, scope_id text,key text,value jsonb,updated_by text,updated_at timestamptz,primary key(scope,scope_id,key));
      create table public_flags(key text primary key,enabled boolean);
      create table stores(id text,group_id text,is_active boolean,archived_at timestamptz);
      create table store_groups(id text,is_active boolean,archived_at timestamptz);
      create table products(id uuid,is_archived boolean,deleted_at timestamptz);
      create function product_available_in_catalogue(uuid,text) returns boolean language sql as $$ select $2 in ('A','B') $$;
      insert into stores values ('A','west',true,null),('B','west',true,null),('C','east',true,null);
      insert into store_groups values ('west',true,null),('east',true,null);
      grant all on all tables in schema public to service_role;
      grant insert,update,delete,select on settings_scoped to authenticated;`);
    const migration = readFileSync(
      "supabase/migrations/20261209140000_clearance_campaigns.sql",
      "utf8",
    );
    expect(readFileSync("supabase/schema.sql", "utf8").replaceAll("\r\n", "\n")).toContain(
      migration.replaceAll("\r\n", "\n").trim(),
    );
    await db.exec(migration);
    await db.query("insert into products values ($1,false,null),($2,false,null)", value.productIds);
    await db.exec("set role service_role");
    const save = (
      target: typeof branch,
      v: typeof value,
      prev: object | null = null,
      cid = id(3),
    ) =>
      db.query("select pos_save_clearance_campaign_v1($1,$2,$3,$4,$5)", [
        cid,
        prev,
        target,
        v,
        id(9),
      ]);
    const rows = async () =>
      (
        await db.query<Record<string, unknown>>(
          "select scope,scope_id,key,value,updated_at from settings_scoped order by scope",
        )
      ).rows;
    await expect(save(branch, value)).rejects.toThrow(/device compatibility/);
    await db.exec("insert into public_flags values ('clearance_campaign_clients_ready',true)");
    await expect(save({ scope: "BRANCH", scopeId: "C" }, value)).rejects.toThrow(/unavailable/);
    await save(branch, value);
    const baseline = await rows();
    expect(clearanceFromBuckets(baseline)).toHaveLength(1);
    await save(branch, value);
    expect(await rows()).toEqual(baseline);
    const sibling = { ...value, revision: id(8), name: "Other sale" };
    await save(branch, sibling, null, id(7));
    const prev = { ...branch, revision: value.revision };
    const moved = { ...value, revision: id(5) };
    await save(cluster, moved, prev);
    await save(cluster, moved, prev);
    expect(clearanceFromBuckets(await rows()).map((r) => [r.id, r.saleCampaign?.scope])).toEqual([
      [id(7), "BRANCH"],
      [id(3), "CLUSTER"],
    ]);
    await expect(save(branch, { ...value, revision: id(6) }, prev)).rejects.toThrow(/changed/);
    await db.exec("update products set is_archived=true");
    await save(
      cluster,
      { ...moved, active: false, revision: id(6) },
      { ...cluster, revision: moved.revision },
    );
    expect(clearanceFromBuckets(await rows()).find((r) => r.id === id(3))?.active).toBe(false);
    const modes = readFileSync(
      "supabase/migrations/20261210010000_clearance_pricing_modes.sql",
      "utf8",
    );
    await db.exec("reset role");
    const schema = readFileSync("supabase/schema.sql", "utf8").replaceAll("\r\n", "\n");
    for (const relation of ["sales", "sale_items", "payment_transactions"]) {
      const start = schema.indexOf("CREATE TABLE IF NOT EXISTS public." + relation + " (");
      await db.exec(schema.slice(start, schema.indexOf("\n);", start) + 3));
    }
    await db.exec(modes);
    await db.exec("set role service_role");
    const saveMode = (mode: string, revision: string, previous: string) =>
      db.query("select pos_save_clearance_campaign_v2($1,$2,$3,$4,$5)", [
        id(7),
        { ...branch, revision: previous },
        branch,
        { ...sibling, mode, revision },
        id(9),
      ]);
    await db.exec("update products set is_archived=false");
    await expect(saveMode("up_to", id(11), id(8))).rejects.toThrow(/device compatibility/);
    await db.exec("insert into public_flags values ('clearance_pricing_modes_clients_ready',true)");
    await saveMode("up_to", id(11), id(8));
    const changed = await rows();
    expect(
      clearanceFromBuckets(changed)
        .filter((r) => r.id === id(7))
        .map((r) => r.saleCampaign?.mode),
    ).toEqual(["up_to"]);
    expect(
      clearanceFromBuckets(changed.filter((r) => r.key === CLEARANCE_BUCKET)).some(
        (r) => r.id === id(7),
      ),
    ).toBe(false);
    await saveMode("up_to", id(11), id(8));
    expect(await rows()).toEqual(changed);
    await expect(save(branch, sibling, { ...branch, revision: id(11) }, id(7))).rejects.toThrow(
      /Update this device/,
    );
    await expect(saveMode("fixed", id(12), id(8))).rejects.toThrow(/changed/);
    await saveMode("fixed", id(12), id(11));
    expect(clearanceFromBuckets(await rows()).find((r) => r.id === id(7))?.saleCampaign?.mode).toBe(
      "fixed",
    );
    await db.exec("reset role");
    await db.exec(
      "alter table stores add column deleted_at timestamptz; alter table products add column name text, add column barcode text, add column sku text, add column barcode_aliases text[], add column barcode_variants jsonb",
    );
    await db.exec(
      readFileSync("supabase/migrations/20261212030934_clearance_item_limits.sql", "utf8"),
    );
    await db.exec("set role service_role");
    const tiered = { ...value, mode: "item_limits", itemLimits: { [id(1)]: 30, [id(2)]: 50 } };
    const saveTiers = (v: typeof tiered) =>
      db.query("select pos_save_clearance_campaign_v3($1,null,$2,$3,$4)", [
        id(20),
        branch,
        v,
        id(9),
      ]);
    await expect(saveTiers(tiered)).rejects.toThrow(/per-item limits/);
    await db.exec("insert into public_flags values ('clearance_item_limits_clients_ready',true)");
    await expect(saveTiers({ ...tiered, itemLimits: { [id(1)]: 30 } })).rejects.toThrow(
      /per selected item/,
    );
    await saveTiers(tiered);
    await saveTiers(tiered);
    await expect(
      db.query("select pos_save_clearance_campaign_v2($1,$2,$3,$4,$5)", [
        id(20),
        { ...branch, revision: tiered.revision },
        branch,
        sibling,
        id(9),
      ]),
    ).rejects.toThrow(/Update this device/);
    const stored = clearanceFromBuckets(await rows()).filter((r) => r.id === id(20));
    const offers = itemSaleOffers(stored, "2026-12-09", "west", "A", Date.parse(value.startsAt));
    expect([offers.get(id(1))?.value, offers.get(id(2))?.value]).toEqual([30, 50]);
    await db.query(
      "update products set name='Tea',barcode='001',barcode_aliases=ARRAY['001A'],barcode_variants=$2 where id=$1",
      [id(1), JSON.stringify([{ code: "001V" }])],
    );
    await db.query("update products set name='Tea',barcode='002' where id=$1", [id(2)]);
    const probes = [
      { barcode: "001A", name: "Tea" },
      { barcode: "001V" },
      { name: "Tea" },
      { barcode: "002", name: "Mug" },
      { barcode: "MISSING" },
    ];
    const readMatches = async (scope: string, location: string) =>
      (
        await db.query<{ result: { status: string }[] }>(
          "select pos_clearance_import_matches_v1($1,$2,$3) result",
          [scope, location, JSON.stringify(probes)],
        )
      ).rows[0].result.map((v) => v.status);
    for (const [scope, location] of [
      ["BRANCH", "A"],
      ["CLUSTER", "west"],
    ])
      expect(await readMatches(scope, location)).toEqual([
        "matched",
        "matched",
        "ambiguous",
        "mismatch",
        "missing",
      ]);
    expect(await readMatches("BRANCH", "C")).toEqual(probes.map(() => "missing"));
    // The old matcher silently omitted archived rows even for an authorized catalogue.
    await db.exec("reset role");
    await db.exec("alter table products add column stock_by_store jsonb");
    await db.query(
      "update products set is_archived=true,stock_by_store=case when id=$1 then jsonb_build_object('A',0) else jsonb_build_object('A',-2) end",
      [id(1)],
    );
    const productRows = async () => (await db.query("select * from products order by id")).rows;
    await db.query("update products set barcode='6941783241898',sku='SHIRT' where id=$1", [id(1)]);
    const original = await productRows();
    const barcodeStatus = async () =>
      (
        await db.query<{ status: string }>(
          "select public.pos_clearance_import_matches_v1('BRANCH','A',$1)#>>'{0,status}' as status",
          [JSON.stringify([{ barcode: "6941783241898" }])],
        )
      ).rows[0].status;
    expect(await barcodeStatus()).toBe("missing");
    expect(await readMatches("BRANCH", "A")).toEqual(probes.map(() => "missing"));
    const fix = readFileSync(
      "supabase/migrations/20261212090204_clearance_catalogue_visibility.sql",
      "utf8",
    ).replaceAll("\r\n", "\n");
    expect(schema).toContain(fix.trim());
    const oldCampaigns = await rows();
    await db.exec(fix);
    expect(await rows()).toEqual(oldCampaigns);
    await db.exec("set role service_role");
    expect(await barcodeStatus()).toBe("matched");
    const plan = (cid: string, target: typeof branch) =>
      db.query("select pos_save_clearance_campaign_v3($1,null,$2,$3,$4)", [
        cid,
        target,
        { ...tiered, active: false, revision: id(34) },
        id(9),
      ]);
    for (const [index, target] of [branch, cluster].entries()) {
      expect(await readMatches(target.scope, target.scopeId)).toEqual([
        "matched",
        "matched",
        "ambiguous",
        "mismatch",
        "missing",
      ]);
      const cid = id(31 + index);
      await plan(cid, target);
      await plan(cid, target);
      const reloaded = clearanceFromBuckets(await rows()).filter((r) => r.id === cid);
      expect(reloaded).toHaveLength(1);
      expect(reloaded[0].saleCampaign?.itemLimits).toEqual(tiered.itemLimits);
      expect(reloaded[0].active).toBe(false);
    }
    expect(await productRows()).toEqual(original);
    const other = { scope: "BRANCH", scopeId: "C" };
    expect(await readMatches(other.scope, other.scopeId)).toEqual(probes.map(() => "missing"));
    await expect(plan(id(33), other)).rejects.toThrow(/unavailable/);
    await db.query("update products set deleted_at=now() where id=$1", [id(1)]);
    expect(await barcodeStatus()).toBe("missing");
    expect(await readMatches("BRANCH", "A")).toEqual([
      "missing",
      "missing",
      "matched",
      "mismatch",
      "missing",
    ]);
    await expect(plan(id(33), branch)).rejects.toThrow(/unavailable/);
    await db.exec("set role authenticated");
    await expect(plan(id(35), branch)).rejects.toThrow(/permission denied/);
    await expect(readMatches("BRANCH", "A")).rejects.toThrow(/permission denied/);
    await expect(save(branch, value)).rejects.toThrow(/permission denied/);
    await expect(db.exec("delete from settings_scoped")).rejects.toThrow(
      /authorized campaign editor/,
    );
  } finally {
    await db.close();
  }
}, 30000);
