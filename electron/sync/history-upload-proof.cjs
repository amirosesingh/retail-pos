"use strict";
// Operations tills only. Membership repair keeps its own cursor. This second
// pass proves every immutable fact before moving an expired upload position.
// No network requests inside a local transaction, no journal acknowledgements.
const { createHash } = require("node:crypto");
const { decode } = require("./history-index-recovery.cjs");
const { MAX_ROWS, normalizeIndex, normalizeRows } = require("./history-index-protocol.cjs");
const { assertHistoryRows } = require("./history-read-scope.cjs");
const { exactRows, parseExactJson, projection } = require("./shift-recovery-exact.mjs");
const { recordId } = require("./uuid-fields.cjs");

const TABLE = "change_history";
const KEY = "history-upload-proof-v1";
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function review(message) {
  throw Object.assign(new Error(message), { code: "EHISTORY_UPLOAD_REVIEW", table: TABLE });
}
function matches(table, local, central) {
  // Wrapping JSON distinguishes the JSON literal null from a SQL NULL.
  const json = value => value === null ? null : "[" + value + "]";
  const parse = value => value === null ? null : parseExactJson(json(value), {maxBytes: 6*1024*1024, maxDepth: 130});
  return exactRows(table,
    local.map(r => ({...r, old_value: json(r.old_value), new_value: json(r.new_value)})),
    central.map(r => ({...r, revision: parseExactJson(r.revision),
      old_value: parse(r.old_value_json), new_value: parse(r.new_value_json)})));
}
function position(saved, identity, min, current, total) {
  const start = { after: null, count: 0, floor: current };
  if (!saved?.committed_cursor) return start;
  let p;
  try { p = JSON.parse(saved.committed_cursor); } catch { return start; }
  if (!p || p.source !== identity || !uuid.test(p.after) || !Number.isSafeInteger(p.count) ||
      p.count < 1 || p.count >= total || !Number.isSafeInteger(p.floor) || p.floor < min ||
      p.floor > current || String(saved.change_tracking_version) !== String(p.floor) ||
      p.digest !== hash([p.source,p.after,p.count,p.floor])) return start;
  return p;
}
const samePosition = (a,b) => a?.organization_id === b?.organization_id &&
  a?.branch_id === b?.branch_id && String(a?.change_tracking_version) === String(b?.change_tracking_version) &&
  a?.committed_cursor === b?.committed_cursor;

async function bounds(store, tx) {
  const { recordset } = await store.request(tx).query(`
    SELECT CHANGE_TRACKING_CURRENT_VERSION() AS high,
      CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(N'dbo.change_history')) AS low,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.sync_change_journal ${tx ? "WITH (UPDLOCK,HOLDLOCK)" : ""}
        WHERE entity_type=N'change_history' AND acknowledged_at IS NULL) THEN 1 ELSE 0 END AS pending;`);
  const row = recordset[0], low = Number(row?.low), high = Number(row?.high);
  if (row?.low == null || !Number.isSafeInteger(low) || !Number.isSafeInteger(high) || high < low)
    review("The local history tracking range cannot be verified.");
  if (Number(row.pending) !== 0) review("Pending history uploads must be confirmed first.");
  return { low, high };
}

async function proveHistoryUpload(lifecycle, branch, onActivity) {
  const { historyIndexRecovery: index, checkpoints, syncCoordinator, cloud, registry } = lifecycle;
  const current = await index.current(branch);
  if (!current || current.job.status !== "completed") return {pending:true};
  const {scope,job} = current, done = decode(job,scope), store = index.store;
  if (scope.readScope.mode !== "operations" || done.s !== "done") review("History requires branch verification.");
  const authority = cloud.requestContext(true);
  function check() {
    index.assert(scope);
    const now = cloud.requestContext(true);
    if (now.pool !== scope.pool || now.fingerprint !== authority.fingerprint ||
        authority.pool !== scope.pool || !/^[0-9a-f]{64}$/.test(now.fingerprint))
      throw Object.assign(Error("History verification context changed."), {code:"ESYNC_REQUEST_CONTEXT_CHANGED",table:TABLE});
    if (syncCoordinator.paused || lifecycle.jobManager.paused)
      throw Object.assign(Error("History verification paused."), {code:"ESYNC_PAUSED",table:TABLE});
  }
  check();
  const original = await checkpoints.get(branch,TABLE,"push");
  const previous = Number(original?.change_tracking_version);
  const {low,high} = await bounds(store);
  if (original?.organization_id !== "default" || recordId(original.branch_id) !== scope.branchId ||
      !Number.isSafeInteger(previous) || previous <= 0 || previous > high)
    review("The retained history position needs verification.");
  if (previous >= low) return {completed:true}; // Next regular upload confirms the hold.
  const table = registry.tables.find(t => t.cloudTable===TABLE && t.sqlServerTable===TABLE);
  if (!table || table.columns.length !== 15 || !Number.isSafeInteger(Number(done.n)))
    review("The history schema or range needs review.");
  const source = hash([scope.hash,scope.branchId,scope.terminalId,authority.fingerprint,previous,done.u,done.n,done.m]);
  const saved = await checkpoints.get(branch,KEY,"recover");
  const pos = position(saved, source, low, high, Number(done.n));
  const expected = {organizationId:scope.organizationId,branchId:scope.branchId,
    terminalId:scope.terminalId,historyScope:scope.historyScope,keepCommerce:done.m};
  check();
  // Only IDs from the authorized server index are ever sent to the row reader.
  const request = pos.after ? {...expected,action:"page",afterId:pos.after,upperId:done.u}
    : {...expected,action:"begin"};
  const page = normalizeIndex(await cloud.historyIndex(request), expected, request);
  check();
  if (page.upper_id !== done.u) return {pending:true, refreshIndex:true};
  const ids = page.ids.slice(0,MAX_ROWS);
  const rows = ids.length ? normalizeRows(await cloud.historyMissingRows({...expected,ids}),expected,ids).rows : [];
  check();
  assertHistoryRows(rows,scope.readScope);
  const count = pos.count + rows.length;
  const last = page.complete && rows.length === page.ids.length;
  if (count > Number(done.n) || last !== (count === Number(done.n))) return {pending:true,refreshIndex:true};
  if (last) {
    const finish = {...expected,action:"finish",upperId:done.u};
    const end = normalizeIndex(await cloud.historyIndex(finish),expected,finish);
    check();
    if (end.range_count !== done.n) return {pending:true,refreshIndex:true};
  }
  await store.transaction(async tx => {
    const adapter = {request:()=>store.request(tx)};
    check();
    await index.check(scope,tx);
    const locked = await lifecycle.jobRepository.get(job.job_id,tx);
    if (locked?.status !== "completed" || locked.last_committed_cursor !== job.last_committed_cursor ||
        decode(locked,scope).s !== "done" ||
        !samePosition(original,await checkpoints.get(branch,TABLE,"push",adapter)) ||
        !samePosition(saved,await checkpoints.get(branch,KEY,"recover",adapter)))
      review("The history job or saved position changed during verification.");
    const limits = await bounds(store,tx);
    if (limits.low > pos.floor || limits.high < pos.floor || limits.low <= previous)
      review("Local tracking changed during verification.");
    if (rows.length) {
      const local = await store.request(tx).input("ids",JSON.stringify(rows.map(r=>r.id))).query(
        `SELECT ${projection(table)} FROM dbo.change_history source WITH (UPDLOCK,HOLDLOCK)
         INNER JOIN OPENJSON(@ids) names ON source.id=CONVERT(uniqueidentifier,names.[value]);`);
      if (!matches(table,local.recordset,rows))
        review("A retained history record differs from its central copy. Both copies are preserved.");
    }
    if (last) {
      // Include unscoped/foreign retained rows in this count. A partial branch
      // view must never advance over unexplained local work or a deletion.
      const result = await store.request(tx).input("floor",String(pos.floor)).query(`
        DECLARE @v bigint=CONVERT(bigint,@floor);
        SELECT COUNT_BIG(*) AS total FROM dbo.change_history WITH (UPDLOCK,HOLDLOCK);
        SELECT TOP (1) 1 AS changed FROM CHANGETABLE(CHANGES dbo.change_history,@v) AS changes;`);
      if (String(result.recordsets[0][0].total) !== done.n)
        review("Extra retained history needs verification. No records were removed.");
      if (result.recordsets[1].length) {
        await checkpoints.save(branch,KEY,"recover",{committed_cursor:"",change_tracking_version:limits.high},adapter);
        return;
      }
      check();
      await checkpoints.advanceRecovery(branch,TABLE,String(pos.floor),adapter);
    } else {
      const after = rows.at(-1).id, floor = pos.floor;
      await checkpoints.save(branch,KEY,"recover",{change_tracking_version:floor,
        committed_cursor:JSON.stringify({source,after,count,floor,digest:hash([source,after,count,floor])})},adapter);
    }
    check();
  });
  check();
  onActivity({phase:"checking",table:TABLE,processedRows:count});
  if (last && String((await checkpoints.get(branch,TABLE,"push"))?.change_tracking_version) === String(pos.floor))
    return {completed:true, historyUploadVerified:true};
  return {pending:true};
}
module.exports={proveHistoryUpload};
