"use strict";
const {comparisonWhere}=require("../db/branch-scope.cjs");
const {recordId}=require("./uuid-fields.cjs");

function refuse(table){
  throw Object.assign(Error("A recovery row or its parent is outside this branch. No page progress was saved."),
    {code:"SYNC_BRANCH_FORBIDDEN",table:table.cloudTable});
}

// Called in the page transaction. Check incoming owners even when an
// existing local key makes the insert a no-op.
function assertIncoming(table,rows,branchId){
  const keys=table.columns.filter(c=>c.primaryKey);
  const seen=new Set();
  const owned=table.columns.some(c=>c.cloudColumn==="store_id");
  for(const row of rows){
    if(!row || !branchId || !keys.length ||
        keys.some(c=>row[c.cloudColumn]==null) ||
        (owned && recordId(row.store_id)!==recordId(branchId)) ||
        (table.cloudTable==="stock_transfers" &&
          ![recordId(row.from_store_id),recordId(row.to_store_id)].includes(recordId(branchId))))refuse(table);
    const key=JSON.stringify(keys.map(c=>recordId(row[c.cloudColumn])));
    if(seen.has(key))refuse(table);
    seen.add(key);
  }
}

// Verify the scoped projection after the missing-only writer, before the
// cursor commits. This also checks inherited and private catalogue scope.
async function assertApplied(transaction,registry,table,rows,branchId,terminal){
  if(!rows.length)return;
  const keys=table.columns.filter(c=>c.primaryKey);
  const types=new Set(["uniqueidentifier","nvarchar(450)","nvarchar(128)","int"]);
  if(!keys.length||keys.some(c=>!types.has(c.sqlServerType)))refuse(table);
  const fields=keys.map((c,i)=>"k"+i+" "+c.sqlServerType+" '$["+i+"]'").join(",");
  const join=keys.map((c,i)=>"source.["+c.sqlServerColumn+"]=wanted.k"+i).join(" AND ");
  const scope=comparisonWhere(registry,table,{historyDays:7300});
  const payload=rows.map(row=>keys.map(c=>row[c.cloudColumn]));
  const result=await transaction.request().input("ids",JSON.stringify(payload))
    .input("branch",branchId).input("terminal",terminal??"").query(`
      SELECT COUNT_BIG(*) AS matches FROM OPENJSON(@ids) WITH (${fields}) wanted
      JOIN dbo.[${table.sqlServerTable}] source WITH(HOLDLOCK) ON ${join}
      WHERE ${scope};`);
  if(Number(result.recordset?.[0]?.matches)!==rows.length)refuse(table);
}
module.exports={assertIncoming,assertApplied};
