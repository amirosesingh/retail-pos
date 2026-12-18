import { prepareFixture } from "../../../scripts/lib/wholesale-fixture.cjs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { wholesaleCommand } from "../wholesale-input";
import type { WholesaleDocument } from "../wholesale-documents";

it("issues, settles and replays wholesale invoices independently of retail in a disposable database", async () => {
  const db = new PGlite();
  const admin = randomUUID(), item = randomUUID(), shipmentId = randomUUID(), second = randomUUID();
  try {
    await prepareFixture(db, { admin, item, shipmentId, second });
    const call = async <T = WholesaleDocument>(cmd: object, scope: string | null = null) => {
      const input = wholesaleCommand.parse({ source: "A", ...cmd });
      return (await db.query<{ result: T }>("select public.pos_wholesale_v1($1,$2,$3)->'result' as result",
        [admin, scope, JSON.stringify(input)])).rows[0].result;
    };
    const read = (source = "A") => call<{ report: Record<string, number>; shipments: unknown[]; machines: unknown[] }>(
      { action: "load", offset: 0, query: "", source });
    const state = () => db.query("select stock_by_store, (select count(*)::int from item_activity_logs) as logs from products");
    await db.exec("set role authenticated");
    await expect(read()).rejects.toThrow(/permission denied/);
    await db.exec("reset role");
    await expect(call({ action: "load", offset: 0, query: "" }, "B")).rejects.toThrow(/Forbidden/);
    expect((await read()).machines).toHaveLength(1);
    expect((await read("B")).machines).toHaveLength(0);
    expect((await read()).shipments).toHaveLength(2);
    expect(await call({ action: "products", query: "001" })).toMatchObject([{ available: 3, retail: 1099 }]);
    const line = { productId: item, quantity: 2, method: "discount", value: "50", retail: 1099 };
    const bill = { action: "issue", operationId: randomUUID(), mode: "wholesale", customer: "Club",
      address: "", description: "Route 9", entries: [line], payment: { method: "cash", amount: 100, reference: "" } };
    await expect(call({ ...bill, entries: [{ ...line, quantity: 4 }] })).rejects.toThrow(/Insufficient/);
    await expect(call({ ...bill, entries: [{ ...line, retail: 1050 }] })).rejects.toThrow(/price changed/);
    await expect(call({ ...bill, payment: { ...bill.payment, amount: 1101 } })).rejects.toThrow(/balance/);
    expect((await state()).rows[0]).toEqual({ stock_by_store: { A: 5, B: 7 }, logs: 0 });
    const posted = await call(bill);
    expect(posted).toMatchObject({ total: 1100, collections: [{ amount: 100 }], lines: [{ unit: 550 }] });
    expect(await call(bill)).toEqual(posted);
    await expect(call({ ...bill, customer: "Other" })).rejects.toThrow(/different operation/);
    const collect = { action: "collect", invoiceId: posted.id, operationId: randomUUID(),
      payment: { method: "bank", amount: 500, reference: "TRX1" } };
    const payment = await call(collect);
    expect(await call(collect)).toEqual(payment);
    await expect(call({ ...collect, operationId: randomUUID() })).rejects.toThrow(/duplicate/);
    const card = { ...collect, operationId: randomUUID(), payment: { method: "card", reference: "SLIP",
      amount: 500, accountId: "01", cardType: "Visa" } };
    await expect(call({ ...card, payment: { ...card.payment, accountId: "x" } })).rejects.toThrow(/machine/);
    await call(card);
    expect((await read()).report).toEqual({ sales: 1100, outstanding: 0, collected: 1100, payable: 0 });
    await call({ action: "rule", from: "east", to: "west", mode: "internal", previous: null, operationId: randomUUID() });
    const link = { ...bill, payment: undefined, customer: "Shop", mode: "internal", defaultMode: "internal",
      shipmentId, operationId: randomUUID(), entries: [{ ...line, quantity: 6, method: "price", value: "5.25" }] };
    await expect(call({ ...link, entries: [line] })).rejects.toThrow(/match/);
    await expect(call({ ...link, defaultMode: "wholesale" })).rejects.toThrow(/rule changed/);
    const internal = await call(link);
    expect(internal.total).toBe(3150);
    await expect(call({ ...link, operationId: randomUUID() })).rejects.toThrow(/invoiced/);
    expect((await read()).report.sales).toBe(1100);
    expect((await read("B")).report.payable).toBe(0);
    const linked = await call({ ...link, shipmentId: second, mode: "wholesale", operationId: randomUUID() });
    expect((await read("B")).report.payable).toBe(3150);
    await call({ ...collect, invoiceId: linked.id, operationId: randomUUID(), payment: bill.payment });
    expect((await read("B")).report.payable).toBe(3050);
    expect((await read()).report.outstanding).toBe(3050);
    expect((await state()).rows[0]).toEqual({ stock_by_store: { A: 3, B: 7 }, logs: 1 });
    const terminal=randomUUID(), other=randomUUID(), installation=randomUUID(), grantId=randomUUID();
    await db.query("insert into public.terminal_tokens values ($1,'A','pc','used','one',now(),now(),null,null),($2,'A','pc','used','two',now(),now(),null,null)",[terminal,other]);
    const reserve = (id:string, till:string) => db.query<{ value: { registration:string; numbers:string[] } }>(
      "select pos_wholesale.reserve($1,$2,'A',$3,$4,$5,1) as value",
      [id,admin,till,installation,JSON.stringify([{ productId:item, quantity:1 }])]);
    const peerInstall=randomUUID();
    const fleet=[{id:terminal,version:"pilot",installation},{id:other,version:"pilot",installation:peerInstall}];
    const items=[{productId:item,quantity:1}];
    const relay=async (task:string, extra:object={},peer=false) => (await db.query<{value:{id:string;registration:string;numbers:string[];waiting?:boolean}}>(
      "select public.pos_wholesale_till_v1($1,'A',$2,$3,$4)->'result' as value",
      [admin,peer?other:terminal,peer?peerInstall:installation,JSON.stringify({fleet,id:grantId,task,...extra})])).rows[0].value;
    await expect(relay("prepare",{items,count:1})).rejects.toThrow(/every selling device/);
    await db.exec("update terminal_tokens set app_version='pilot',last_seen_at=now()");
    await db.exec("set role service_role");
    const cancelled=randomUUID();
    await relay("close",{id:cancelled,accepted:[]});
    await expect(relay("prepare",{id:cancelled,items,count:1})).rejects.toThrow(/closed/);
    await relay("prepare",{items,count:1});
    await relay("protect",{items});
    expect((await relay("reserve")).waiting).toBe(true);
    await expect(relay("protect",{items:[]},true)).rejects.toThrow();
    await relay("protect",{items},true);
    const grant=await relay("reserve");
    expect(await relay("reserve")).toEqual(grant);
    await db.exec("reset role");
    expect((await reserve(grantId,terminal)).rows[0].value).toEqual(grant);
    await expect(reserve(randomUUID(),other)).rejects.toThrow(/unreserved/);
    await expect(db.exec("update products set stock_quantity=0")).rejects.toThrow(/reserved/);
    await expect(db.exec("delete from products")).rejects.toThrow();
    await expect(db.exec("update products set is_archived=true")).rejects.toThrow(/reserved/);
    await expect(db.query("select public.stock_apply_delta($1,$2,'A',-3)",[randomUUID(),item])).rejects.toThrow(/reserved/);
    expect((await state()).rows[0]).toEqual({stock_by_store:{A:3,B:7},logs:1});
    await expect(db.exec("update products set stock_by_store='{}'")).rejects.toThrow(/reserved/);
    await expect(db.exec("update bookings set lines=jsonb_set(lines,'{0,qty}','3')")).rejects.toThrow(/reserved/);
    expect(await call({ action:"products", query:"001" })).toEqual([]);
    const offline = { ...bill, source:'A', operationId:randomUUID(),entries:[{ ...line,quantity:1 }] };
    const evidence = { grantId,terminal,registration:grant.registration,installation,number:grant.numbers[0],total:550,
      movements:{[item]:randomUUID()},issuedAt:new Date().toISOString() };
    const settle = (proof:object, input=offline) => db.query<{doc:WholesaleDocument}>(
      "select pos_wholesale.process($1,'A',$2,$3)->'result' as doc",[admin,JSON.stringify(input),JSON.stringify(proof)]);
    await expect(settle({ ...evidence,terminal:other })).rejects.toThrow(/allocation/);
    await expect(settle({ ...evidence,total:560 })).rejects.toThrow(/Price/);
    await expect(call({ ...offline,operationId:randomUUID() })).rejects.toThrow(/Insufficient/);
    const delivered = (await settle(evidence)).rows[0].doc;
    expect(delivered.reference).toBe("WH-"+grant.numbers[0]);
    expect((await settle(evidence)).rows[0].doc).toEqual(delivered);
    await expect(settle(evidence,{ ...offline,operationId:randomUUID() })).rejects.toThrow(/Number/);
    expect((await state()).rows[0]).toEqual({ stock_by_store:{ A:2,B:7 },logs:2 });
    await expect(relay("close",{accepted:[]})).rejects.toThrow(/every invoice/);
    const close={accepted:[offline.operationId]};
    expect(await relay("close",close)).toEqual({id:grantId,closed:true});
    expect(await relay("close",close)).toEqual({id:grantId,closed:true});
    await expect(relay("reserve")).rejects.toThrow(/closed/);
    expect((await settle(evidence)).rows[0].doc).toEqual(delivered);
    await db.exec("update app_users set is_active=false");
    await expect(call(bill)).rejects.toThrow(/Forbidden/);
  } finally { await db.close(); }
}, 60000);
