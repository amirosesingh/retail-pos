"use strict";

// Run on Windows with SQL Server LocalDB. Only createLocal's temporary database is used.
const assert = require("node:assert/strict");
const { createLocal } = require("./lib/shift-protocol-integration-fixture.cjs");
const { readLocalApprovalHistory } = require("../electron/approval-history.cjs");

const shop = "aa411111-1111-4111-8111-111111111111";

async function checkPages(manager, level, count) {
  const session = {
    hasPosAuthority: () => true,
    epoch: () => 1,
    identity: () => ({ source: "pos", level, permissions: {}, canonicalSubject: "maya" }),
  };
  const seen = new Set();
  const bills = [];
  let cursor;
  for (let page = 0; page < Math.ceil(count / 25); page++) {
    const { rows } = await readLocalApprovalHistory({
      manager, session, branch: () => shop, trusted: true, options: { cursor },
    });
    assert.equal(rows.length, Math.min(25, count - page * 25));
    for (const row of rows) {
      assert.equal(row.store_id, shop);
      if (level !== "admin") assert.equal(row.authorized_by, "maya");
      assert.match(row.created_at, /^2026-12-12T08:00:00(?:\.\d{7})?Z$/);
      assert(!seen.has(row.id), "Repeated approval on a later page");
      seen.add(row.id);
      assert.equal(row.detail.extra, undefined);
      assert.equal(row.detail.requested_amount, 24.5);
      assert.equal(row.detail.approved_amount, 0);
      assert.equal(row.detail.value_unit, "percent");
      assert.equal(row.detail.requested_by_name, "QA staff");
      assert.equal(row.detail.note, "Reviewed");
      bills.push(row.detail.ticket_reference);
    }
    const last = rows.at(-1);
    cursor = { column: "created_at", value: last.created_at, id: last.id };
  }
  const end = await readLocalApprovalHistory({
    manager, session, branch: () => shop, trusted: true, options: { cursor },
  });
  assert.equal(end.rows.length, 0);
  assert.deepEqual(bills.sort(), Array.from({ length: count }, (_, i) => "DS-" + (i + 1)).sort());
  console.log(level, count, "approved bills verified");
}

async function main() {
  assert.deepEqual(process.argv.slice(2), ["--run"], "Pass --run to create a disposable LocalDB fixture");
  const local = await createLocal(shop, { extraTables: ["authorization_log"] });
  try {
    // Include tied instants across page boundaries, fractional seconds and a non-UTC offset.
    // The last six rows are rejected or belong to another shop.
    await local.manager.pool.request().input("shop", shop).batch(`
      WITH numbers AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM numbers WHERE n<67)
      INSERT dbo.authorization_log(id,action_key,mode_used,authorized_by,store_id,outcome,detail,created_at)
      SELECT NEWID(), 'refund', 'request', CASE WHEN n<=55 THEN 'maya' ELSE 'other' END,
        CASE WHEN n<63 THEN @shop ELSE N'elsewhere' END,
        CASE WHEN n=62 THEN 'rejected' ELSE 'approved' END,
        N'{"bill_no":"DS-' + CONVERT(nvarchar(3),n) + '","extra":"private","requested_amount":24.5,"approved_amount":0,"value_unit":"percent","requested_by_name":"QA staff","note":"Reviewed"}',
        DATEADD(nanosecond, 100*(n/5), CAST('2026-12-12T16:00:00.0000000+08:00' AS datetimeoffset(7)))
      FROM numbers;
    `);
    await checkPages(local.manager, "supervisor", 55);
    await checkPages(local.manager, "admin", 61);
  } finally {
    await local.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
