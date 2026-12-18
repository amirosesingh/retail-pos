"use strict";
// Legacy metadata packages target the reviewed version 24 installer. The live
// installer is checked independently and is never used to rewrite those packages.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { installerSections } = require("../../electron/db/installer-source.cjs");
const { canonical, digest } = require("./existing-local-upgrade.cjs");

function reviewedCore24(current = installerSections()) {
  assert.equal(digest(canonical(current.schema)), "A316D387FE9EC087C3B7ED21B071FDF7886D764AE83DDA872820FBC94B59FC29",
    "Current installer schema changed");
  const addition = current.migrations.at(-1);
  assert.equal(addition?.name, "025_purchase_order_description.sql", "Current installer migration set changed");
  assert.equal(digest(canonical(addition.sql)), "876273ECBC7684B4A4B14BD97C5CC4AFF73E1D3A364F24EB877C6B508D30ABDD",
    "Current purchase description migration changed");

  // Recover the four unmodified batches from the signed-off Beta fresh SQL.
  // Its packaging uses separate SQL literals so no SQL ever needs executing.
  const original = fs.readFileSync(path.join(__dirname, "../../database/beta/retail-pos-local-beta-fresh.sql"), "utf8");
  assert.equal(digest(original), "89EE98CDAB9AAF4B19EE53EC6234F5A47EB201AB9B322BB0D996AFA63A728549",
    "Reviewed fresh installer changed");
  const core = original.slice(original.indexOf("EXEC sys.sp_executesql N'-- SECTION 1:"),
    original.indexOf("EXEC sys.sp_executesql N'IF NOT EXISTS (SELECT 1 FROM dbo.pos_schema_migrations WHERE version=2)"));
  const batches = Array.from(core.matchAll(/EXEC sys.sp_executesql N'((?:[^']|'')*)';/g),
    match => match[1].replaceAll("''", "'"));
  assert.equal(batches.length, 4);
  const [a, b, c, d] = batches;
  const schema = a + "\n\nGO\n\n" + b + "\n\nGO\n" + c + "\nGO\n\n\n" + d;
  // Callers verify this schema and every earlier migration against their
  // existing manifest. No transaction or migration payload is changed.
  return { schema, migrations: current.migrations.slice(0, -1) };
}
module.exports = { reviewedCore24 };
