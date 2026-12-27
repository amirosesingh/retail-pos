"use strict";
const {recordId}=require("./uuid-fields.cjs");
const {toCloudRow}=require("./row-codec.cjs");
const {canonicalRow}=require("./verifier.cjs");

// The hosted sync_apply_activity_events contract is a union of personal
// acknowledgements. It never accepts a replacement event or a cleared
// notification as evidence of any business operation.
function acknowledgements(value) {
  if (!Array.isArray(value) || value.some(id=>typeof id!=="string" || !id.trim())) return null;
  const ids=new Set(value);
  return ids.size===value.length ? ids : null;
}

function canAdoptAcknowledgements(table,local,remote,branchId,delivery=false) {
  if(table.cloudTable!=="activity_events" || !local?.id || !remote?.id ||
      table.columns.some(column=>column.nullable===false &&
        (local[column.cloudColumn]==null || remote[column.cloudColumn]==null)) ||
      typeof local.client_event_id!=="string" || !local.client_event_id.trim() ||
      (remote.branch_id!=null && recordId(remote.branch_id)!==recordId(branchId)))return false;
  const prior=acknowledgements(local.cleared_by);
  const next=acknowledgements(remote.cleared_by);
  if (!prior || !next || [...prior].some(id=>!next.has(id)) ||
      !branchId || recordId(local.store_id)!==recordId(branchId) || recordId(remote.store_id)!==recordId(branchId) ||
      recordId(local.id)!==recordId(remote.id) ||
      local.client_event_id!==remote.client_event_id ||
      (!delivery && JSON.stringify(local.cleared_by)===JSON.stringify(remote.cleared_by))) return false;
  if(delivery && (local.whatsapp_status!=="queued" || local.whatsapp_error!=null ||
    !["sent","skipped","failed"].includes(remote.whatsapp_status) ||
    (remote.whatsapp_error!=null && (remote.whatsapp_status!=="failed" || typeof remote.whatsapp_error!=="string"))))return false;
  return canonicalRow(table,{...local,cleared_by:remote.cleared_by,
    ...(delivery?{whatsapp_status:remote.whatsapp_status,whatsapp_error:remote.whatsapp_error}:{}),
  })===canonicalRow(table,remote);
}

// Called only in the page transaction after the locked journal guard.
// Check both unique identities. A reused reference must not add a second
// event. An unresolved difference is caught by full content verification.
async function recoverActivityPage(transaction,table,rows,branchId,fields,floor) {
  const result=await transaction.request()
    .input("ids",JSON.stringify(rows.map(row=>row.id)))
    .input("refs",JSON.stringify(rows.map(row=>row.client_event_id).filter(Boolean)))
    .input("floor",String(floor))
    .query(`DECLARE @since bigint=CONVERT(bigint,@floor);
      SELECT ${require('./verifier.cjs').amountProjection(table,'saved')},CT.SYS_CHANGE_VERSION AS local_write FROM dbo.activity_events AS saved WITH(UPDLOCK,HOLDLOCK)
      LEFT JOIN CHANGETABLE(CHANGES dbo.activity_events,@since) CT ON CT.id=saved.id
        AND (CT.SYS_CHANGE_CONTEXT IS NULL OR CT.SYS_CHANGE_CONTEXT<>0x434C4F5544)
      WHERE saved.id IN (SELECT CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids))
         OR saved.client_event_id IN (SELECT CONVERT(nvarchar(450),[value]) FROM OPENJSON(@refs));`);
  const existing=new Map(result.recordset.map(row=>[recordId(row.id),row]));
  const refs=new Set(result.recordset.map(row=>row.client_event_id?.toLowerCase()).filter(Boolean));
  const missing=[],changes=[];
  for(const row of rows){
    const retained=existing.get(recordId(row.id));
    if(!retained){
      const ref=row.client_event_id?.toLowerCase();
      if(ref && refs.has(ref)){fields?.add("event identity");continue;}
      if(ref)refs.add(ref);
      missing.push(row);
      continue;
    }
    if(retained.local_write!=null)continue;
    const local=toCloudRow(table,retained);
    if(canAdoptAcknowledgements(table,local,row,branchId,true))
      changes.push({id:row.id,ack:row.cleared_by,delivery:row.whatsapp_status,error:row.whatsapp_error});
    else if(canAdoptAcknowledgements(table,local,row,branchId))
      changes.push({id:row.id,ack:row.cleared_by});
    else if(fields && fields.size<5){
      // Only registered column names, never values or identities, can be
      // shown on the status screen. The complete comparison still decides.
      const left=canonicalRow(table,local),right=canonicalRow(table,row);
      if(left!==right){
        const a=JSON.parse(left),b=JSON.parse(right);
        for(const {cloudColumn:key} of table.columns){
          if(JSON.stringify(a[key])!==JSON.stringify(b[key]))
            fields.add(key==="cleared_by"?"notification acknowledgements":key.replaceAll("_"," "));
        }
      }
    }
  }
  if(changes.length){
    const updated=await transaction.request().input("branch",branchId).input("changes",JSON.stringify(changes))
      .query(`DECLARE @applied TABLE(id uniqueidentifier PRIMARY KEY);
        WITH CHANGE_TRACKING_CONTEXT (0x434C4F5544)
        UPDATE saved SET cleared_by=source.ack, whatsapp_status=COALESCE(source.delivery,saved.whatsapp_status),
          whatsapp_error=CASE WHEN source.delivery IS NULL THEN saved.whatsapp_error ELSE source.[error] END
        OUTPUT inserted.id INTO @applied
        FROM dbo.activity_events saved JOIN OPENJSON(@changes)
        WITH(id uniqueidentifier,ack nvarchar(max) AS JSON,delivery nvarchar(20),[error] nvarchar(max)) source ON saved.id=source.id
        WHERE saved.store_id=@branch;
        SELECT id FROM @applied;`);
    const applied=new Set(updated.recordset?.map(row=>recordId(row.id)));
    if(applied.size!==changes.length || changes.some(row=>!applied.has(recordId(row.id))))
      throw Object.assign(new Error("Activity acknowledgement verification must retry."),{code:"ESYNC_GAP_INCOMPLETE",table:"activity_events"});
  }
  return missing;
}
module.exports={recoverActivityPage,canAdoptAcknowledgements};
