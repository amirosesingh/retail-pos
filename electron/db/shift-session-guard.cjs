"use strict";
const {recordId}=require("../sync/uuid-fields.cjs");
const {validateGraph}=require("./shift-intents.cjs");
const fail=()=>{throw Object.assign(Error("This shift is closed or unavailable. Refresh the shift before signing in."),{code:"ESHIFT_SESSION_CLOSED",table:"shift_sessions"});};
const uuid=value=>typeof value==="string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);

// For a new join only. No network read under SQL locks. An actual network
// outage leaves the registered till's existing offline policy in charge.
async function verifyOnline(cloud,branchId,shiftId,online=true,opening=false){
  const check=cloud.captureSyncScope(branchId);
  check();
  if(online){
    let graph;
    try{graph=await cloud.shiftGraph({branchId,shiftId,compareRetained:true});}
    catch(error){
      check();
      const code=error?.code??error?.cause?.code;
      // A delayed acknowledgement might also mean the opening has reached
      // the server and closed there. Only explicit absence can use our
      // unacknowledged frozen opening while online.
      if(opening && error?.status===400 && code==="P0001" && error.message==="SYNC_SHIFT_GRAPH_MISSING")return check;
      if(error?.status || !["ETIMEDOUT","ENETUNREACH","ECONNRESET","ENOTFOUND","EAI_AGAIN","ECONNREFUSED","UND_ERR_CONNECT_TIMEOUT"].includes(code))throw error;
      return check;
    }
    check();
    const parent=validateGraph(graph,branchId,shiftId,{allowUnclosed:true}).get("shifts")[0];
    if(parent.status!=="OPEN" || parent.closed_at!=null || (parent.state!=null && parent.state!=="ACTIVE") || graph.graphToken!==null)fail();
  }
  return check;
}

async function preflight(repository,ops,scope){
  if(!repository.sessionGuard || !ops.some(op=>op.table==="shift_sessions"))return;
  const shifts=new Set();
  for(const op of ops){
    if(op.table!=="shift_sessions")continue;
    if(!["insert","upsert"].includes(op.kind))fail();
    for(const row of op.rows??[op.values]){
      if(!uuid(row?.id)||!uuid(row.shift_id)||!scope.branchId||recordId(row.store_id)!==recordId(scope.branchId))fail();
      if(row.signed_out_at==null)shifts.add(recordId(row.shift_id));
    }
  }
  if(!shifts.size)return;
  if(shifts.size!==1)fail();
  const shift=[...shifts][0];
  // A newly opened local shift can legitimately be waiting for the first
  // upload. Its identity must still be open locally under the write lock.
  const result=await repository.pool().request().input("shift",shift).input("branch",scope.branchId)
    .query(`SELECT TOP(1) shift.id,CASE WHEN EXISTS(SELECT 1 FROM dbo.sync_change_journal j
      INNER JOIN dbo.pos_sync_shift_openings o ON o.branch_id=j.branch_id AND o.aggregate_id=j.aggregate_id
      WHERE o.shift_id=shift.id AND j.branch_id=@branch AND j.entity_type='shifts' AND j.acknowledged_at IS NULL
        AND j.operation IN('insert','update') AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id ELSE '{}' END,'$.id'))=shift.id)
      THEN 1 ELSE 0 END AS opening FROM dbo.shifts shift
      WHERE shift.id=@shift AND shift.store_id=@branch AND shift.closed_at IS NULL AND shift.status='OPEN' AND COALESCE(shift.state,'ACTIVE')='ACTIVE'`);
  if(!result.recordset?.length)fail();
  return repository.sessionGuard(scope.branchId,shift,result.recordset[0].opening===1);
}

async function assertLocal(repository,tx,row,branch){
  const result=await new (repository.connectionManager.sql().Request)(tx)
    .input("shift",row.shift_id).input("branch",branch).input("session",row.id).input("joining",row.signed_out_at==null?1:0)
    .query(`SELECT TOP(1) s.id FROM dbo.shifts s WITH(UPDLOCK,HOLDLOCK)
      LEFT JOIN dbo.shift_sessions prior WITH(UPDLOCK,HOLDLOCK) ON prior.id=@session
      WHERE s.store_id=@branch AND s.id=@shift
        AND (prior.id IS NULL OR (prior.store_id=s.store_id AND prior.shift_id=s.id))
        AND ((@joining=1 AND s.status='OPEN' AND s.closed_at IS NULL AND COALESCE(s.state,'ACTIVE')='ACTIVE' AND prior.signed_out_at IS NULL)
          OR (@joining=0 AND prior.id IS NOT NULL))`);
  if(result.recordset?.length!==1)fail();
}
module.exports={preflight,assertLocal,verifyOnline};
