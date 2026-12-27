"use strict";
const {exactRows,instant,isExactNumber}=require("./shift-recovery-exact.cjs");
const {recordId}=require("./uuid-fields.cjs");

// Only a previously empty closing may be completed. All opening facts
// (including float, operator and terminal) must still agree exactly.
const closingFields=new Set(["closed_at","closed_by_name","closed_by_staff_id","closed_by_role",
  "counted_cash","counted_card","counted_digital","expected_cash","expected_card","expected_digital",
  "variance_cash","variance_card","variance_digital","variance_total","variance_status","closing_float",
  "close_reason","closing_started_at","closing_started_by","final_counted_cash"]);
function forwardParent(table,local,remote){
  if(!local || !remote || local.status!=="OPEN" || local.state!=="ACTIVE" ||
    remote.status!=="CLOSED" || remote.state!=="CLOSED" || !local.terminal_id ||
    instant(remote.closed_at)===undefined || instant(local.opened_at)===undefined ||
    BigInt(instant(remote.closed_at))<BigInt(instant(local.opened_at)))return false;
  return table.columns.every(column=>{
    const key=column.cloudColumn;
    if(key==="status" || key==="state")return true;
    if(key==="updated_at" || key==="row_version"){
      const before=local[column.sqlServerColumn], after=remote[key];
      if(before===null)return true;
      if(key==="updated_at")return instant(before)!==undefined && instant(after)!==undefined &&
        BigInt(instant(before))<=BigInt(instant(after));
      const next=isExactNumber(after)?after.raw:after;
      return /^\d+$/.test(before) && /^\d+$/.test(next) && BigInt(before)<=BigInt(next);
    }
    if(closingFields.has(key))return local[column.sqlServerColumn]===null;
    return exactRows({columns:[column]},[local],[remote]);
  });
}

// Exact existing children may gain missing immutable siblings. Never
// change a child, repair an incomplete final header or remove local rows.
function canExtend(tables,parts,local,remote){
  const parent=tables.get("shifts"),left=local.get("shifts"),right=remote.get("shifts");
  if(left?.length!==1 || right?.length!==1 || right[0].status!=="CLOSED")return false;
  const forward=forwardParent(parent,left[0],right[0]);
  if(!forward && !exactRows(parent,left,right))return false;
  let added=0;
  for(const name of parts){
    if(name==="shifts")continue;
    const saved=local.get(name),incoming=remote.get(name);
    if(!saved || !incoming || (forward && saved.length))return false;
    const ids=new Set(saved.map(row=>recordId(row.id)));
    if(!exactRows(tables.get(name),saved,incoming.filter(row=>ids.has(recordId(row.id)))))return false;
    added+=incoming.length-saved.length;
  }
  return added>0;
}
module.exports={canExtend};
