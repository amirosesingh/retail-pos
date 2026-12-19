"use strict";
const {createHash}=require("node:crypto");
const {refreshTable}=require("../jobs/bootstrap.cjs");
const {verifyTables}=require("./verifier.cjs");
const {assertLegacyApply}=require("./grouped-settings-handoff.cjs");

function hold(table,code,message) {
  throw Object.assign(new Error(message),{table:table.sqlServerTable,code});
}

// An expired CT interval cannot prove which side edited an existing key.
// Install missing keys only. Never interpret absence as a deletion or use the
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

async function recoverMirror(lifecycle,branchId,historyDays,table,onActivity) {
  const {connectionManager,cloud,reader,checkpoints,registry}=lifecycle;
  const name=table.sqlServerTable;
  const identity=lifecycle.reconciliationIdentity(branchId,historyDays);
  const check=()=>{
    lifecycle.assertReconciliationIdentity(identity,branchId,historyDays);
    if(lifecycle.syncCoordinator.paused || lifecycle.jobManager?.paused)
      hold(table,"ESYNC_PAUSED","Recovery paused. Saved work is retained.");
  };
  const version=await connectionManager.pool.request().query("SELECT CHANGE_TRACKING_CURRENT_VERSION() current_version;");
  const baseline=Number(version.recordset?.[0]?.current_version);
  if(!Number.isSafeInteger(baseline)||baseline<1)
    hold(table,"ESYNC_CT_UNAVAILABLE","Waiting for a valid SQL Server change history position.");
  check();
  const key="mirror/"+createHash("sha256").update(JSON.stringify([identity.scope,identity.registration,identity.profile,name,table.columns])).digest("hex");
  const saved=await checkpoints.get(branchId,key,"recover");
  const original=await checkpoints.get(branchId,name,"push");
  const previous=String(original?.change_tracking_version??"");
  const start=Number(saved?.change_tracking_version);
  if (previous && (!/^\d+$/.test(previous) || !Number.isSafeInteger(Number(previous)) || Number(previous)>baseline))
    hold(table,"ESYNC_CURSOR","The saved upload position is outside the current database history.");
  const resume=saved?.committed_cursor && Number.isSafeInteger(start) && start>Number(previous) && start<=baseline;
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
    if(String(locked?.change_tracking_version??"")!==previous || Number(previous)>floor)
      hold(table,"ESYNC_CURSOR","The saved upload position changed. Recovery will retry.");
    const result=await transaction.request().input("entity",name).input("branch",branchId)
      .input("object","dbo."+name).query(`
        SELECT CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(@object)) AS minimum,
          CASE WHEN EXISTS(SELECT 1 FROM dbo.sync_change_journal WITH(UPDLOCK,HOLDLOCK)
            WHERE branch_id IN (@branch,N'global') AND entity_type=@entity AND acknowledged_at IS NULL)
          THEN 1 ELSE 0 END AS pending;`);
    const status=result.recordset?.[0];
    if(status?.minimum==null||Number(status.minimum)>floor)
      hold(table,"ESYNC_CT_UNAVAILABLE","The retained history changed during recovery. Retrying from a fresh snapshot.");
    if(Number(status.pending)!==0)
      hold(table,"ELOCAL_UPLOAD_PENDING","Recovery is waiting for pending local changes to be confirmed.");
    check();
  };
  const publish = (state,missing) => {
    const coordinator=lifecycle.syncCoordinator;
    if (!coordinator.status || !coordinator.snapshot) return;
    coordinator.status.mirrorRecovery={branchId,table:name,state,missing};
    coordinator.publish?.(coordinator.snapshot());
  };
  let missing=0;
  check();
  publish("recovering",0);
  const seen=new Set(cursor?[cursor]:[]);
  const progress={
    cursor, beforeDownload:check, beforeApply:guard, selectMissing:missingRows,
    async save(transaction,page){
      check();
      const next=page.cursor;
      if(next!=null&&(typeof next!=="string"||!next.length||next.length>512||seen.has(next)))
        hold(table,"ESYNC_GAP_INCOMPLETE","Recovery received an invalid page position.");
      if(next)seen.add(next);
      await checkpoints.save(branchId,key,"recover",{committed_cursor:next??"",change_tracking_version:floor},transaction);
      check();
    },
    committed({completed}){
      check();
      missing=completed;
      publish("recovering",missing);
    }
  };
  try {
  const refreshed=await refreshTable({registry,reader,cloud,connectionManager,branchId,historyDays,
    tableName:table.cloudTable,diagnosticOrigin:"gap_recovery",onActivity,progress});
  check();
  const report=await verifyTables({connectionManager,registry,cloud,branchId,historyDays,
    tableNames:[table.cloudTable],assertSource:check,maxPages:10000,maxRows:5000000});
  if (!report.verified || report.tables.length!==1)
    hold(table,"ESYNC_GAP_REVIEW","Local and central records differ after recovery. Both versions are retained for review.");
  await reader.serializableTransaction(async transaction=>{
    await guard(transaction);
    if(table.cloudTable==="pos_store_settings")await assertLegacyApply(transaction,branchId);
    await checkpoints.advanceRecovery(branchId,name,floor,transaction);
    check();
  });
  check();
  publish("restored",missing);
  return {table:name,completed:refreshed.completed,currentVersion:floor,verified:true};
  } catch (error) {
    if(connectionManager.pool===identity.pool) {
      try {
        lifecycle.assertReconciliationIdentity(identity,branchId,historyDays);
        publish(error.code==="ESYNC_GAP_REVIEW" ? "review":"waiting",missing);
      } catch { /* Never publish a result for a replaced connection. */ }
    }
    throw error;
  }
}
module.exports={recoverMirror,missingRows};
