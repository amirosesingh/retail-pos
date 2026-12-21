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
function order(tables){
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
  return order(tables.filter(t=>names.has(t.sqlServerTable)));
}

async function recoverGroup(lifecycle,branchId,days,tables,onActivity,check){
  const coordinator=lifecycle.syncCoordinator;
  const blocked=new Set();
  const pending=new Map();
  let firstHold=null,firstStatus=null;
  for(const table of tables){
    check();
    if(!eligible(table))throw Object.assign(Error("Unregistered table recovery."),{code:"ESCHEMA_REGISTRY"});
    const name=table.sqlServerTable;
    if(blocked.has(name)||parents(table).some(parent=>blocked.has(parent))){
      blocked.add(name);
      continue;
    }
    try{
      const group=groupFor(name);
      const stage=group ? receipt=>{
        if(!pending.has(group))pending.set(group,[]);
        pending.get(group).push(receipt);
      } : undefined;
      await lifecycle.recoverChangeTrackingGap(branchId,days,name,onActivity,check,stage);
    }catch(error){
      check();
      const shift=route(table)==="shift" && shifts.includes(error.table);
      // Only a known table-local hold is independent. Denials, loss of
      // scope, unavailable storage and transport failures end this pass.
      if((error.table!==name && !shift) ||
          !(["ELOCAL_UPLOAD_PENDING","ESYNC_GAP_REVIEW"].includes(error.code) ||
            shift && error.code==="ELOCAL_PENDING_UNVERIFIED"))throw error;
      if(shift)for(const member of shifts)blocked.add(member);
      for(const member of groupFor(name)??[])blocked.add(member);
      blocked.add(name);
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
    if(group.some(name=>blocked.has(name)))continue;
    check();
    await lifecycle.reader.serializableTransaction(async transaction=>{
      for(const receipt of receipts)await receipt.commit(transaction);
      check();
    });
    check();
    for(const receipt of receipts)receipt.publish();
  }
  if(firstHold){
    if(firstStatus?.table===firstHold.table && firstStatus.branchId===branchId &&
        coordinator.status.mirrorRecovery!==firstStatus){
      coordinator.status.mirrorRecovery=firstStatus;
      coordinator.publish?.(coordinator.snapshot());
    }
    throw firstHold;
  }
}
module.exports={route,eligible,parents,order,expiredTables,recoverGroup,groupFor};
