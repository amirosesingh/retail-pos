// Isolated PostgreSQL execution only. Never opens a live database connection.
import assert from "node:assert/strict";
import { fixture, upgrade, reviewUpgrade, productId, shiftId, machine } from "./missed-bill-fixture.mjs";
const key = "33333333-3333-4333-8333-333333333333";
const now = new Date(); const occurred = new Date(now.getTime() - 86400000).toISOString();
const entry = overrides => ({ storeId: "a", clientKey: key, originalReference: "paper-12", occurredAt: occurred,
  cashierId: "cashier", originalShiftId: shiftId, reason: "Original paper sale omitted", stockHandling: "already_corrected",
  stockReason: "Count already corrected", items: [{ productId, quantity: 2, unitPrice: 10, unitCost: 4, discountAmount: 2, taxAmount: 1.08 }],
  payments: [{ method: "cash", amount: 10 }, { method: "card", amount: 9.08 }], ...overrides });
let passed = 0;
const save = (db, payload, actor = "admin", terminal = null) => db.query("SELECT pos_admin_add_missed_bill($1::jsonb,$2,$3) result", [JSON.stringify(payload), actor, terminal]);
async function test(name, run) { const db = await fixture(); try { await run(db); passed++; console.log(`PASS ${name}`); } finally { await db.close(); } }

await test("already-corrected stock, original payment date, no drawer and exact line totals", async db => {
  const { rows } = await save(db, entry()); const result = rows[0].result;
  assert.equal(result.receiptNo, `MB-${key}`); assert.equal(result.items.length, 1);
  const sale = (await db.query("select * from sales")).rows[0];
  assert.equal(sale.shift_id, null); assert.equal(sale.total_amount, "19.08"); assert.equal(sale.discount_amount, "2"); assert.equal(sale.tax_amount, "1.08");
  assert.equal(new Date(sale.created_at).toISOString(), occurred);
  assert.equal((await db.query("select stock_by_store from products")).rows[0].stock_by_store.a, 5);
  assert.equal((await db.query("select count(*)::int count from stock_delta_applied")).rows[0].count, 0);
  const payments = (await db.query("select * from payment_transactions")).rows;
  assert.equal(payments.length, 2); assert(payments.every(p => p.shift_id === null && new Date(p.paid_at).toISOString() === occurred && new Date(p.created_at).toISOString() === occurred));
  const item = result.items[0]; assert.equal(Number(item.discount_amount), 1); assert.equal(Number(item.tax_rate), 0.06);
  assert.equal((await db.query("select original_shift_id::text id from missed_bill_entries")).rows[0].id, shiftId);
  assert.equal((await db.query("select count(*)::int count from record_edits")).rows[0].count, 1);
});
await test("deduct once and exact retry returns same persisted bill", async db => {
  const payload = entry({ stockHandling: "deduct" }); await save(db, payload); await save(db, payload);
  assert.deepEqual((await db.query("select stock_by_store from products")).rows[0].stock_by_store, { a: 3, b: 9 });
  for (const table of ["sales","missed_bill_entries","record_edits","stock_delta_applied"]) assert.equal((await db.query(`select count(*)::int count from ${table}`)).rows[0].count, 1);
  await assert.rejects(save(db, entry({ stockHandling: "deduct", reason: "Different reason" })), /retry key/);
});
await test("fractional per-unit discount keeps the full three-unit historical line totals", async db => {
  const payload = entry({ items: [{ productId, quantity: 3, unitPrice: 10, unitCost: 4, discountAmount: 1, taxAmount: 1.74 }], payments: [{method:"cash",amount:30.74}] });
  const result = (await save(db,payload)).rows[0].result;
  assert.equal(Number(result.sale.total_amount),30.74);
  assert.equal(Number(result.sale.discount_amount),1);
  const line = result.items[0];
  assert.equal(Math.round(Number(line.discount_amount)*line.quantity*100)/100,1);
  assert.equal(Math.round((Number(line.unit_price)*line.quantity-Number(line.discount_amount)*line.quantity)*Number(line.tax_rate)*100)/100,1.74);
});
await test("failure after header and stock work rolls the whole operation back", async db => {
  await db.exec(`CREATE FUNCTION reject_missed_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture ledger unavailable'; END $$;
    CREATE TRIGGER reject_missed_ledger BEFORE INSERT ON payment_transactions FOR EACH ROW EXECUTE FUNCTION reject_missed_ledger();`);
  await assert.rejects(save(db,entry({stockHandling:"deduct"})),/ledger unavailable/);
  for (const table of ["sales","sale_items","missed_bill_entries","record_edits","stock_delta_applied","item_activity_logs"]) assert.equal((await db.query(`select count(*)::int count from ${table}`)).rows[0].count,0);
  assert.deepEqual((await db.query("select stock_by_store from products")).rows[0].stock_by_store,{a:5,b:9});
});
await test("nonadmin cannot use service endpoint and branch-bound admin cannot widen scope", async db => {
  await assert.rejects(save(db, entry(), "staff"), /administrator/);
  await db.query("update app_users set store_id='b' where user_id='admin'");
  await assert.rejects(save(db, entry()), /another branch/);
  assert.equal((await db.query("select count(*)::int count from sales")).rows[0].count,0);
});
await test("normal terminal branch restriction is checked independently", async db => {
  const terminal = "44444444-4444-4444-8444-444444444444";
  await db.query("insert into terminal_tokens values($1,'b','active',NULL)",[terminal]);
  await assert.rejects(save(db, entry(),"admin",terminal), /Terminal branch/);
});
await test("stock prevention and foreign catalogue product fail atomically", async db => {
  await assert.rejects(save(db,entry({stockHandling:"deduct",items:[{productId,quantity:6,unitPrice:1,unitCost:1,discountAmount:0,taxAmount:0}],payments:[{method:"cash",amount:6}]})),/Insufficient branch stock/);
  await db.query("update products set owner_store_id='b'"); await assert.rejects(save(db,entry()),/cluster catalogue/);
  assert.equal((await db.query("select count(*)::int count from sales")).rows[0].count,0);
});
await test("negative stock policy off permits explicit once-only deduction", async db => {
  await db.query("update pos_store_settings set prevent_negative_stock_sale=false where store_id='a'");
  await save(db,entry({stockHandling:"deduct",items:[{productId,quantity:6,unitPrice:1,unitCost:1,discountAmount:0,taxAmount:0}],payments:[{method:"cash",amount:6}]}));
  assert.equal((await db.query("select stock_by_store from products")).rows[0].stock_by_store.a,-1);
});
await test("received tender mismatch, future dates and wrong original shifts rejected", async db => {
  await assert.rejects(save(db,entry({payments:[{method:"cash",amount:19}]})),/must equal/);
  await assert.rejects(save(db,entry({occurredAt:"2100-01-01T00:00:00Z"})),/past sale date/);
  await assert.rejects(save(db,entry({originalShiftId:"55555555-5555-4555-8555-555555555555"})),/Original shift/);
  await assert.rejects(save(db,entry({items:[{productId,quantity:1,unitPrice:10,unitCost:4,discountAmount:10,taxAmount:1}],payments:[{method:"cash",amount:1}]})),/Check historical/);
});
await test("duplicate paper references cannot create a second sale", async db => {
  await save(db,entry());
  await assert.rejects(save(db,entry({clientKey:"66666666-6666-4666-8666-666666666666"})),/already recorded/);
  assert.equal((await db.query("select count(*)::int count from sales")).rows[0].count,1);
});
await test("direct authenticated SQL has no access to privileged write routine", async db => {
  await db.exec("SET ROLE authenticated");
  await assert.rejects(save(db,entry()),/permission denied/);
  await db.exec("RESET ROLE");
});
const card = {method:"card",amount:9.08,accountId:machine.id,bankName:"Counter · Sample",cardType:"Configured B"};
const cash = {method:"cash",amount:10,cashTendered:15};
const v2 = (overrides={}) => entry({checkoutVersion:2,payments:[card,cash],...overrides});
await test("scoped options use configured card types, branch overrides, locks and method availability",async db=>{
  await upgrade(db);
  const load=async()=> (await db.query("select pos_missed_bill_options_v2('a') as ctx")).rows[0].ctx;
  const options=await load();
  assert.equal(options.machines.length,1);assert.deepEqual(options.machines[0].acceptedCards,machine.acceptedCards);
  assert.equal(options.methods.length,4);
  await db.exec(`insert into settings_overrides values('BRANCH','a','paymentAccounts','{"integrations":{"paymentAccounts":[]}}');
    insert into payment_types values ('cash','Cash',false,true,1),('card','Card',false,false,2);`);
  assert.equal((await load()).machines.length,0);
  await db.exec("insert into settings_locks values('paymentAccounts',true)");
  assert.equal((await load()).machines.length,1);
  await assert.rejects(save(db,v2()),/method is unavailable/);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(load(),/permission denied/);
});
await test("cash and card, both staff identities, time, change, one stock movement and exact replay after settings change",async db=>{
  await upgrade(db);
  const payload=v2({stockHandling:'deduct'});
  const sale=(await save(db,payload)).rows[0].result.sale;
  assert.equal(sale.created_by,'admin');assert.equal(sale.cashier_id,'cashier');assert.equal(sale.shift_id,null);
  assert.equal(Number(sale.paid_amount),24.08);assert.equal(Number(sale.change_amount),5);
  assert.equal(sale.payments[0].bankName,card.bankName);assert.equal(sale.payments[0].referenceNote,card.cardType);
  await db.exec("delete from settings_scoped");
  await save(db,payload);
  await assert.rejects(save(db,{...payload,payments:[{...card,cardType:'Configured A'},cash]}),/retry key/);
  const ledger=(await db.query('select * from payment_transactions order by amount')).rows;
  assert.equal(ledger.length,2);assert.equal(ledger.reduce((s,t)=>s+Math.round(t.amount*100),0),1908);
  assert.equal(ledger[0].metadata.accountId,machine.id);assert.equal(ledger[0].metadata.cardType,card.cardType);
  assert.equal(ledger[1].metadata.cashTendered,15);assert.equal(ledger[1].metadata.changeGiven,5);
  for(const row of ledger){
    assert.equal(row.metadata.enteredBy,'admin');assert.equal(row.cashier_id,'cashier');assert.equal(row.shift_id,null);
    assert.equal(new Date(row.paid_at).toISOString(),occurred);
  }
  const audit=(await db.query('select * from missed_bill_entries')).rows[0];
  assert.equal(audit.actor_id,'admin');assert.equal(audit.original_cashier_id,'cashier');
  assert.equal((await db.query('select stock_by_store from products')).rows[0].stock_by_store.a,3);
  assert.equal((await db.query("select pos_missed_bill_options_v2('a',$1::timestamptz,$1::timestamptz+interval '24h',19.08) ctx",[occurred])).rows[0].ctx.matches.length,1);
});
await test("reject stale or invented payment details before any financial effect",async db=>{
  await upgrade(db);
  for(const patch of [{accountId:'disabled'},{accountId:'foreign'},{bankName:'Wrong'},{cardType:null},{cardType:'Invented'}])
    await assert.rejects(save(db,v2({payments:[{...card,...patch},cash]})),/card machine|Card machine|card type/);
  await assert.rejects(save(db,v2({payments:[card,{...cash,cashTendered:9}]})),/cash handed/);
  await assert.rejects(save(db,v2({payments:[{method:'bank_transfer',amount:19.08}]})),/payment reference/);
  await assert.rejects(save(db,v2(),'cashier'),/administrator/);
  for(const name of ['sales','stock_delta_applied','payment_transactions','record_edits'])assert.equal((await db.query('select count(*)::int n from '+name)).rows[0].n,0);
  await save(db,v2({payments:[{method:'bank_transfer',amount:19.08,reference:'Example-slip'}]}));
  assert.equal((await db.query('select reference from payment_transactions')).rows[0].reference,'Example-slip');
  assert.equal((await db.query('select stock_by_store from products')).rows[0].stock_by_store.a,5);
});
await test("a machine with no configured types requires no invented card type",async db=>{
  await upgrade(db);
  await db.query("update settings_scoped set value=$1::jsonb",[JSON.stringify({paymentAccounts:[{...machine,acceptedCards:undefined}]})]);
  await assert.rejects(save(db,v2()),/no configured/);
  await save(db,v2({payments:[{...card,cardType:undefined},cash]}));
  assert.equal((await db.query('select payments from sales')).rows[0].payments[0].referenceNote,undefined);
});
await test("legacy client payload still saves and replays after the upgrade",async db=>{
  await upgrade(db);await save(db,entry());await save(db,entry());
  assert.equal((await db.query('select count(*)::int n from sales')).rows[0].n,1);
});
const dayEntry=(i,overrides={})=>v2({checkoutVersion:3,originalReference:"paper-mb-"+i,clientKey:"88888888-8888-4888-8888-"+String(i).padStart(12,"0"),
  occurredAt:"2020-12-02T16:01:00Z",receiptZone:"Asia/Brunei",receiptDay:"20201203",...overrides});
await test("MB01 allocates on original local day, independent of online and native till numbers",async db=>{
  await upgrade(db);
  await db.exec("UPDATE stores SET code='BETA-DEMO' WHERE id='a'");
  const bill=async p=>(await save(db,p)).rows[0].result.receiptNo;
  assert.equal(await bill(dayEntry(1)),"BETADEMO-MB01-20201203-0001");
  assert.equal(await bill(dayEntry(2)),"BETADEMO-MB01-20201203-0002");
  assert.equal(await bill(dayEntry(1)),"BETADEMO-MB01-20201203-0001");
  assert.equal(await bill(dayEntry(3,{occurredAt:"2020-12-02T15:59:00Z",receiptDay:"20201202"})),"BETADEMO-MB01-20201202-0001");
  await assert.rejects(bill(dayEntry(4,{receiptDay:"20201202"})),/Original day/);
  await assert.rejects(bill(dayEntry(4,{receiptZone:"not-a-zone"})),/time zone/);
  await assert.rejects(bill(dayEntry(4,{originalReference:"paper-mb-1"})),/already recorded/);
  await assert.rejects(bill(dayEntry(1,{receiptDay:"20201202"})),/retry key/);
  assert.equal(await bill(dayEntry(4)),"BETADEMO-MB01-20201203-0003");
  const r=(await db.query("select count(*)::int n,count(distinct bill_number)::int nums from sales")).rows[0];
  assert.deepEqual(r,{n:4,nums:4});
  assert.equal((await db.query("select count(*)::int n from stock_delta_applied")).rows[0].n,0);
});
await test("branch region overrides the device and a rejected entry consumes no daily number",async db=>{
  await upgrade(db);
  await db.exec(`insert into settings_overrides values ('BRANCH','a','region','{"integrations":{"timeZone":"Asia/Brunei"}}')`);
  await assert.rejects(save(db,dayEntry(1,{receiptDay:"20201202",receiptZone:"UTC"})),/Original day/);
  const result=(await save(db,dayEntry(2))).rows[0].result;
  assert.equal(result.receiptNo,"A-MB01-20201203-0001");
  const old=(await save(db,v2())).rows[0].result;
  assert.equal(old.receiptNo,"MB-"+key);
  assert.equal((await save(db,v2())).rows[0].result.receiptNo,old.receiptNo);
});
const matchReview = async (db, payload, amount=19.08, branch="a") =>
  (await db.query("select pos_missed_bill_review_v1($1,'2020-12-02 16:00Z','2020-12-03 16:00Z',$2,$3::jsonb) result",
    [branch,amount,JSON.stringify(payload.items.map(({productId, quantity})=>({productId, quantity})))])).rows[0].result;

await test("verified receipt stock is available for historical checkout, no cross-cluster, deleted or zero-bucket bypass", async db=>{
  await reviewUpgrade(db);
  await db.exec(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS archived_at timestamptz;
    UPDATE products SET is_archived=true,owner_store_id=null,stock_by_store='{"a":0}',stock_quantity=0;
    UPDATE stores SET group_id='other' WHERE id='b';
    INSERT INTO verified_purchase_catalogue_receipts VALUES('${productId}','b');`);
  const sale=dayEntry(1);
  await assert.rejects(save(db,sale),/branch cluster catalogue/);
  await db.exec("UPDATE stores SET group_id='group-a' WHERE id='b'");
  await assert.rejects(save(db,{...sale,stockHandling:'deduct'}),/Insufficient branch stock/);
  await db.exec("UPDATE products SET deleted_at=now()");
  await assert.rejects(save(db,sale),/branch cluster catalogue/);
  await db.exec("UPDATE products SET deleted_at=null");
  const first=(await save(db,sale)).rows[0].result;
  assert.equal(first.receiptNo,"A-MB01-20201203-0001");
  assert.equal((await save(db,sale)).rows[0].result.receiptNo,first.receiptNo);
  assert.deepEqual((await db.query("select owner_store_id,is_archived,stock_quantity::int as q from products")).rows,
    [{owner_store_id:null,is_archived:true,q:0}]);
  assert.equal((await db.query("select count(*)::int n from stock_delta_applied")).rows[0].n,0);
});

await test("equal totals on different products or quantities do not warn, exact baskets require the reviewed receipts",async db=>{
  await reviewUpgrade(db);
  const other="55555555-5555-4555-8555-555555555555";
  await db.exec(`INSERT INTO products(id,name,stock_by_store,stock_quantity,is_archived)
      VALUES('${other}','Historical slipper','{"a":0}',0,true);
    INSERT INTO verified_purchase_catalogue_receipts VALUES('${other}','a')`);
  const first=dayEntry(1);
  const item=first.items[0];
  const second=dayEntry(2,{items:[{...item,productId:other}]});
  const third=dayEntry(3,{items:[{...item,quantity:1,unitPrice:20}]});
  const bill=async p=>(await save(db,p)).rows[0].result;
  await bill(first);
  for(const p of [second,third]){
    const checked=await matchReview(db,p);
    assert.equal(checked.reviewKey,null);
    assert.deepEqual(checked.matches,[]);
    await bill(p);
  }
  assert.equal((await matchReview(db,first,19.08,"b")).matchCount,0);
  assert.equal((await matchReview(db,first,20)).matchCount,0);
  const data=await matchReview(db,second);
  assert.equal(data.matchCount,1);
  assert.equal(data.matches[0].billNumber,"A-MB01-20201203-0002");
  assert.match(data.reviewKey,/^[a-f0-9]{64}$/);
  const different=dayEntry(4,{items:second.items});
  await assert.rejects(bill(different),/Matching bills changed/);
  await assert.rejects(bill({...different,separateSaleKey:(await matchReview(db,first)).reviewKey}),/Matching bills changed/);
  const confirmed={...different,separateSaleKey:data.reviewKey};
  await assert.rejects(bill({...confirmed,originalReference:second.originalReference}),/already recorded/);
  assert.equal((await bill(confirmed)).receiptNo,"A-MB01-20201203-0004");
  assert.equal((await bill(confirmed)).receiptNo,"A-MB01-20201203-0004");
  await assert.rejects(bill({...confirmed,separateSaleKey:'a'.repeat(64)}),/retry key/);
  const fifth=dayEntry(5,{items:second.items,separateSaleKey:data.reviewKey});
  await assert.rejects(bill(fifth),/Matching bills changed/);
  assert.equal((await db.query("select count(*)::int n from sales")).rows[0].n,4);
  assert.equal((await db.query("select count(*)::int n from payment_transactions")).rows[0].n,8);
  const log=(await db.query("select request_value->'entry'->>'separateSaleKey' as decision from missed_bill_entries where id=$1",[confirmed.clientKey])).rows[0];
  assert.equal(log.decision,data.reviewKey);
  assert.equal((await db.query("select has_function_privilege('authenticated','public.pos_missed_bill_review_v1(text,timestamptz,timestamptz,numeric,jsonb)','execute') as allowed")).rows[0].allowed,false);
});
await test("match all lines before the display cap, group repeated lines and recheck the full result set",async db=>{
  await reviewUpgrade(db);
  const p=dayEntry(1);
  const first=(await save(db,p)).rows[0].result;
  const cols=await db.query("select column_name from information_schema.columns where table_schema='public' and table_name='sale_items' and column_name<>'id' and is_generated='NEVER' order by ordinal_position");
  const fields=cols.rows.map(r=>'"'+r.column_name+'"').join(',');
  await db.query("update sale_items set quantity=1 where sale_id=$1",[first.saleId]);
  await db.query("insert into sale_items(id,"+fields+") select gen_random_uuid(),"+fields+" from sale_items where sale_id=$1",[first.saleId]);
  const grouped=await matchReview(db,p);
  assert.equal(grouped.matchCount,1);
  const twoLines={items:[...p.items,{...p.items[0],productId:"66666666-6666-4666-8666-666666666666"}]};
  assert.equal((await matchReview(db,twoLines)).matchCount,0);
  for(let i=2;i<=8;i++){
    const latest=await matchReview(db,p);
    await save(db,dayEntry(i,{separateSaleKey:latest.reviewKey}));
  }
  const matches=await matchReview(db,p);
  assert.equal(matches.matches.length,6);
  assert.equal(matches.matchCount,8);
  assert.notEqual(matches.reviewKey,grouped.reviewKey);
  await assert.rejects(save(db,dayEntry(9,{separateSaleKey:grouped.reviewKey})),/Matching bills changed/);
});
console.log(`${passed} isolated missed-bill cases passed. No live database accessed.`);
