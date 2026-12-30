"use strict";
const {recordId}=require("./uuid-fields.cjs");
const {toCloudRow}=require("./row-codec.cjs");
const {difference}=require("./recovery-transitions.cjs");
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// This is an advisory lookup on a bounded cloud page. Only the ordinary
// snapshot writer under its locked guard may restore a missing key. Never
// send row contents to diagnostics or authorize a checkpoint from counts.
async function inspectAuditPage(pool,branchId,table,rows,check,fields) {
  const invalid=()=>{throw Object.assign(Error("The audit comparison could not verify this branch."),{
    code:"ESYNC_LOG_SCOPE",table:"audit_logs",
  });};
  if(table.cloudTable!=="audit_logs" || table.sqlServerTable!=="audit_logs" || !branchId)invalid();
  if(!rows.length)return [];
  const ids=new Set();
  for(const row of rows){
    const id=recordId(row?.id);
    if(typeof id!=="string" || !uuid.test(id) || ids.has(id) || recordId(row.store_id)!==recordId(branchId))invalid();
    ids.add(id);
  }
  check();
  const {recordset}=await pool.request().input("branch",branchId).input("ids",JSON.stringify([...ids]))
    .query("SELECT source.* FROM dbo.audit_logs source WHERE source.store_id=@branch AND source.id IN (SELECT CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids));");
  check();
  const local=new Map();
  for(const saved of recordset){
    const id=recordId(saved.id);
    if(!ids.has(id) || local.has(id) || recordId(saved.store_id)!==recordId(branchId))invalid();
    local.set(id,toCloudRow(table,saved));
  }
  return rows.filter(row=>{
    const saved=local.get(recordId(row.id));
    if(!saved)return true;
    for(const field of difference(table,saved,row))fields.add(field);
    return false;
  });
}
module.exports={inspectAuditPage};
