import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

it("adds a receiving description without rewriting posted or draft purchase records", async () => {
  const database = new PGlite();
  try {
    const sql = readFileSync("supabase/migrations/20261218094500_purchase_order_description.sql", "utf8");
    await database.exec("create table public.purchase_orders(id text primary key, status text, total_cost numeric); insert into public.purchase_orders values ('a','draft',12.34), ('b','posted',52.00)");
    const old = await database.query("select id,xmin::text,status,total_cost from public.purchase_orders order by id");
    await database.exec(sql);
    expect((await database.query("select id,xmin::text,status,total_cost from public.purchase_orders order by id")).rows).toEqual(old.rows);
    await database.query("update public.purchase_orders set description=$1 where id='a'", ["Route 09 · 0004"]);
    await database.exec(sql);
    expect((await database.query("select description from public.purchase_orders order by id")).rows)
      .toEqual([{ description: "Route 09 · 0004" }, { description: null }]);
  } finally {
    await database.close();
  }
}, 30000);
