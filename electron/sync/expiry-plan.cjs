"use strict";
const {TABLES: shifts}=require("./shift-gap-recovery.cjs");
const {MEMBERSHIP_TABLES}=require("./reconciliation.cjs");
const {isBranchLog}=require("./event-policy.cjs");

// Upload positions created by old installers also exist for download-only
// tables. Never use one as evidence of a missing write or as upload authority.
function route(table) {
  if(!table || table.sqlServerTable!==table.cloudTable || !table.columns?.some(c=>c.primaryKey))return "unsupported";
  const name=table.cloudTable;
  if(table.direction==="pull")return "download";
  if(table.direction!=="bidirectional")return "unsupported";
  if(MEMBERSHIP_TABLES.has(name))return "membership";
  if(name==="change_history")return "history";
  if(shifts.includes(name))return "shift";
  return isBranchLog(name)?"log":"mirror";
}
const eligible=table=>["mirror","log","shift"].includes(route(table));
// A receipt can own rows in several tables, even when the particular
// mirror being inspected has no standalone journal row.
const groups=[
  ["sales","sale_items","payment_transactions","stock_delta_applied","stock_adjustments","held_orders","bookings","booking_payments"],
  ["stock_transfers","stock_transfer_items"],
  ["purchase_orders","purchase_order_items"],
  ["authorization_actions","authorization_action_history"],
];
const groupFor=name=>groups.find(group=>group.includes(name));

// These relationships exist in the POS even on installations whose SQL
// schema predates foreign keys. Preserve the full shift graph as one guard.
const extraParents={
  settings_scoped:["stores"],settings_overrides:["stores"],
  authorization_actions:["stores"],authorization_action_history:["authorization_actions"],
  authorization_requests:["authorization_actions"],
  products:["pos_settings","settings_scoped"],
  sales:["shifts","stores"],drawer_events:["shifts"],shift_sessions:["shifts"],
  stock_delta_applied:["stock_adjustments","products","sales","sale_items"],
  held_orders:["shifts","sales","sale_items","payment_transactions"],
};
function parents(table){
  return [...new Set([...table.columns.filter(c=>c.foreignKey).map(c=>c.foreignKeyTarget?.table),
    ...(extraParents[table.cloudTable]??[])].filter(name=>name && name!==table.cloudTable))];
}
function order(tables,{afterPush=false}={}){
  const byName=new Map(tables.map(table=>[table.cloudTable,table]));
  const result=[],seen=new Set(),visiting=new Set();
  function visit(name){
    if(!byName.has(name)||seen.has(name))return;
    if(visiting.has(name))throw Object.assign(Error("Recovery dependencies are inconsistent."),{code:"ESCHEMA_REGISTRY"});
    visiting.add(name);
    const table=byName.get(name);
    for(const parent of parents(table))visit(parent);
    result.push(table);
    seen.add(name);
    visiting.delete(name);
  }
  // Only prioritize audits immediately after an ordinary upload. The
  // restricted startup path must keep its pre-upload authorization order.
  if(afterPush && byName.has("audit_logs"))visit("audit_logs");
  for(const table of tables)visit(table.cloudTable);
  return result;
}

// One bounded read on a real gap. Each selected table rechecks its own
// locked position and pending owners before applying data or making progress.
async function expiredTables(lifecycle,branchId,check){
  const tables=lifecycle.registry.tables.filter(eligible);
  if(!tables.length)return [];
  check();
  const {recordset}=await lifecycle.connectionManager.pool.request().input("branch",branchId)
    .input("names",JSON.stringify(tables.map(t=>t.sqlServerTable))).query(`SELECT entity_type
       FROM dbo.sync_checkpoints WHERE organization_id=N'default' AND direction=N'push'
         AND branch_id=@branch AND entity_type IN (SELECT [value] FROM OPENJSON(@names))
         AND change_tracking_version>0
         AND change_tracking_version<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(N'dbo.'+QUOTENAME(entity_type)));`);
  check();
  const names=new Set(recordset.map(row=>row.entity_type));
  return order(tables.filter(t=>names.has(t.sqlServerTable)),{afterPush:true});
}

const {isRetainedHold}=require("./recovery-page.cjs");
const {reportActivity}=require("../db/startup-activity.cjs");
const {tagBootstrapDiagnostic}=require("../diagnostics.cjs");
const retryUploads=new WeakMap();
function takeRetry(hold){
  const retry=retryUploads.get(hold);
  retryUploads.delete(hold);
  return retry??hold;
}
async function recoverGroup(lifecycle,branchId,days,tables,onActivity,check,{retryAvailable=false}={}){
  if(!tables.length)return;
  const coordinator=lifecycle.syncCoordinator;
  // Only allowlisted metadata crosses IPC. The scope guard and row payloads
  // never leave Main. Count staged tables only after the shared commit.
  let progress={branchId,total:tables.length,verified:0,position:0,holds:[],phase:"checking",running:true};
  const update=patch=>{
    progress={...progress,...patch};
    if(!coordinator.status)return;
    coordinator.status.recoveryRun=progress;
    coordinator.publishFailureStatus?.(branchId);
    try{coordinator.publish?.(coordinator.snapshot());}catch{/* A detached view cannot interrupt recovery. */}
  };
  const activity=value=>{
    reportActivity(onActivity,value);
    if(value.table===progress.table && ["applying","downloading","checking"].includes(value.phase)){
      const {phase,rows,pages,restored}=value;
      if(phase!==progress.phase || Number.isSafeInteger(pages))
        update({phase,...(Number.isSafeInteger(pages)?{rows,pages,restored}:{})});
    }
  };
  const guard=(table,phase="local_apply")=>{
    check();
    if(coordinator.paused||lifecycle.jobManager?.paused)
      throw tagBootstrapDiagnostic(Object.assign(Error("Recovery paused. Saved work is retained."),{code:"ESYNC_PAUSED",table}),
        {table,origin:"gap_recovery",phase});
  };
  const start=(table,position)=>{
    guard(table,"download");
    update({table,position,phase:"downloading",rows:0,pages:0,restored:0});
  };
  const dependencies=waiting=>update({
    holds:progress.holds.map(item=>{
      const linked=[...waiting].filter(([,cause])=>cause===item.table).map(([name])=>name).sort();
      return linked.length ? {...item,waiting:linked} : item;
    })
  });
  const verified=(count=1)=>update({verified:progress.verified+count});
  const hold=(table,error)=>{
    const code=error.code;
    const reason=isRetainedHold(error)?"Local branch or parent needs verification":
      code==="ELOCAL_UPLOAD_PENDING" && error.uploadProblem==="unassigned"?"Missing operation ID. Verify the upload.":
      code==="ELOCAL_UPLOAD_PENDING" && error.uploadProblem==="failed"?"A saved upload failed":
      code==="ELOCAL_UPLOAD_PENDING"?"Waiting for saved uploads":
      code==="ESYNC_GAP_REVIEW"?"Local and central records differ":"Saved shift needs verification";
    const hint=require("./recovery-reason.cjs").read(error);
    update({holds:[...progress.holds,{table,code,reason:hint ? reason+". "+hint : reason}]});
  };
  try{
    check();
    await sweep(lifecycle,branchId,days,tables,activity,check,{start,verified,hold,guard,dependencies,retryAvailable});
    check();
    update({phase:"complete",running:false});
  }catch(error){
    try{check();}catch(scope){
      if(coordinator.status){
        delete coordinator.status.recoveryRun;
        delete coordinator.status.mirrorRecovery;
        try{coordinator.publish?.(coordinator.snapshot());}catch{/* The view may already be closed. */}
      }
      throw scope;
    }
    if(error.code==="ESYNC_PAUSED" && coordinator.status?.mirrorRecovery?.state==="recovering")
      coordinator.status.mirrorRecovery={...coordinator.status.mirrorRecovery,state:"paused",code:error.code};
    const paused=error.code==="ESYNC_PAUSED";
    const review=progress.holds.some(h=>h.table===error.table && h.code===error.code);
    const stopped=error.code==="SYNC_BRANCH_FORBIDDEN"||[401,403].includes(error.status)||
      ["HTTP_401","HTTP_403","EBRANCH","ESYNC_REQUEST_CONTEXT_CHANGED"].includes(error.code);
    update({running:false,phase:paused?"paused":review?"held":stopped?"blocked":"waiting"});
    throw error;
  }
}

async function sweep(lifecycle,branchId,days,tables,onActivity,check,report){
  const coordinator=lifecycle.syncCoordinator;
  // Track the first blocking table separately from the actual work list.
  // An expired group can include just a subset of its registered members.
  const blocked=new Map(),waiting=new Map(),staged=new Set();
  const block=(name,cause)=>{if(!blocked.has(name))blocked.set(name,cause);};
  const pending=new Map();
  let firstHold=null,firstStatus=null,uploadRace=null;
  for(const [index,table] of tables.entries()){
    check();
    if(!eligible(table))throw Object.assign(Error("Unregistered table recovery."),{code:"ESCHEMA_REGISTRY"});
    const name=table.sqlServerTable;
    const cause=blocked.get(name)??blocked.get(parents(table).find(parent=>blocked.has(parent)));
    try{
      if(cause){
        // An empty drawer has no shift parent to reconcile. Never dispatch
        // the ordinary row writer while any part of the shift graph is held.
        if(name==="drawer_events" && shifts.includes(cause) && lifecycle.recoverEmptyDrawer){
          report.start(name,index+1);
          const empty=await lifecycle.recoverEmptyDrawer(branchId,days,onActivity,check);
          check();
          if(empty?.verified){report.verified();continue;}
        }
        block(name,cause);
        if(name!==cause)waiting.set(name,cause);
        continue;
      }
      report.start(name,index+1);
      const group=groupFor(name);
      const stage=group ? receipt=>{
        if(!pending.has(group))pending.set(group,[]);
        pending.get(group).push(receipt);
        staged.add(name);
      } : undefined;
      const source=route(table)==="shift"?()=>report.guard(name):check;
      await lifecycle.recoverChangeTrackingGap(branchId,days,name,onActivity,source,stage);
      check();
      if(!group)report.verified();
    }catch(error){
      check();
      const shift=route(table)==="shift" && shifts.includes(error.table);
      // Only a known table-local hold is independent. Denials, loss of
      // scope, unavailable storage and transport failures end this pass.
      if((error.table!==name && !shift) ||
          !(["ELOCAL_UPLOAD_PENDING","ESYNC_GAP_REVIEW"].includes(error.code) ||
            shift && error.code==="ELOCAL_PENDING_UNVERIFIED"))throw error;
      // begin(), proveMissing() and finish() can also hold outside the
      // snapshot reader. Retain its more specific phase when present.
      if(shift && !error.bootstrapDiagnostic &&
         ["ELOCAL_PENDING_UNVERIFIED","ELOCAL_UPLOAD_PENDING"].includes(error.code))
        tagBootstrapDiagnostic(error,{table:error.table,origin:"gap_recovery",phase:"local_apply"});
      report.hold(error.table,error);
      // The first audit page can race an ordinary write. Hand back to the
      // normal uploader now, outside the rolled-back transaction. A second
      // hold always continues through independent tables in this sweep.
      if(index===0 && report.retryAvailable && name==="audit_logs" &&
        error.code==="ELOCAL_UPLOAD_PENDING" && typeof error.recheckMirror==="function")throw error;
      if(error.code==="ELOCAL_UPLOAD_PENDING" && typeof error.recheckMirror==="function")
        uploadRace??=error;
      if(shift)for(const member of shifts)block(member,error.table);
      for(const member of groupFor(name)??[])block(member,error.table);
      block(name,error.table);
      if(name!==error.table)waiting.set(name,error.table);
      if(!firstHold){
        firstHold=error;
        firstStatus=coordinator.status?.mirrorRecovery;
      }
    }
    check();
  }
  // Related checkpoints advance together. A retained conflict, missing
  // parent or new local write leaves the entire group's positions intact.
  for(const [group,receipts] of pending){
    const held=group.find(name=>blocked.has(name));
    if(held){
      // Include work staged before the hold. Its shared commit cannot run.
      const cause=blocked.get(held);
      for(const name of group)if(staged.has(name)&&name!==cause)waiting.set(name,cause);
      continue;
    }
    check();
    const guard=()=>report.guard(group[0]);
    guard();
    await lifecycle.reader.serializableTransaction(async transaction=>{
      for(const receipt of receipts)await receipt.commit(transaction);
      guard();
    });
    check();
    for(const receipt of receipts)receipt.publish();
    report.verified(receipts.length);
  }
  if(firstHold){
    if(waiting.size)report.dependencies(waiting);
    if(firstStatus?.table===firstHold.table && firstStatus.branchId===branchId &&
        coordinator.status.mirrorRecovery!==firstStatus){
      coordinator.status.mirrorRecovery=firstStatus;
      coordinator.publish?.(coordinator.snapshot());
    }
    // A simultaneous shift hold must not consume the one bounded retry
    // available to a new journal owner. Keep the primary error for display.
    if(uploadRace && firstHold!==uploadRace)
      retryUploads.set(firstHold,uploadRace);
    throw firstHold;
  }
}
module.exports={inBackground:require("./mirror-retry.cjs").inBackground,route,eligible,parents,order,expiredTables,recoverGroup,groupFor,takeRetry};
