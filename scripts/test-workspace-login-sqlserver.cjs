// Opt-in, disposable SQL Server only. No operator connection or saved profile.
const assert = require("node:assert/strict");
const { createOwnedUpgradeFixture } = require("./lib/owned-upgrade-fixture.cjs");
const { OperationsRepository } = require("../electron/db/repositories/operations.cjs");
const { loadRegistry } = require("../electron/db/schema-registry.cjs");

async function main() {
  assert.deepEqual(process.argv.slice(2), ["--run"]);
  const fixture = await createOwnedUpgradeFixture();
  try {
    await fixture.pool.request().batch(`
      CREATE TABLE dbo.pos_settings(id int PRIMARY KEY, company_name nvarchar(40));
      CREATE TABLE dbo.stores(id nvarchar(20) PRIMARY KEY,group_id nvarchar(20));
      CREATE TABLE dbo.shifts(id int PRIMARY KEY,store_id nvarchar(20));
      CREATE TABLE dbo.settings_scoped([scope] nvarchar(20),scope_id nvarchar(20),[key] nvarchar(100),[value] nvarchar(max));
      INSERT dbo.stores VALUES ('A','one'),('B','two');
      INSERT dbo.pos_settings VALUES(1,'Test Shop');
      INSERT dbo.shifts VALUES(1,'A'),(2,'B');
      INSERT dbo.settings_scoped VALUES
        ('GLOBAL','','pos_field:receipt','{"receipt":true}'),
        ('branch','A','pos_field:receipt','{}'),
        ('branch','A','clearance_campaigns_v1','{"id":"A"}'),
        ('cluster','one','clearance_campaigns_up_to_v1','{"id":"one"}'),
        ('terminal','till','clearance_campaigns_item_limits_v1','{"id":"till"}'),
        ('branch','B','clearance_campaigns_v1','{}'),
        ('cluster','two','clearance_campaigns_up_to_v1','{}'),
        ('terminal','other','clearance_campaigns_item_limits_v1','{}');`);
    const tables = loadRegistry().tables.filter(t => ["shifts","settings_scoped","pos_settings"].includes(t.sqlServerTable));
    assert.equal(tables.length, 3);
    const repo = new OperationsRepository(fixture.manager, {tables});
    const data = await repo.snapshot("A","till");
    assert.equal(data.settings.company_name, "Test Shop");
    assert.deepEqual(data.shifts, [{ id: 1, store_id: "A" }]);
    assert.deepEqual(data.settingFields.map(r => r.scope), ["GLOBAL"]);
    assert.deepEqual(data.clearanceBuckets.map(r=>r.scope_id).sort(), ["A","one","till"]);
    assert.deepEqual((await repo.snapshot(null, null)).shifts, []);
    assert.deepEqual(await repo.snapshot("A","till",{salesOnly:true}), {ok:true});
    const subset = new OperationsRepository(fixture.manager, { tables: tables.filter(t=>t.sqlServerTable==="shifts") });
    assert.deepEqual((await subset.snapshot("B")).shifts, [{id:2, store_id:"B"}]);
    await fixture.pool.request().batch("DELETE FROM dbo.pos_settings; DELETE FROM dbo.settings_scoped;");
    const empty = await repo.snapshot("B");
    assert.equal(empty.settings, null);
    assert.deepEqual(empty.settingFields, []);
    assert.deepEqual(empty.clearanceBuckets, []);
    assert.equal(empty.shifts[0].store_id, "B");
    console.log("PASS grouped reads, empty sets, sales only, optional tables, branch, cluster and terminal boundaries");
  } finally { await fixture.close(); }
}
main().catch(error => {console.error(error);process.exitCode=1;});
