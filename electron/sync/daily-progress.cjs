"use strict";

// Group only outstanding journal changes by the calendar date recorded by SQL
// Server. Each uploaded operation keeps its original identity and ordering.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const size = 14;
function day(value) {
  if (typeof value !== "string" || !DAY.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value)
    throw new Error("Expected a calendar day.");
  return value;
}
function count(value) {
  const n = Number(value);
  if (value == null || !Number.isSafeInteger(n) || n < 0) throw new Error("Invalid activity total.");
  return n;
}

async function readDays(request,branch,before=null) {
  const {recordset}=await request.input("branch",branch).input("before",before==null?null:day(before))
    .input("limit",size+1).query(`
    ;WITH outstanding AS (
      SELECT CONVERT(char(10),created_at,23) AS work_day, entity_type,
             COUNT_BIG(*) AS pending, COUNT_BIG(last_error) AS failed
      FROM dbo.sync_change_journal
      WHERE branch_id IN (@branch,N'global') AND acknowledged_at IS NULL
      GROUP BY CONVERT(char(10),created_at,23),entity_type
    ), periods AS (
      SELECT *,DENSE_RANK() OVER(ORDER BY work_day DESC) AS day_rank
      FROM outstanding WHERE @before IS NULL OR work_day<@before
    )
    SELECT work_day,entity_type,pending,failed FROM periods WHERE day_rank<=@limit
      ORDER BY work_day DESC,entity_type;`);
  if (!Array.isArray(recordset)) throw new Error("Daily activity unavailable.");
  const days=new Map();
  for(const item of recordset){
    const date=day(item.work_day);
    if(!days.has(date))days.set(date,{day:date,pending:0,failed:0,items:[]});
    const row=days.get(date);
    const table=/^[a-z][a-z0-9_]{0,100}$/.test(item.entity_type)?item.entity_type:"other";
    const pending=count(item.pending),failed=count(item.failed);
    if(failed>pending)throw new Error("Inconsistent journal counts.");
    row.pending+=pending;row.failed+=failed;
    row.items.push({table,pending,failed});
  }
  return {rows:[...days.values()].slice(0,size),older:days.size>size};
}

function installDailyProgress({ipcMain,manager,session,isPosSender,readScope,canCheck}) {
  let active;
  ipcMain.handle("sync:daily-progress",async(event,before=null)=>{
    const allowed=()=>isPosSender(event)&&session.hasPosAuthority()&&
      (session.hasLevel("admin")||session.hasPermission("can_manage_sync_backup"));
    const unavailable={ok:false,code:"ESYNC_ACTIVITY_UNAVAILABLE"};
    try {
      if(!allowed())return {ok:false,code:"PERMISSION_DENIED"};
      if(before!==null)day(before);
      const pool=manager.pool,epoch=session.epoch(),scope=readScope();
      if(!pool||!scope?.branchId||!scope.terminalId||!scope.fingerprint||!canCheck())return unavailable;
      const key=JSON.stringify([epoch,scope.branchId,scope.terminalId,scope.fingerprint,before]);
      if(active&&(active.key!==key||active.pool!==pool))return unavailable;
      if(!active){
        const request=new (manager.sql().Request)(pool,{requestTimeout:4000});
        const result=readDays(request,scope.branchId,before).finally(()=>{active=null;});
        active={key,pool,result};
      }
      const data=await active.result;
      const latest=readScope();
      if(!allowed()||!canCheck()||manager.pool!==pool||session.epoch()!==epoch||
          latest?.branchId!==scope.branchId||latest?.terminalId!==scope.terminalId||
          latest?.fingerprint!==scope.fingerprint)return unavailable;
      return {ok:true,branchId:scope.branchId,...data};
    } catch {return unavailable;}
  });
}
module.exports={readDays,installDailyProgress};
