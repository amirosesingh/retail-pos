"use strict";
// Only forward-only status changes on known records. No timestamp winner
// for business facts, no new approval and no automatic quantity correction.
const {canonicalRow}=require("./verifier.cjs");
const {recordId}=require("./uuid-fields.cjs");
const {toCloudRow}=require("./row-codec.cjs");
const {instant}=require("./shift-recovery-exact.cjs");
const keys=new Map([["authorization_requests","id"],["branch_telemetry","terminal_id"],["products","id"]]);
const heartbeat=new Set(["terminal_name","staff_name","staff_role","db_mode","connection_status","storage_engine",
  "pending_count","conflict_count","last_synced_at","app_version","platform","last_seen_at","updated_at",
  "pending_queue_count","last_ping","status","session_status","sql_server_state","database_name","schema_version",
  "failed_count","sync_phase","current_table","last_push_at","last_pull_at","device_name","device_type","location_name","last_heartbeat_at"]);
const decision=["decided_at","decided_by","decided_by_name","decision_note"];
const nonempty=v=>typeof v==="string" && v.trim().length>0;
const owns=(value,branch)=>nonempty(branch) && recordId(value)===recordId(branch);
const stamp=v=>instant(v instanceof Date?v.toISOString():v);
const later=(a,b)=>stamp(a)!==undefined && stamp(b)!==undefined && BigInt(stamp(a))>BigInt(stamp(b));
function difference(table,local,remote){
  const a=JSON.parse(canonicalRow(table,local)),b=JSON.parse(canonicalRow(table,remote));
  return table.columns.map(c=>c.cloudColumn).filter(k=>JSON.stringify(a[k])!==JSON.stringify(b[k]));
}

function allowed(table,local,remote,branch,fields){
  const name=table.cloudTable,key=keys.get(name);
  if(!key || !nonempty(local[key]) || recordId(local[key])!==recordId(remote[key]) || !fields.length ||
      table.columns.some(c=>!Object.hasOwn(remote,c.cloudColumn) || (!c.nullable && remote[c.cloudColumn]==null)))return false;
  if(name==="products"){
    // Repair ONLY an absent cached proof for this exact branch. The
    // authenticated reader supplies it, then the usual local gate runs again.
    return fields.length===1 && fields[0]==="catalogue_store_ids" && !local.deleted_at &&
      Array.isArray(local.catalogue_store_ids) && !local.catalogue_store_ids.length &&
      Array.isArray(remote.catalogue_store_ids) && remote.catalogue_store_ids.length===1 &&
      owns(remote.catalogue_store_ids[0],branch);
  }
  if(!owns(local.store_id,branch) || !owns(remote.store_id,branch) || !later(remote.updated_at,local.updated_at))return false;
  if(name==="branch_telemetry"){
    // This is the replaceable heartbeat projection. It never owns the
    // pending queue, device registration or permission settings.
    return [local,remote].every(r=>r.branch_id==null || owns(r.branch_id,branch)) &&
      later(remote.last_seen_at,local.last_seen_at) && fields.every(f=>heartbeat.has(f));
  }
  if(!nonempty(local.snapshot_hash) || local.snapshot_hash!==remote.snapshot_hash ||
     !nonempty(local.terminal_id) || !nonempty(local.requested_by))return false;
  const permitted=new Set(["updated_at"]);
  if(local.notified_at==null && stamp(remote.notified_at)!==undefined)permitted.add("notified_at");
  if(local.status==="approved" && remote.status==="approved" && local.consumed_at==null &&
     stamp(remote.consumed_at)!==undefined)permitted.add("consumed_at");
  if(local.status==="pending" && ["rejected","cancelled","expired"].includes(remote.status) &&
     local.consumed_at==null && remote.consumed_at==null && decision.every(k=>local[k]==null) &&
     (remote.status!=="rejected" || (nonempty(remote.decided_by) && stamp(remote.decided_at)!==undefined))){
    permitted.add("status");
    for(const key of decision)permitted.add(key);
  }
  return fields.some(k=>k!=="updated_at") && fields.every(k=>permitted.has(k));
}

// The caller owns the serializable transaction and journal lock. Re-read
// existing keys under update locks. Never bind an incoming column as SQL.
async function reconcilePage(transaction,table,rows,missing,branch,fields,floor){
  const name=table.cloudTable,key=keys.get(name);
  if(!key || name!==table.sqlServerTable || !rows.length || missing.size===rows.length)return;
  const primary=table.columns.filter(c=>c.primaryKey);
  if(primary.length!==1 || primary[0].sqlServerColumn!==key)return;
  const savedRows=await transaction.request().input("ids",JSON.stringify(rows.map(r=>r[key]))).input("floor",String(floor))
    .query(`DECLARE @since bigint=CONVERT(bigint,@floor);
      SELECT ${require('./verifier.cjs').amountProjection(table,'saved')},CT.SYS_CHANGE_VERSION AS local_write FROM dbo.[${name}] saved WITH(UPDLOCK,HOLDLOCK)
      LEFT JOIN CHANGETABLE(CHANGES dbo.[${name}],@since) CT ON CT.[${key}]=saved.[${key}]
        AND (CT.SYS_CHANGE_CONTEXT IS NULL OR CT.SYS_CHANGE_CONTEXT<>0x434C4F5544)
      WHERE saved.[${key}] IN (SELECT CONVERT(${key==="id"?"uniqueidentifier":"nvarchar(450)"},[value]) FROM OPENJSON(@ids));`);
  const existing=new Map(savedRows.recordset.filter(r=>r.local_write==null).map(r=>[recordId(r[key]),toCloudRow(table,r)]));
  for(const remote of rows){
    if(missing.has(remote))continue;
    const local=existing.get(recordId(remote[key]));
    if(!local)continue;
    const changed=difference(table,local,remote);
    if(!allowed(table,local,remote,branch,changed)){
      for(const field of changed)if(fields.size<5)fields.add(field.replaceAll("_"," "));
      continue;
    }
    const request=transaction.request().input("key",local[key]).input("branch",branch);
    const assignments=changed.map((field,index)=>{
      const parameter="transition"+index;
      request.input(parameter,field==="catalogue_store_ids"?JSON.stringify(remote[field]):remote[field]);
      return "["+field+"]=@"+parameter;
    });
    const result=await request.query(`DECLARE @applied TABLE(id nvarchar(450));
      WITH CHANGE_TRACKING_CONTEXT (0x434C4F5544)
      UPDATE dbo.[${name}] SET ${assignments.join(",")} OUTPUT inserted.[${key}] INTO @applied
      WHERE [${key}]=@key${name==="products"?"":" AND store_id=@branch"};
      SELECT id FROM @applied;`);
    if(result.recordset?.length!==1 || recordId(result.recordset[0].id)!==recordId(local[key]))
      throw Object.assign(Error("The scoped record changed during recovery."),
      {code:"ESYNC_GAP_INCOMPLETE",table:name});
  }
}
module.exports={reconcilePage,difference,allowed};
