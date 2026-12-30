"use strict";
const {createHash}=require("node:crypto");
const {refreshTable,applySnapshot}=require("../jobs/bootstrap.cjs");
const {inspectAuditPage}=require("./audit-proof.cjs");
const {MAX_PAGE_BYTES}=require("./page-policy.cjs");
const {reportActivity}=require("../db/startup-activity.cjs");
const {verifyTables}=require("./verifier.cjs");
const {assertLegacyApply}=require("./grouped-settings-handoff.cjs");
const {tagBootstrapDiagnostic}=require("../diagnostics.cjs");
const {isBranchLog}=require("./event-policy.cjs");
const {recordId}=require("./uuid-fields.cjs");
const pageScope=require("./recovery-page.cjs");

function hold(table,code,message) {
  throw Object.assign(new Error(message),{table:table.sqlServerTable,code});
}

// An expired CT interval cannot prove which side edited an existing key.
// Generic mirrors install missing keys only. Never interpret absence as a deletion or use the
// newer timestamp to decide between two versions. No network IO under locks.
async function missingRows(transaction,table,rows) {
  if (!rows.length) return rows;
  const keys=table.columns.filter(c=>c.primaryKey);
  if (!keys.length || rows.some(row=>keys.some(c=>row[c.cloudColumn]==null)))
    hold(table,"ESYNC_GAP_INCOMPLETE","A recovery row is missing its registered key.");
  const request=transaction.request();
  const matches=rows.map((row,i)=>{
    const where=keys.map((column,j)=>{
      const key="k"+i+"_"+j;
      request.input(key,row[column.cloudColumn]);
      return "saved.["+column.sqlServerColumn+"]=@"+key;
    });
    return "SELECT "+i+" AS ordinal WHERE EXISTS (SELECT 1 FROM dbo.["+table.sqlServerTable+
      "] saved WITH(UPDLOCK,HOLDLOCK) WHERE "+where.join(" AND ")+")";
  });
  const {recordset}=await request.query(matches.join(" UNION ALL "));
  const retained=new Set(recordset.map(item=>Number(item.ordinal)));
  return rows.filter((_,index)=>!retained.has(index));
}

async function recoverMirror(lifecycle,branchId,historyDays,table,onActivity,assertSource,stage,{emptyDrawer=false}={}) {
  const {connectionManager,cloud,reader,checkpoints,registry}=lifecycle;
  const name=table.sqlServerTable;
  const owners=JSON.stringify(require("./expiry-plan.cjs").groupFor(name)??[name]);
  const log=isBranchLog(name) && table.cloudTable===name;
  const audit=log && name==="audit_logs";
  // The hosted reader uses 7300 for all retained history. An older profile's
  // rolling cutoff cannot prove an expired position for older sales or stock.
  const snapshotDays=table.retentionClass==="historical" ? 7300 : historyDays;
  const identity=lifecycle.reconciliationIdentity(branchId,historyDays);
  const assertScope=cloud.captureSyncScope?.(branchId,{upload:true});
  const check=()=>{
    assertSource?.();
    assertScope?.();
    lifecycle.assertReconciliationIdentity(identity,branchId,historyDays);
    if(lifecycle.syncCoordinator.paused || lifecycle.jobManager?.paused)
      hold(table,"ESYNC_PAUSED","Recovery paused. Saved work is retained.");
  };
  // An ordinary push already ran. Avoid fetching a single snapshot page if
  // this table still has journal owners. This advisory read never authorizes
  // an apply or a checkpoint. The locked guards below remain mandatory.
  const inspectUploads=async()=>{
    const {recordset}=await connectionManager.pool.request().input("owners",owners).input("branch",branchId)
      .query(`SELECT COUNT_BIG(*) AS total,
          MAX(CASE WHEN NULLIF(LTRIM(RTRIM(branch_id)),N'') IS NULL THEN 1 ELSE 0 END) AS unscoped,
          MAX(CASE WHEN aggregate_id IS NULL THEN 1 ELSE 0 END) AS needs_review,
          MAX(CASE WHEN last_error IS NOT NULL THEN 1 ELSE 0 END) AS has_failure
        FROM dbo.sync_change_journal
        WHERE (branch_id IN (@branch,N'global') OR NULLIF(LTRIM(RTRIM(branch_id)),N'') IS NULL)
          AND entity_type IN (SELECT [value] FROM OPENJSON(@owners)) AND acknowledged_at IS NULL;`);
    check();
    // Only the displayed count is bounded. The highest-priority problem
    // anywhere in the scoped queue must survive a page of ordinary uploads.
    const summary=recordset[0], count=Number(summary?.total);
    if(count===0)return null;
    if(!Number.isSafeInteger(count)||count<0)hold(table,"ESYNC_CURSOR","The pending upload count could not be verified.");
    return {count:Math.min(100,count),more:count>100,
      ...(Number(summary.unscoped)===1?{unscoped:true}:{}),
      review:Number(summary.needs_review)===1,failed:Number(summary.has_failure)===1};
  };
  const version=await connectionManager.pool.request().query("SELECT CHANGE_TRACKING_CURRENT_VERSION() current_version;");
  const baseline=Number(version.recordset?.[0]?.current_version);
  if(!Number.isSafeInteger(baseline)||baseline<1)
    hold(table,"ESYNC_CT_UNAVAILABLE","Waiting for a valid SQL Server change history position.");
  check();
  const key="mirror/"+createHash("sha256").update(JSON.stringify([identity.scope,identity.registration,identity.profile,name,table.columns,
    log?"branch-log-v1":"branch-mirror-v2",snapshotDays])).digest("hex");
  const saved=await checkpoints.get(branchId,key,"recover");
  const original=await checkpoints.get(branchId,name,"push");
  const previous=String(original?.change_tracking_version??"");
  if(assertSource){
    const {recordset}=await connectionManager.pool.request().input("object","dbo."+name)
      .query("SELECT CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(@object)) AS minimum;");
    const minimum=Number(recordset?.[0]?.minimum);
    check();
    if(original?.organization_id!=="default" || !Number.isSafeInteger(minimum) || minimum>baseline ||
        !(Number(previous)>0 && Number(previous)<minimum))
      hold(table,"ESYNC_CURSOR","The expired position changed. Recovery will check this branch again.");
  }
  const start=Number(saved?.change_tracking_version);
  if (previous && (!/^\d+$/.test(previous) || !Number.isSafeInteger(Number(previous)) || Number(previous)>baseline))
    hold(table,"ESYNC_CURSOR","The saved upload position is outside the current database history.");
  // An empty cursor is saved in the same transaction as the last applied
  // page. It permits a fresh comparison first, never an acknowledgement.
  const finalAuditPage=log && name==="audit_logs" && saved?.organization_id==="default" &&
    saved.committed_cursor==="";
  const validStart=Number.isSafeInteger(start) && start>Number(previous) && start<=baseline;
  const resume=saved?.committed_cursor && validStart;
  let floor=baseline;
  let cursor=null;
  if(resume){
    const bounds=await connectionManager.pool.request().input("object","dbo."+name)
      .query("SELECT CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(@object)) AS minimum;");
    const minimum=bounds.recordset[0]?.minimum;
    if(minimum!=null&&Number(minimum)<=start){floor=start;cursor=saved.committed_cursor;}
  }
  const guard=async transaction=>{
    check();
    const locked=await checkpoints.get(branchId,name,"push",transaction);
    if(String(locked?.change_tracking_version??"")!==previous || Number(previous)>floor ||
        locked?.organization_id!==original?.organization_id)
      hold(table,"ESYNC_CURSOR","The saved upload position changed. Recovery will retry.");
    const result=await transaction.request().input("owners",owners).input("branch",branchId)
      .input("object","dbo."+name).query(`
        SELECT CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(@object)) AS minimum,
          CASE WHEN EXISTS(SELECT 1 FROM dbo.sync_change_journal WITH(UPDLOCK,HOLDLOCK)
            WHERE (branch_id IN (@branch,N'global') OR NULLIF(LTRIM(RTRIM(branch_id)),N'') IS NULL)
              AND entity_type IN (SELECT [value] FROM OPENJSON(@owners)) AND acknowledged_at IS NULL)
          THEN 1 ELSE 0 END AS pending;`);
    const status=result.recordset?.[0];
    if(status?.minimum==null||Number(status.minimum)>floor)
      hold(table,"ESYNC_CT_UNAVAILABLE","The retained history changed during recovery. Retrying from a fresh snapshot.");
    if(Number(status.pending)!==0)
      hold(table,"ELOCAL_UPLOAD_PENDING","Recovery is waiting for pending local changes to be confirmed.");
    check();
  };
  const publish = (state,missing,details={}) => {
    const coordinator=lifecycle.syncCoordinator;
    if (!coordinator.status || !coordinator.snapshot) return;
    coordinator.status.mirrorRecovery={branchId,table:name,state,missing,...details};
    coordinator.reportMirrorRecovery?.(coordinator.status.mirrorRecovery);
    coordinator.publish?.(coordinator.snapshot());
  };
  let missing=0,checkedRows=0,pages=0;
  const counters=phase=>reportActivity(onActivity,
    {phase,table:name,processedRows:missing,rows:checkedRows,pages,restored:missing});
  check();
  const seen=new Set(cursor?[cursor]:[]);
  let inserted;
  const activityFields=new Set();
  const progress={
    cursor, beforeDownload:check, beforeApply:guard,
    async selectMissing(transaction,registered,rows){
      if(log){
        const ids=new Set();
        for(const row of rows){
          const id=recordId(row?.id);
          if(typeof id!=="string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ||
              ids.has(id) || !branchId || recordId(row.store_id)!==recordId(branchId) ||
              (name==="activity_events" && row.branch_id!=null && recordId(row.branch_id)!==recordId(branchId)))
            hold(table,"ESYNC_LOG_SCOPE","Log recovery received an invalid record for this branch. The page was not saved.");
          ids.add(id);
        }
        if(name==="activity_events")return require("./activity-recovery.cjs").recoverActivityPage(transaction,registered,rows,branchId,activityFields,floor);
      }
      if(!log && (assertSource || assertScope))pageScope.assertIncoming(registered,rows,branchId);
      const missing=await missingRows(transaction,registered,rows);
      inserted=new Set(missing);
      if(!log && assertSource && assertScope)
        await require("./recovery-transitions.cjs").reconcilePage(transaction,registered,rows,inserted,branchId,activityFields,floor);
      return missing;
    },
    async afterApply(transaction,registered,rows){
      check();
      if(!log && (assertSource || assertScope))
        await pageScope.assertApplied(transaction,registry,registered,rows,branchId,cloud.terminalId?.(),inserted);
      check();
    },
    async save(transaction,page){
      check();
      const next=page.cursor;
      if(next!=null&&(typeof next!=="string"||!next.length||next.length>512||seen.has(next)))
        hold(table,"ESYNC_GAP_INCOMPLETE","Recovery received an invalid page position.");
      if(next)seen.add(next);
      await checkpoints.save(branchId,key,"recover",{committed_cursor:next??"",change_tracking_version:floor},transaction);
      check();
    },
    committed({completed,checked}){
      check();
      missing=completed;
      checkedRows+=checked;
      pages++;
      counters("applying");
      publish("recovering",missing);
    }
  };
  let preflight;
  try {
  preflight=await inspectUploads();
  if(emptyDrawer){
    if(name!=="drawer_events" || !assertSource || !assertScope || preflight)return null;
    // Read only the first scoped page outside SQL locks. Anything other
    // than an explicit empty response remains behind the shift dependency.
    const {batch}=await require("./page-policy.cjs").readPage(limit=>
      cloud.bootstrapPage({table:name,branchId,historyDays:snapshotDays,cursor:null,limit}),10,{table:name});
    check();
    if(!Array.isArray(batch?.rows) || batch.rows.length || batch.cursor!==null ||
        batch.continuation || batch.error || batch.ok===false)return null;
    const committed=await reader.serializableTransaction(async transaction=>{
      await guard(transaction);
      const result=await transaction.request().input("branch",branchId).query(
        "SELECT TOP (1) id FROM dbo.drawer_events WITH(UPDLOCK,HOLDLOCK) WHERE store_id=@branch OR store_id IS NULL;");
      if(result.recordset?.length!==0)return false;
      check();
      await checkpoints.advanceRecovery(branchId,name,floor,transaction);
      check();
      return true;
    });
    check();
    if(!committed)return null;
    publish("restored",0);
    return {table:name,completed:0,currentVersion:floor,verified:true};
  }
  if(preflight)hold(table,"ELOCAL_UPLOAD_PENDING","Recovery is waiting for pending local changes to be confirmed.");
  const delay=require("./mirror-retry.cjs");
  const retry=audit ? await delay.auditDelay(lifecycle,key,previous,baseline,check) :
    delay.reviewDelay(lifecycle,name,key,previous,baseline);
  if (retry.defer) {
    for (const field of retry.fields) activityFields.add(field);
    hold(table,"ESYNC_GAP_REVIEW","The unresolved comparison is waiting for recheck.");
  }
  publish("recovering",0);
  // Reuse the authorized proof pages to locate late arrivals by ID. Keep
  // at most one ordinary apply page. Larger gaps use resumable bootstrap.
  let late=[], retainedBytes=0;
  const compare=async()=>{
    counters("checking");
    let active=true;
    let proofPages=0;
    if(audit)activityFields.clear();
    try {
      const result=await verifyTables({connectionManager,registry,cloud,branchId,historyDays:snapshotDays,
        tableNames:[table.cloudTable],assertSource:check,maxPages:10000,maxRows:5000000,
        inspectRows:audit ? async (registered,rows)=>{
          if(!active)return;
          if(++proofPages%5===0 && await inspectUploads())
            hold(table,"ELOCAL_UPLOAD_PENDING","Waiting for audit upload confirmation.");
          const absent=await inspectAuditPage(identity.pool,branchId,registered,rows,check,activityFields);
          if(!active || !late || !absent.length)return;
          retainedBytes+=Buffer.byteLength(JSON.stringify(absent));
          if(late.length+absent.length>100 || retainedBytes>MAX_PAGE_BYTES)late=null;
          else late.push(...absent);
        } : undefined,
        onPage:name==="audit_logs" ? (rows,pages)=>{
          if(!active)return;
          check();
          reportActivity(onActivity,{phase:"checking",table:name,processedRows:missing,rows,pages,restored:missing});
        } : undefined});
      check();
      return result;
    } finally { active=false; }
  };
  let refreshed={completed:0}, report;
  // Unlike a partial download this proof starts at the beginning of both
  // histories. Use the version sampled before this new read, so a journal
  // upload verified in between passes is not sent again by change tracking.
  const download=async()=>{
    refreshed=await refreshTable({registry,reader,cloud,connectionManager,branchId,historyDays:snapshotDays,
      tableName:table.cloudTable,diagnosticOrigin:"gap_recovery",onActivity,progress,coordinator:lifecycle.syncCoordinator});
    check();
  };
  if(!finalAuditPage || !validStart)await download();
  report=await compare();
  if(audit && !report.verified && (!late || late.length)){
    if(late){
      const result=await reader.serializableTransaction(async transaction=>{
        await guard(transaction);
        const applied=await applySnapshot(cloud,transaction,table,late,reader,branchId,progress.selectMissing,connectionManager);
        check();
        return applied;
      });
      check();
      missing+=result.applied;
      refreshed.completed+=result.applied;
    }else{
      // A second complete pass must start at the first page, even if
      // the original pass resumed from a cursor.
      progress.cursor=null;
      seen.clear();
      await download();
    }
    late=null;
    report=await compare();
  }
  const requireMatch=()=>{
    if (!report.verified || report.tables.length!==1) {
      retry.remember(activityFields);
      hold(table,"ESYNC_GAP_REVIEW","Local and central records differ after recovery. Both versions are retained for review.");
    }
  };
  const commit=async transaction=>{
    await guard(transaction);
    // A write racing the comparison is pending work, not a user conflict.
    requireMatch();
    if(table.cloudTable==="pos_store_settings")await assertLegacyApply(transaction,branchId);
    await checkpoints.advanceRecovery(branchId,name,floor,transaction);
    check();
  };
  if(stage){
    // Classify holds before continuing with independent tables. Recheck the
    // journal and saved positions again inside the common commit transaction.
    await reader.serializableTransaction(async transaction=>{
      await guard(transaction);
      requireMatch();
    });
    check();
    stage({commit,publish:()=>publish("restored",missing)});
    return {table:name,completed:refreshed.completed,staged:true};
  }
  await reader.serializableTransaction(commit);
  check();
  publish("restored",missing);
  return {table:name,completed:refreshed.completed,currentVersion:floor,verified:true};
  } catch (error) {
    if(connectionManager.pool===identity.pool) {
      try {
        lifecycle.assertReconciliationIdentity(identity,branchId,historyDays);
        if(error.code==="ELOCAL_UPLOAD_PENDING"){
          const uploads=preflight ?? await inspectUploads();
          check();
          const title=name==="authorization_log"?"Approval history":name.replaceAll("_"," ");
          const problem=uploads?.review?"unassigned":uploads?.failed?"failed":null;
          if(problem)Object.defineProperty(error,"uploadProblem",{value:problem});
          error.message=title+" · "+(uploads?.review
            ? "Missing operation ID. The original upload must be verified. No records were replaced."
            : uploads?.failed ? "A saved upload failed. Check Database errors. Saved changes are protected."
            : "Waiting for upload confirmation. Recovery will retry automatically. Saved changes are protected.");
          tagBootstrapDiagnostic(error,{table:table.cloudTable,origin:"gap_recovery",phase:"local_apply"});
          // Audits can arrive between the journal drain and this preflight,
          // especially while checking other expired tables. Re-enter the same
          // uploader once. Its own backoff and receipt guards still apply.
          if((!preflight || name==="audit_logs") && uploads && !uploads.failed && !uploads.review)
            Object.defineProperty(error,"recheckMirror",{value:check});
          publish("waiting",missing,{code:error.code,message:error.message,uploads});
        }else{
          if(error.code==="ESYNC_PAUSED"){
            tagBootstrapDiagnostic(error,{table:table.cloudTable,origin:"gap_recovery",phase:"local_apply"});
            publish("paused",missing,{code:error.code});
          }else if(error.code==="ESYNC_GAP_REVIEW"){
            if(!pageScope.isRetainedHold(error)){
              const fields=activityFields.size?" Check "+[...activityFields].slice(0,5).map(field=>audit?field.replaceAll("_"," "):field).join(", ")+".":"";
              if(fields)require("./recovery-reason.cjs").note(error,fields.trim());
              error.message=name.replaceAll("_"," ")+" · Local and central records differ after recovery."+fields+" Both versions are retained for review.";
            }
            tagBootstrapDiagnostic(error,{table:table.cloudTable,origin:"gap_recovery",phase:"local_apply"});
          }
          if(error.code!=="ESYNC_PAUSED")publish(error.code==="ESYNC_GAP_REVIEW" ? "review":"waiting",missing,
            ["ESYNC_GAP_REVIEW","SYNC_BRANCH_FORBIDDEN"].includes(error.code)?{code:error.code,message:error.message}:{});
        }
      } catch { /* Never publish a result for a replaced connection. */ }
    }
    throw error;
  }
}
module.exports={recoverMirror,missingRows};
