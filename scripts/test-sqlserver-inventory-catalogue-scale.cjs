const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const sql = require("mssql/msnodesqlv8");
const { OperationsRepository } = require("../electron/db/repositories/operations.cjs");

const suffix = randomUUID().replaceAll("-", "");
const instance = "CodexCatalogueTotals_" + suffix;
const database = "CatalogueTotalsFixture_" + suffix;
const localDb = process.env.RETAIL_TEST_SQLLOCALDB_EXE ||
  "C:/Program Files/Microsoft SQL Server/170/Tools/Binn/SqlLocalDB.exe";

function control(...args) {
  const out = execFileSync(localDb, args, { windowsHide: true, timeout: 30_000 });
  return out.toString(out.includes(0) ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

const registry = { tables: [
  ["products", { id: "uuid", owner_store_id: "text", stock_by_store: "jsonb", deleted_at: "timestamptz" }],
  ["stores", { id: "text", group_id: "text", private_catalogue: "boolean" }],
].map(([name, columns]) => ({
  sqlServerTable: name, cloudTable: name, scope: "branch",
  columns: Object.entries(columns).map(([column, cloudType]) =>
    ({ sqlServerColumn: column, cloudColumn: column, cloudType, primaryKey: column === "id" })),
})) };

async function main() {
  let created = false, started = false, admin, fixture;
  try {
    control("create", instance, "-s");
    started = true;
    const pipe = control("info", instance).match(/np:\\\\\.\\pipe\\LOCALDB#[A-Fa-f0-9]+\\tsql\\query/)?.[0];
    assert(pipe, "expected the pipe of the disposable LocalDB instance");
    const connect = async name => {
      assert(name === "master" || name === database);
      return new sql.ConnectionPool({
        connectionString: "Driver={ODBC Driver 18 for SQL Server};Server=" + pipe + ";Database=" + name +
          ";Trusted_Connection=Yes;Encrypt=No;TrustServerCertificate=Yes;",
        requestTimeout: 60_000, pool: { min: 0, max: 2 },
      }).connect();
    };
    admin = await connect("master");
    await admin.request().batch("CREATE DATABASE [" + database + "];");
    created = true;
    fixture = await connect(database);
    await fixture.request().batch(`
      CREATE TABLE dbo.stores(id nvarchar(64) PRIMARY KEY,group_id nvarchar(64),private_catalogue bit);
      INSERT dbo.stores VALUES(N'A',N'cluster-a',1),(N'Warehouse',N'cluster-a',1),(N'B',N'cluster-b',1),(N'New',N'new',1);
      CREATE TABLE dbo.products(id uniqueidentifier PRIMARY KEY,owner_store_id nvarchar(64),stock_by_store nvarchar(max),deleted_at datetime2);
      INSERT dbo.products VALUES (NEWID(),N'B',N'{"B":2}',NULL),
        (NEWID(),N'A',N'{"A":3}',sysutcdatetime()),(NEWID(),NULL,N'{"Warehouse":0}',NULL);
    `);
    const repo = new OperationsRepository({ pool: fixture, sql: () => sql }, registry);
    let prior = 0;
    for (const count of [2_300, 100_000, 200_000, 500_000, 1_000_000]) {
      await fixture.request().input("from", prior + 1).input("to", count).query(`
        INSERT dbo.products(id,owner_store_id,stock_by_store)
        SELECT CONVERT(uniqueidentifier,CONVERT(binary(16),value)),
          CASE WHEN value%4=0 THEN N'Warehouse' ELSE N'A' END,
          CASE WHEN value%2=0 THEN N'{"A":1}' ELSE N'{}' END
        FROM GENERATE_SERIES(CONVERT(int,@from),CONVERT(int,@to));
      `);
      const startedAt = performance.now();
      assert.deepEqual(await repo.inventoryCatalogueTotals("A"),
        { branchId: "A", total: count, active: count / 2, archived: count / 2 });
      console.log(count.toLocaleString("en-US") + " exact SQL Server products in " +
        Math.round(performance.now() - startedAt) + " ms");
      const probeStarted = performance.now();
      if (count > 500_000) {
        await assert.rejects(repo.checkCatalogueCapacity("A"), { code: "ESNAPSHOT_LIMIT" });
      } else {
        await repo.checkCatalogueCapacity("A");
      }
      console.log("Workspace size check in " + Math.round(performance.now() - probeStarted) + " ms");
      prior = count;
    }
    assert.deepEqual(await repo.inventoryCatalogueTotals("Warehouse"),
      { branchId: "Warehouse", total: 1_000_000, active: 0, archived: 1_000_000 });
    assert.deepEqual(await repo.inventoryCatalogueTotals("B"), { branchId: "B", total: 1, active: 1, archived: 0 });
    assert.deepEqual(await repo.inventoryCatalogueTotals("New"), { branchId: "New", total: 0, active: 0, archived: 0 });
    await assert.rejects(repo.snapshot("A"), { code: "ESNAPSHOT_LIMIT", table: "products" });
    await repo.checkCatalogueCapacity("B");
    await repo.checkCatalogueCapacity("New");
    await assert.rejects(repo.checkCatalogueCapacity("Unknown"), /catalogue location/);
  } finally {
    await fixture?.close().catch(() => undefined);
    if (created) await admin.request().batch("ALTER DATABASE [" + database + "] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [" + database + "];");
    await admin?.close().catch(() => undefined);
    if (started) {
      try { control("stop", instance, "-k"); } finally { control("delete", instance); }
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
