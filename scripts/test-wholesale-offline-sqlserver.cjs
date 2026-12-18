// Opt-in integration with two disposable LocalDB instances and in-memory PostgreSQL.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createPublicKey, verify, randomUUID } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");
const { prepareFixture } = require("./lib/wholesale-fixture.cjs");
const { createLocal, createAuthorKeys } = require("./lib/shift-protocol-integration-fixture.cjs");
const { ChangeReader } = require("../electron/sync/change-reader.cjs");
const { PushWorker } = require("../electron/sync/push-worker.cjs");
const { createWholesaleRuntime } = require("../electron/sync/wholesale-runtime.cjs");
const { ShiftAuthorAuthority } = require("../electron/shift-authority.cjs");

async function main() {
  assert.deepEqual(process.argv.slice(2), ["--run"]);
  const db = new PGlite(),
    admin = randomUUID(),
    item = randomUUID(),
    tills = [];
  const extraTables = ["products", "bookings", "app_users", "stock_delta_applied", "item_activity_logs"];
  const migration = readFileSync("database/sqlserver/prepared/wholesale-till-reservations.sql", "utf8");
  const fleet = [2, 1].map(() => ({ id: randomUUID(), installation: randomUUID(), version: "pilot" }));
  try {
    await prepareFixture(db, { admin, item, shipmentId: randomUUID(), second: randomUUID() });
    for (const { id, installation } of fleet)
      await db.query(
        "insert into terminal_tokens values ($1,'A','pc','used',$2,now(),now(),null,null,'pilot',now())",
        [id, installation],
      );
    for (const quantity of [2, 1]) {
      const local = await createLocal("A", { extraTables });
      const { id: terminalId, installation } = fleet[tills.length],
        grantId = randomUUID();
      const fixture = {
        local,
        keys: createAuthorKeys(),
        grantId,
        quantity,
        level: "admin",
        lost: true,
        interrupt: false,
      };
      tills.push(fixture);
      const { manager, registry, insert } = local;
      await manager.pool.request().batch(migration);
      await manager.pool.request().batch(migration);
      await insert("app_users", { id: admin, role: "admin", full_name: "Operator", is_active: true });
      await insert("products", {
        id: item,
        name: "Racket",
        stock_by_store: '{"A":5,"B":7}',
        stock_quantity: 12,
        is_archived: false,
        row_version: 1,
      });
      const projectOrigin = "https://wholesale-fixture.supabase.co";
      const binding = { projectOrigin, terminalId, authorId: admin };
      const { keyId, publicKey } = fixture.keys.keys.prepare(binding);
      assert.throws(() => fixture.keys.keys.signWholesaleIssue(binding, keyId, {}), {
        code: "ESYNC_SHIFT_AUTHOR_ENROLLMENT_PENDING",
      });
      fixture.keys.keys.markEnrolled(binding, { keyId, publicKey });
      const databaseGuid = (
        await manager.pool
          .request()
          .query(
            "SELECT LOWER(CONVERT(nvarchar(36),database_guid)) id FROM sys.database_recovery_status WHERE database_id=DB_ID()",
          )
      ).recordset[0].id;
      const config = JSON.stringify({ projectOrigin, terminalId, installation, branchId: "A", databaseGuid });
      const terminal = () => ({
        tokenId: terminalId,
        deviceUse: "operations",
        locationId: "A",
        deviceBindingProof: "fixture",
      });
      const session = {
        identity: () => ({
          source: "pos",
          level: fixture.level,
          authorId: admin,
          branchId: "A",
          canonicalSubject: "demo",
          subject: "demo",
        }),
        epoch: () => 1,
        hasPermission: () => true,
      };
      const cloud = {
        request: async ({ sqlServerWholesale: { action, authorId, envelope } }) => {
          assert.equal(authorId, admin);
          assert.equal(envelope.keyId, keyId);
          const message = JSON.stringify([
            "pos.wholesale." + action + ".v1",
            projectOrigin,
            terminalId,
            admin,
            keyId,
            envelope.bytes,
          ]);
          assert(
            verify(
              null,
              Buffer.from(message),
              createPublicKey({ type: "spki", format: "der", key: Buffer.from(publicKey, "base64url") }),
              Buffer.from(envelope.signature, "base64url"),
            ),
          );
          const data = JSON.parse(envelope.bytes);
          const payload =
            action === "issue" ? { command: data.command, frozen: data.frozen } : { ...data, fleet };
          const reply = (
            await db.query("select public.pos_wholesale_till_v1($1,'A',$2,$3,$4) as answer", [
              admin,
              terminalId,
              installation,
              JSON.stringify(payload),
            ])
          ).rows[0].answer;
          if (fixture.lost && action === "issue") {
            fixture.lost = false;
            throw new Error("lost response");
          }
          if (fixture.drop === data.task && data.task) {
            fixture.drop = null;
            throw new Error("lost reservation response");
          }
          return { ok: true, ...reply };
        },
      };
      const setup = async () => {
        const keys = fixture.keys.reopen();
        const authority = new ShiftAuthorAuthority({
          keys,
          session,
          connectionManager: manager,
          terminal,
          project: () => projectOrigin,
          branch: () => "A",
        });
        await authority.prepare(authority.capture("ENROLL"));
        const history = new (require("../electron/db/stock-history.cjs").StockHistoryStore)(manager);
        const stockHistory = {
          begin: (...args) => history.begin(...args),
          finish: async (...args) => {
            const result = await history.finish(...args);
            if (fixture.interrupt) throw new Error("local save interrupted");
            return result;
          },
        };
        fixture.runtime = createWholesaleRuntime({
          config,
          manager,
          authority,
          keys,
          cloud,
          ready: () => true,
          stockHistory,
        });
      };
      await setup();
      const restart = async () => {
        await local.restart();
        await setup();
      };
      const reader = new ChangeReader(manager, registry);
      const version = await reader.currentVersion();
      const tracked = async (name) =>
        reader.changedIds(
          registry.tables.find((t) => t.cloudTable === name),
          version,
        );
      const worker = new PushWorker({
        reader,
        registry,
        cloud: { terminalId: () => terminalId },
        uploadWholesale: (...args) => fixture.runtime.upload(...args),
      });
      const handle = (value) => fixture.runtime.handle(value);
      const read = () => handle({ action: "read" });
      const check = () => handle({ action: "check" });
      const reserve = () =>
        handle({ action: "reserve", id: grantId, items: [{ productId: item, quantity }], count: quantity });
      fixture.level = "cashier";
      await assert.rejects(reserve(), { code: "PERMISSION_DENIED" });
      fixture.level = "admin";
      if (quantity === 2) {
        fixture.drop = "prepare";
        await assert.rejects(reserve(), /lost reservation/);
        await restart();
        assert.equal((await read()).plans[0].phase, "intent");
        await check();
        assert.equal((await read()).grants.length, 0);
      } else await reserve();
      Object.assign(fixture, { read, check, worker, handle, restart, tracked, reader });
    }
    await tills[0].check();
    tills[1].drop = "reserve";
    await assert.rejects(tills[1].check(), /lost reservation/);
    await tills[1].restart();
    await tills[1].check();
    const tables = ["products", "item_activity_logs", "stock_delta_applied"];
    for (const fixture of tills) {
      const {
        quantity,
        local: { manager },
        grantId,
        handle,
        read,
        restart,
        tracked,
        reader,
      } = fixture;
      const grant = (await read()).grants[0];
      assert.equal(grant.products[0].available, quantity);
      assert.equal(grant.id, grantId);
      assert.equal(
        (await manager.pool.request().query("SELECT CONVERT(int,held) held FROM dbo.wholesale_floors"))
          .recordset[0].held,
        3,
      );
      await assert.rejects(
        manager.pool.request().query('UPDATE dbo.products SET stock_by_store=N\'{"A":2,"B":7}\''),
        /reserved for wholesale/,
      );
      await assert.rejects(
        manager.pool
          .request()
          .input("lines", JSON.stringify([{ productId: item, qty: 3 }]))
          .query(
            "INSERT dbo.bookings(id,ref,lines,status,store_id) VALUES(NEWID(),N'test',@lines,N'active',N'A')",
          ),
        /reserved for wholesale/,
      );
      const issue = (command, id = grantId) => handle({ action: "issue", grantId: id, command });
      const release = () => handle({ action: "release", id: grantId });
      const command = {
        action: "issue",
        source: "A",
        mode: "wholesale",
        operationId: randomUUID(),
        customer: "Local test",
        address: "",
        description: "Route 004",
        entries: [{ productId: item, quantity, method: "discount", value: "50", retail: 1099 }],
        payment: { method: "cash", amount: 100, reference: "" },
      };
      const state = async () =>
        (
          await manager.pool.request().query(`
        SELECT (SELECT stock_quantity FROM dbo.products) AS stock,
        (SELECT count(*) FROM dbo.wholesale_documents) AS documents,
        (SELECT count(*) FROM dbo.sync_change_journal WHERE acknowledged_at IS NULL) AS pending,
        (SELECT count(*) FROM dbo.stock_delta_applied) AS movements,
        (SELECT units FROM dbo.wholesale_units) AS units`)
        ).recordset[0];
      await assert.rejects(issue(command, tills.find((t) => t.grantId !== grantId).grantId));
      fixture.interrupt = true;
      await assert.rejects(issue(command), /interrupted/);
      assert.deepEqual(await state(), { stock: 12, documents: 0, pending: 0, movements: 0, units: quantity });
      fixture.interrupt = false;
      const paper = await issue(command);
      assert.equal(paper.total, quantity * 550);
      await restart();
      assert.equal((await read()).documents[0].pending, true);
      assert.deepEqual(await issue(command), paper);
      await assert.rejects(release(), { code: "EWHOLESALE_PENDING" });
      await assert.rejects(issue({ ...command, customer: "changed" }), { code: "EIDEMPOTENCY" });
      await assert.rejects(issue({ ...command, operationId: randomUUID() }), /verified wholesale/);
      for (const name of tables) {
        const changes = await tracked(name);
        assert.equal(changes[0].wholesaleId, command.operationId);
        const untagged = changes.map((row) => ({ key: row.key }));
        assert.equal(await reader.wholesalePending(name, untagged), true);
        assert.equal((await reader.unacknowledged(name, [JSON.stringify(untagged[0].key)])).size, 1);
        await assert.rejects(reader.rows(name, untagged), { code: "EFINANCIAL_BUSINESS_PENDING" });
        await assert.rejects(reader.assertWholesaleCoverage("A", name, changes), {
          code: "EWHOLESALE_PENDING",
        });
      }
      Object.assign(fixture, { release, paper, state });
    }
    assert.notEqual(tills[0].paper.reference, tills[1].paper.reference);
    for (const { restart, worker, state, reader, tracked, quantity, release, read } of tills) {
      await assert.rejects(worker.pushAggregates("A", 100), /lost response/);
      assert.deepEqual(await state(), {
        stock: 12 - quantity,
        documents: 1,
        pending: 1,
        movements: 1,
        units: 0,
      });
      await restart();
      assert.equal(await worker.pushAggregates("A", 100), 1);
      assert.equal(await worker.pushAggregates("A", 100), 0);
      assert.deepEqual(await state(), {
        stock: 12 - quantity,
        documents: 1,
        pending: 0,
        movements: 1,
        units: 0,
      });
      await restart();
      assert.equal((await read()).documents[0].pending, false);
      await release();
      for (const name of tables) await reader.assertWholesaleCoverage("A", name, await tracked(name));
    }
    for (const {
      check,
      local: { manager, registry }, read,
    } of tills) {
      await check();
      assert.equal((await read()).needsDownload,true);
      await assert.rejects(manager.pool.request().query("UPDATE dbo.products SET stock_by_store=N'{}'"),/Synchronize the closed/);
      const cloud = new (require("../electron/sync/cloud-client.cjs").CloudClient)({configStore:{},terminalStore:{},connectionManager:manager});
      const products=registry.tables.find(t=>t.cloudTable==="products");
      const tx = new (manager.sql().Transaction)(manager.pool);
      await tx.begin(manager.sql().ISOLATION_LEVEL.SERIALIZABLE);
      try {
        await cloud.applyLocalBatch(tx,products,{branchId:"A",tombstones:[],rows:[{row_data:{
          id:item,stock_by_store:{A:2,B:7},stock_quantity:9,row_version:10,
        }}]});
        await tx.commit();
      } catch (error) {await tx.rollback().catch(()=>{});throw error;}
      await check();
      assert.equal((await read()).needsDownload,false);
      assert.equal(
        (await manager.pool.request().query("SELECT * FROM dbo.wholesale_floors")).recordset.length,
        0,
      );
    }
    assert.deepEqual(
      (
        await db.query(`select stock_by_store as stock,
      (select count(*)::int from pos_wholesale.invoices) as docs,
      (select sum(amount)::int from pos_wholesale.collections) as collected,
      (select sum(due)::int from pos_wholesale.balances) as outstanding from products`)
      ).rows,
      [{ stock: { A: 2, B: 7 }, docs: 2, collected: 200, outstanding: 1450 }],
    );
    // Exercise the optional ledger in a disposable SQL database. A pending
    // history record is independent from the invoice acceptance receipt.
    await db.exec("UPDATE bookings SET status='closed'");
    const first = tills[0],
      ledger = first.local.manager.pool;
    await ledger
      .request()
      .batch(readFileSync("database/sqlserver/prepared/031_stock_history_effective_ledger.sql", "utf8"));
    await first.restart();
    const id = randomUUID();
    await first.handle({ action: "reserve", id, count: 1, items: [{ productId: item, quantity: 1 }] });
    await tills[1].check();
    await first.check();
    const operationId = randomUUID();
    await first.handle({
      action: "issue",
      grantId: id,
      command: {
        action: "issue",
        source: "A",
        mode: "wholesale",
        operationId,
        customer: "Local ledger case",
        address: "",
        description: "",
        entries: [{ productId: item, quantity: 1, method: "price", value: "2.15", retail: 1099 }],
      },
    });
    const rows = await first.local.manager.pool
      .request()
      .input("op", operationId)
      .query(
        "SELECT quantity_delta,store_id,ingested_cursor FROM dbo.stock_history_movements WHERE operation_id=@op",
      );
    assert.deepEqual(
      rows.recordset.map((row) => [row.quantity_delta, row.store_id, row.ingested_cursor]),
      [[-1, "A", null]],
    );
    console.log(
      "Two disposable Windows tills passed stock limits, rollback, restart, upload replay, receipt and balance checks.",
    );
  } finally {
    for (const { local, keys } of tills) {
      keys?.close();
      await local.close();
    }
    await db.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
