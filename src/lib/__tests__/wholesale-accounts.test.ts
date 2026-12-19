import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { prepareFixture } from "../../../scripts/lib/wholesale-fixture.cjs";
import { webCommand, wholesaleCommand } from "../wholesale-input";
import type { WholesaleCustomer, WholesaleDocument } from "../wholesale-documents";

it("keeps customer debt invoice-specific across deposits, delivery, payment and retries", async () => {
  const db = new PGlite();
  const admin = randomUUID(), item = randomUUID(), id = randomUUID();
  try {
    await prepareFixture(db, { admin, item, shipmentId: randomUUID(), second: randomUUID() });
    await db.exec(readFileSync("supabase/migrations/20261219041000_wholesale_customer_accounts.sql", "utf8"));
    const call = async <T = WholesaleDocument>(command: object, scope: string | null = "A", actor: string = admin) => {
      const name = "action" in command && command.action === "collect" ? "pos_wholesale_v1" : "pos_wholesale_accounts_v1";
      return (await db.query<{ result: T }>("select public." + name + "($1,$2,$3)->'result' as result",
        [actor, scope, JSON.stringify(webCommand.parse({source:"A", ...command}))])).rows[0].result;
    };
    const create = { action:"customer", operationId:id, name:"Club", phone:"001", address:"Bay" };
    await db.exec("set role authenticated");
    await expect(call(create)).rejects.toThrow(/permission denied/);
    await db.exec("reset role");
    await expect(call(create, "B")).rejects.toThrow(/Forbidden/);
    await expect(call(create, null, randomUUID())).rejects.toThrow(/Forbidden/);
    const customer = await call<WholesaleCustomer>(create);
    expect(customer).toMatchObject({ id, outstanding:0, open:0, source:"A" });
    expect(await call(create)).toEqual(customer);
    await expect(call({ ...create, phone:"002" })).rejects.toThrow(/Different customer/);
    await expect(call({ ...create, operationId:randomUUID() })).rejects.toThrow(/already exists/);
    const find = { action:"customers", offset:0, query:"001" };
    expect(await call(find)).toEqual([customer]);
    expect(await call({ ...find, source:"B" }, null)).toEqual([]);
    const statement = { action:"statement", customerId:id, offset:0 };
    await expect(call({ ...statement, source:"B" }, null)).rejects.toThrow(/location/);
    const issue = {action:"accountIssue", operationId:randomUUID(), mode:"wholesale", customerId:id,
      customer:"Club", address:"Bay", description:"", terms:"credit",
      entries:[{ productId:item, quantity:1, method:"price", value:"10.00", retail:1099 }]};
    expect(wholesaleCommand.safeParse({source:"A",...issue}).success).toBe(false);
    expect(webCommand.safeParse({source:"A",...issue,terms:undefined}).success).toBe(false);
    await expect(call({...issue,customerId:undefined})).rejects.toThrow(/terms/);
    await expect(call({...issue,terms:"now"})).rejects.toThrow(/Pay in full/);
    await expect(call({...issue,customer:"Different"})).rejects.toThrow(/customer/);
    const bill = await call(issue);
    expect(bill).toMatchObject({customerId:id,terms:"credit",collections:[]});
    expect(await call(issue)).toEqual(bill);
    await expect(call({...issue,terms:"delivery"})).rejects.toThrow(/different operation/);
    const cash = {amount:250,method:"cash",reference:""};
    const delivery = await call({...issue,operationId:randomUUID(),terms:"delivery",payment:cash});
    expect(delivery.terms).toBe("delivery");
    const read = () => call<{customer:WholesaleCustomer; documents:WholesaleDocument[]}>(statement);
    expect((await read()).customer).toMatchObject({open:2,outstanding:1750});
    const pay = {action:"collect",operationId:randomUUID(),invoiceId:delivery.id,payment:{...cash,amount:750}};
    const paid = await call(pay);
    expect(paid).toMatchObject({terms:"delivery",customerId:id});
    expect(await call(pay)).toEqual(paid);
    expect((await read()).customer).toMatchObject({open:1,outstanding:1000});
    expect((await read()).documents).toHaveLength(2);
    const full = await call({...issue,terms:"now",customerId:undefined,operationId:randomUUID(),payment:{...cash,amount:1000}});
    expect(full.terms).toBe("now");
    expect((await read()).documents).toHaveLength(2);
    expect((await db.query("select count(*)::int n from stock_delta_applied")).rows[0]).toEqual({n:3});
  } finally { await db.close(); }
},30000);
