"use strict";
// Retry scheduling only. A delay cannot produce a verified result or advance
// a checkpoint. Manual actions, changed local data and new scopes recheck now.
const { AsyncLocalStorage } = require("node:async_hooks");
const automatic = new AsyncLocalStorage();
const reviews = new WeakMap();
const RETRY_MS = 5 * 60_000;

function inBackground(work) { return automatic.run(true, work); }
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
module.exports = { inBackground, reviewDelay };
