"use strict";
// Presentation only. Never publish record IDs, payloads or timestamps through
// ordinary status. The authorized daily reader receives grouped calendar days.
const {comparisonWhere}=require("../db/branch-scope.cjs");
const active=new WeakMap();
const fields={
  sales:["created_at"],sale_items:["created_at"],payment_transactions:["paid_at","created_at"],
  shifts:["opened_at","created_at"],stock_delta_applied:["applied_at"],
  booking_payments:["paid_at","created_at"],held_orders:["held_at","created_at"],
  shift_sessions:["signed_in_at","created_at"],stock_count_drafts:["pending_edit_at"],
  change_history:["server_timestamp"],products:["updated_at","created_at"],
};
const dates=table=>Object.hasOwn(fields,table)?fields[table]:["occurred_at","issued_at","purchased_at","created_at","updated_at","opened_at"];
function calendar(zone){
  if(typeof zone!=="string" || zone.length>100)throw Error("Invalid time zone");
  const formatter=new Intl.DateTimeFormat("en-CA",{timeZone:zone||undefined,year:"numeric",month:"2-digit",day:"2-digit"});
  return value=>{
    if(typeof value==="string" && /^\d{4}-\d{2}-\d{2}$/.test(value))
      return Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value ? value : "";
    if(!(value instanceof Date) && !(typeof value==="string" && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d.*(Z|[+-]\d\d:\d\d)$/.test(value)))return "";
    const t=new Date(value);
    return Number.isFinite(t.valueOf())?formatter.format(t):"";
  };
}
function recordWork(coordinator,branchId,direction,batches){
  if(!coordinator?.status)return;
  const stamps=[];
  for(const batch of Array.isArray(batches)?batches:[]){
    if(typeof batch?.table!=="string"||!/^[a-z][a-z0-9_]{0,100}$/.test(batch.table)||!Array.isArray(batch.rows))continue;
    const candidates=dates(batch.table);
    for(const row of batch.rows??[]){
      const field=candidates.find(key=>row?.[key]!=null);
      const value=field?row[field]:null;
      stamps.push([batch.table,typeof value==="string"||value instanceof Date?value:null]);
    }
  }
  if(!stamps.length && !active.has(coordinator))return;
  if(stamps.length){
    try{
      const check=coordinator.pushWorker?.cloud?.captureSyncScope?.(branchId);
      active.set(coordinator,{branchId,direction,stamps,check});
    }catch{active.delete(coordinator);}
  }
  else active.delete(coordinator);
  coordinator.status.datedWork=active.has(coordinator);
  coordinator.status.workRevision=(coordinator.status.workRevision??0)+1;
}
function activeDays(coordinator,branchId,zone){
  const work=active.get(coordinator);
  if(!work || work.branchId!==branchId)return [];
  try{work.check?.();}catch{return [];}
  const date=calendar(zone),groups=new Map();
  for(const [table,stamp] of work.stamps){
    const day=date(stamp),key=table+"/"+day;
    if(!groups.has(key))groups.set(key,{table,day,direction:work.direction,count:0});
    groups.get(key).count++;
  }
  return [...groups.values()].sort((a,b)=>a.day.localeCompare(b.day));
}

// Join only tables present in this branch's outstanding journal. Use their
// declared key and scope. A missing row or deletion is undated.
async function pendingDates(request,branch,before,registry,zone,terminal){
  const date=calendar(zone);
  request.input("branch",branch).input("terminal",terminal);
  const pending="branch_id IN (@branch,N'global') AND acknowledged_at IS NULL";
  const names=await request.query("SELECT DISTINCT entity_type FROM dbo.sync_change_journal WHERE "+pending);
  if(!names.recordset.length)return [];
  const known=new Set(names.recordset.map(r=>r.entity_type));
  const types=new Set(["uniqueidentifier","nvarchar(450)","int","nvarchar(128)"]);
  const queries=[],selected=[];
  for(const table of registry.tables){
    const name=table.sqlServerTable;
    if(!known.has(name) || name==="change_history" || table.direction==="pull")continue;
    const keys=table.columns.filter(c=>c.primaryKey);
    const cols=dates(name).filter(field=>table.columns.some(c=>c.sqlServerColumn===field && /date|time/.test(c.cloudType)))
      .map(field=>"source.["+field+"]");
    if(!keys.length||!cols.length||!keys.every(c=>types.has(c.sqlServerType)))continue;
    const stamp=cols.length===1?cols[0]:"COALESCE("+cols.join(",")+")";
    const key=keys.map(c=>"source.["+c.sqlServerColumn+"]=TRY_CONVERT("+c.sqlServerType+
      ",CASE WHEN ISJSON(j.entity_id)=1 THEN JSON_VALUE(j.entity_id,'$."+c.cloudColumn+"')"+
      (keys.length===1?" ELSE j.entity_id":"")+" END)").join(" AND ");
    const scope=comparisonWhere(registry,table,{historyDays:7300});
    selected.push(name);
    queries.push(`SELECT j.entity_type,j.failed,${stamp} AS stamp
      FROM pending j LEFT JOIN dbo.[${name}] source ON ${key} AND (${scope})
      WHERE j.entity_type=N'${name}'`);
  }
  request.input("selected",JSON.stringify(selected));
  queries.push("SELECT entity_type,failed,NULL AS stamp FROM pending WHERE entity_type NOT IN (SELECT [value] FROM OPENJSON(@selected))");
  const rows=await request.query(`;WITH pending AS (
    SELECT entity_type,entity_id,CASE WHEN last_error IS NULL THEN 0 ELSE 1 END failed
    FROM dbo.sync_change_journal WHERE ${pending}
  ), items AS (${queries.join(" UNION ALL ")})
  SELECT entity_type,stamp,COUNT_BIG(*) AS pending,SUM(CONVERT(bigint,failed)) AS failed
  FROM items GROUP BY entity_type,stamp;`);
  const grouped=new Map();
  for(const row of rows.recordset){
    const work_day=date(row.stamp),key=work_day+"/"+row.entity_type;
    if(before && (!work_day||work_day>=before))continue;
    if(!grouped.has(key))grouped.set(key,{entity_type:row.entity_type,work_day,pending:0,failed:0});
    const group=grouped.get(key);
    group.pending+=Number(row.pending);group.failed+=Number(row.failed);
  }
  return [...grouped.values()].sort((a,b)=>!a.work_day&&b.work_day?-1:!b.work_day&&a.work_day?1:b.work_day.localeCompare(a.work_day));
}
function cashDates(cash){
  try{
    const {sale,item,tender,tenders,movement}=JSON.parse(cash.checkoutJson);
    return [{table:"sales",rows:[sale]},{table:"sale_items",rows:[item]},
      {table:"payment_transactions",rows:tenders??[tender]},{table:"item_activity_logs",rows:[movement]}];
  }catch{return [];}
}
module.exports={calendar,recordWork,activeDays,pendingDates,cashDates};
