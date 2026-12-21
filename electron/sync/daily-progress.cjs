"use strict";

const {pendingDates,activeDays}=require("./record-days.cjs");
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

async function readDays(request,branch,before=null,registry,zone="",terminal="") {
  const recordset=await pendingDates(request,branch,before===null?null:day(before),
    registry??require("../db/schema-registry.cjs").loadRegistry(),zone,terminal);
  if (!Array.isArray(recordset)) throw new Error("Daily activity unavailable.");
  const days=new Map();
  for(const item of recordset){
    const date=item.work_day===""?"":day(item.work_day);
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

function installDailyProgress({ipcMain,manager,session,isPosSender,readScope,canCheck,registry,coordinator}) {
  let active;
  ipcMain.handle("sync:daily-progress",async(event,before=null,zone="")=>{
    const allowed=()=>isPosSender(event)&&session.hasPosAuthority()&&
      (session.hasLevel("admin")||session.hasPermission("can_manage_sync_backup"));
    const unavailable={ok:false,code:"ESYNC_ACTIVITY_UNAVAILABLE"};
    try {
      if(!allowed())return {ok:false,code:"PERMISSION_DENIED"};
      if(before!==null && before!=="active")day(before);
      const pool=manager.pool,epoch=session.epoch(),scope=readScope();
      if(!pool||!scope?.branchId||!scope.terminalId||!scope.fingerprint||!canCheck())return unavailable;
      if(before==="active")return {ok:true,branchId:scope.branchId,rows:[],older:false,
        active:activeDays(coordinator,scope.branchId,zone)};
      const key=JSON.stringify([epoch,scope.branchId,scope.terminalId,scope.fingerprint,before,zone]);
      if(active&&(active.key!==key||active.pool!==pool))return unavailable;
      if(!active){
        const request=new (manager.sql().Request)(pool,{requestTimeout:4000});
        const result=readDays(request,scope.branchId,before,registry,zone,scope.terminalId).finally(()=>{active=null;});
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
