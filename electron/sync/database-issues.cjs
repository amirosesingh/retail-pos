"use strict";

// One unavailable reader must not erase the other diagnostics. Keep the view
// read-only: listing a conflict is not an acknowledgement of the operation.
async function databaseIssues({ diagnostics, jobs, reader, manager, branchId, current, mirror }) {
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
  // Report queue references only. No audit contents, signed evidence or
  // record payloads are exposed through the synchronization status channel.
  const hold=mirror?.();
  let waiting;
  if(branchId && hold?.branchId===branchId && hold.code==="ELOCAL_UPLOAD_PENDING" && hold.table){
    const entries=await read("saved changes",async()=>{
      const owners=require("./expiry-plan.cjs").groupFor(hold.table);
      const request=pool.request().input("branch",branchId);
      if(owners)request.input("owners",JSON.stringify(owners));
      else request.input("entity",hold.table);
      const result=await request.query(`
        SELECT TOP (100) CONVERT(varchar(20),change_id) AS reference,created_at,
          CASE WHEN aggregate_id IS NULL THEN 'unassigned'
               WHEN last_error IS NOT NULL THEN 'failed' ELSE 'queued' END AS kind
        FROM dbo.sync_change_journal WHERE branch_id IN (@branch,N'global')
          AND ${owners?"entity_type IN (SELECT [value] FROM OPENJSON(@owners))":"entity_type=@entity"} AND acknowledged_at IS NULL
          ORDER BY CASE WHEN aggregate_id IS NULL THEN 0 WHEN last_error IS NOT NULL THEN 1 ELSE 2 END,change_id;`);
      return result.recordset;
    });
    if(changed())return stale;
    if(mirror()===hold)waiting={branchId,table:hold.table,entries};
  }
  return {databaseErrors, failures:failures.filter(row=>!row.branch_id || row.branch_id===branchId || row.branch_id==="global"),
    businessBatches, conflictRows, conflicts:Number(conflictRows[0]?.total??0), unavailable,...(waiting?{waiting}:{})};
}
module.exports = { databaseIssues };
