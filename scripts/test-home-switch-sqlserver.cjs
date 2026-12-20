// Explicitly opt in. Only the disposable test-owned LocalDB is used.
const assert = require("node:assert/strict");
const { createOwnedUpgradeFixture } = require("./lib/owned-upgrade-fixture.cjs");
const { readAnalytics } = require("../electron/db/repositories/analytics.cjs");
const { OperationsRepository } = require("../electron/db/repositories/operations.cjs");
const { loadRegistry } = require("../electron/db/schema-registry.cjs");
const guard = require("../electron/ipc-guard.cjs");

async function main() {
  assert.deepEqual(process.argv.slice(2), ["--run"]);
  const fixture = await createOwnedUpgradeFixture();
  try {
    await fixture.pool.request().batch(`
      CREATE TABLE dbo.stores(id nvarchar(20) PRIMARY KEY,name nvarchar(20),code nvarchar(20),is_active bit);
      INSERT dbo.stores VALUES ('A','One','A',1),('B','Two','B',1);
      CREATE TABLE dbo.products(id int PRIMARY KEY,category nvarchar(20),cost_price decimal(12,2));
      INSERT dbo.products VALUES (1,'Footwear',2);
      CREATE TABLE dbo.sales(id int PRIMARY KEY,store_id nvarchar(20),store_name_snapshot nvarchar(20),
        created_at datetime2,is_refunded bit,total_amount decimal(12,2),tax_amount decimal(12,2),
        rounding_adjustment decimal(12,2),discount_amount decimal(12,2),coupon_discount decimal(12,2),notes nvarchar(max));
      CREATE TABLE dbo.sale_items(id int PRIMARY KEY,sale_id int,product_id int,product_name nvarchar(20),
        quantity int,unit_price decimal(12,2),is_foc bit,unit_cost decimal(12,2),coupon_discount decimal(12,2),
        discount_percent decimal(12,2),discount_amount decimal(12,2));
      ;WITH numbers AS (SELECT TOP (5003) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) n FROM sys.all_objects a CROSS JOIN sys.all_objects b)
      INSERT dbo.sales SELECT n, IIF(n=5001,'B','A'),'test',
        IIF(n=5002,'2026-11-30T16:00:00','2026-10-31T16:00:00'),IIF(n=5003,1,0),10,0,0,0,0,REPLICATE('x',900) FROM numbers;
      INSERT dbo.sale_items SELECT id,id,1,'Shoe',1,10,0,2,0,0,0 FROM dbo.sales;
      CREATE INDEX ix_test_parent ON dbo.sale_items(sale_id);`);
    const run = (cost) => readAnalytics(fixture.manager, "A", "2026-11-01", "2026-11-30", "Asia/Brunei", { canViewHourlyCost: () => cost });
    const denied = await run(false);
    assert.equal(denied.hourlyRows, undefined);
    assert.equal(denied.bills.length,5000);
    assert.equal(denied.storeDays.length,1);
    assert.equal(denied.storeDays[0].sale_day,"2026-11-01");
    assert.equal(Number(denied.storeDays[0].profit),40000);
    assert.equal(Number(denied.itemDays[0].units),5000);
    const verified = await run(true);
    assert.deepEqual(verified.bills, denied.bills);
    assert.deepEqual(verified.hourlyRows,[{store_id:"A",hour:0,bills:5000,revenue:50000,cost:10000,profit:40000}]);
    const tables = loadRegistry().tables.filter(t=>["sales","sale_items"].includes(t.sqlServerTable))
      .map(t=>({...t, columns:t.columns.filter(c=>["id","store_id","sale_id"].includes(c.sqlServerColumn))}));
    const repo = new OperationsRepository(fixture.manager,{tables});
    async function readLines(batch) {
      const rows=[];
      const ids=Array.from({length:500},(_,i)=>i+1);
      for(let i=0;i<ids.length;i+=batch) {
        const options=guard.queryOptions({in:{column:"sale_id",values:ids.slice(i,i+batch)},orderBy:{column:"id",ascending:true},limit:2000,offset:0});
        const page=await repo.query("A","sale_items",options);
        rows.push(...page.rows);
      }
      return rows;
    }
    const original=await readLines(50);
    assert.equal(original.length,500);
    const times={50:[],500:[]};
    for(let i=0;i<7;i++) for(const batch of i%2?[500,50]:[50,500]){
      const start=performance.now();
      const rows=await readLines(batch);
      times[batch].push(performance.now()-start);
      assert.deepEqual(rows,original);
    }
    console.log("PASS dates, refund, scope, costs and hourly totals. Median ms per 500 bills by group size",
      Object.fromEntries(Object.entries(times).map(([n,t])=>[n,t.sort((a,b)=>a-b)[3].toFixed(1)])));
  } finally { await fixture.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
