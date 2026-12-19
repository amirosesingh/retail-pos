"use strict";

// One unavailable reader must not erase the other diagnostics. Keep the view
// read-only: listing a conflict is not an acknowledgement of the operation.
async function databaseIssues({ diagnostics, jobs, reader, manager, branchId, current }) {
  const unavailable = [];
  async function read(name, fn) {
    try { return await fn(); }
    catch { unavailable.push(name); return []; }
  }
  const databaseErrors = await read("connection errors", () => diagnostics.databaseErrors(100));
  const pool = manager.pool;
  const changed = () => manager.pool !== pool || !current();
  const stale = { unavailable: ["errors for the current connection"] };
  if (changed()) return stale;
  if (!pool || !manager.isConnected()) return {databaseErrors, unavailable};
  const failures = await read("recovery jobs", () => jobs.failures());
  if (changed()) return stale;
  const businessBatches = branchId ? await read("failed uploads", () => reader.failedAggregates(branchId)) : [];
  if (changed()) return stale;
  const conflictRows = branchId ? await read("conflicts", async () => {
    const result = await pool.request().input("branch",branchId).query(`
      SELECT TOP (100) conflict_id,entity_type,entity_id,reason,local_version,remote_version,created_at,
        COUNT_BIG(*) OVER() AS total
      FROM dbo.sync_conflicts
      WHERE status='unresolved' AND branch_id IN (@branch,N'global')
      ORDER BY created_at,conflict_id;`);
    return result.recordset;
  }) : [];
  if (changed()) return stale;
  return {databaseErrors, failures:failures.filter(row=>!row.branch_id || row.branch_id===branchId || row.branch_id==="global"),
    businessBatches, conflictRows, conflicts:Number(conflictRows[0]?.total??0), unavailable};
}
module.exports = { databaseIssues };
