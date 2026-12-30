"use strict";
// Retry scheduling only. A delay cannot produce a verified result or advance
// a checkpoint. Manual actions, changed local data and new scopes recheck now.
const { AsyncLocalStorage } = require("node:async_hooks");
const automatic = new AsyncLocalStorage();
const reviews = new WeakMap();
const RETRY_MS = 5 * 60_000;

function inBackground(work) { return automatic.run(true, work); }
// The database-wide version changes even for an unrelated product edit.
// A short review delay may survive that edit only if audit tracking still
// covers the entire interval and reports no changed keys. Never reuse a
// proof, checkpoint or timer for a changed registration, manual retry or gap.
async function auditDelay(lifecycle,key,previous,baseline,check) {
  const pool=lifecycle.connectionManager.pool;
  const entry=reviews.get(pool)?.get("audit_logs");
  if(automatic.getStore()===true && entry && entry.key===key && entry.previous===previous &&
    entry.baseline<baseline && performance.now()<entry.until){
    check();
    const result=await pool.request().input("since",entry.baseline).query(`
      SELECT CASE WHEN CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(N'dbo.audit_logs'))<=@since
        AND NOT EXISTS (SELECT 1 FROM CHANGETABLE(CHANGES dbo.audit_logs,@since) AS changes)
        THEN 1 ELSE 0 END AS unchanged;`);
    check();
    if(result.recordset?.[0]?.unchanged===1 && reviews.get(pool)?.get("audit_logs")===entry &&
      performance.now()<entry.until)return {defer:true,fields:entry.fields};
  }
  return reviewDelay(lifecycle,"audit_logs",key,previous,baseline);
}
function reviewDelay(lifecycle, table, key, previous, baseline, now = () => performance.now()) {
  const pool = lifecycle.connectionManager.pool;
  let tables = reviews.get(pool);
  if (!tables) reviews.set(pool, tables = new Map());
  const entry = tables.get(table);
  const defer = automatic.getStore() === true && entry && entry.key === key &&
    previous === entry.previous && baseline === entry.baseline && now() < entry.until;
  if (!defer) tables.delete(table);
  return {
    defer: Boolean(defer),
    fields: defer ? entry.fields : [],
    remember(fields) {
      if (lifecycle.connectionManager.pool === pool) {
        tables.set(table, {key, previous, baseline, until: now()+RETRY_MS, fields:[...fields].slice(0,5)});
      }
    }
  };
}
module.exports = { inBackground, reviewDelay, auditDelay };
