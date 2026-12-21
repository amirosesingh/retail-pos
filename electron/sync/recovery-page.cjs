"use strict";
const {comparisonWhere}=require("../db/branch-scope.cjs");
const {recordId}=require("./uuid-fields.cjs");

// Only a locally verified page hold may yield to independent tables.
// A server denial or a foreign incoming owner must stop the whole pass.
const retainedHolds=new WeakSet();
function refuse(table,reason,retained=false){
  const error=Object.assign(Error(table.cloudTable.replaceAll("_"," ")+" · "+reason+" The page was not saved."),
    {code:retained?"ESYNC_GAP_REVIEW":"SYNC_BRANCH_FORBIDDEN",table:table.cloudTable});
  if(retained)retainedHolds.add(error);
  throw error;
}
function isRetainedHold(error){return retainedHolds.has(error);}

// Called in the page transaction. Check incoming owners even when an
// existing local key makes the insert a no-op.
function assertIncoming(table,rows,branchId){
  const keys=table.columns.filter(c=>c.primaryKey);
  const seen=new Set();
  const owned=table.columns.some(c=>c.cloudColumn==="store_id");
  for(const row of rows){
    if(!row || !branchId || !keys.length ||
        keys.some(c=>row[c.cloudColumn]==null))refuse(table,"The source row or its registered key is incomplete.");
    if((owned && recordId(row.store_id)!==recordId(branchId)) ||
        (table.cloudTable==="stock_transfers" &&
          ![recordId(row.from_store_id),recordId(row.to_store_id)].includes(recordId(branchId))))refuse(table,"The incoming record is outside the registered branch.");
    const key=JSON.stringify(keys.map(c=>recordId(row[c.cloudColumn])));
    if(seen.has(key))refuse(table,"The same record key appeared twice in this batch.");
    seen.add(key);
  }
}

// Verify the scoped projection after the missing-only writer, before the
// cursor commits. This also checks inherited and private catalogue scope.
async function assertApplied(transaction,registry,table,rows,branchId,terminal,inserted){
  if(!rows.length)return;
  const keys=table.columns.filter(c=>c.primaryKey);
  const types=new Set(["uniqueidentifier","nvarchar(450)","nvarchar(128)","int"]);
  if(!keys.length||keys.some(c=>!types.has(c.sqlServerType)))refuse(table,"The registered key cannot be verified.");
  const fields=keys.map((c,i)=>"k"+i+" "+c.sqlServerType+" '$["+i+"]'").join(",");
  const join=keys.map((c,i)=>"source.["+c.sqlServerColumn+"]=wanted.k"+i).join(" AND ");
  const scope=comparisonWhere(registry,table,{historyDays:7300});
  // Missing-only snapshots must not treat a retained key with stale
  // ownership evidence as a new row. Verify both kinds inside this transaction.
  const payload=rows.map(row=>[...keys.map(c=>row[c.cloudColumn]),inserted?.has(row)===false?0:1]);
  const result=await transaction.request().input("ids",JSON.stringify(payload))
    .input("branch",branchId).input("terminal",terminal??"").query(`
      SELECT COUNT_BIG(*) AS present, COALESCE(SUM(eligible.in_scope),0) AS matches,
        SUM(CASE WHEN wanted.fresh=1 AND eligible.in_scope=0 THEN 1 ELSE 0 END) AS rejected_new
      FROM OPENJSON(@ids) WITH (${fields},fresh int '$[${keys.length}]') wanted
      JOIN dbo.[${table.sqlServerTable}] source WITH(HOLDLOCK) ON ${join}
      CROSS APPLY (SELECT CASE WHEN ${scope} THEN 1 ELSE 0 END AS in_scope) eligible;`);
  const counts=result.recordset?.[0];
  if(Number(counts?.matches)!==rows.length){
    if(Number(counts?.present)!==rows.length)
      refuse(table,"A downloaded key could not be confirmed in local storage.");
    if(Number(counts?.rejected_new)===0 && Number(counts.matches)>=0 && Number(counts.matches)<rows.length)
      refuse(table,"Branch visibility differs for "+(rows.length-Number(counts.matches))+" saved record(s) in this batch. The existing records were kept.",true);
    refuse(table,"The incoming record or its parent could not be verified for this branch.");
  }
}
module.exports={assertIncoming,assertApplied,isRetainedHold};
