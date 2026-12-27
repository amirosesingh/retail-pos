"use strict";
const {recordId} = require("./uuid-fields.cjs");
const {amountProjection} = require("./verifier.cjs");
const {difference} = require("./recovery-transitions.cjs");
const {readPage} = require("./page-policy.cjs");

const fields = {
  authorization_requests:["requested_amount","approved_amount"],
  activity_events:["amount"],
};
const fail = () => {throw Object.assign(Error("The amount comparison could not be verified."),{code:"ELEGACY_RECOVERY_AMOUNT"});};
const uuid = value => typeof value==="string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

// Read one authorized snapshot page, then compare by primary key in a short
// local transaction. Return only differing amounts, never approval payloads.
async function compareAmounts(service,name,cursor=null) {
  if (!Object.hasOwn(fields,name) || cursor!==null && (typeof cursor!=="string" || !cursor || cursor.length>512)) fail();
  const capture=service.capture(true);
  const {branchId}=capture.context;
  const table=service.registry.tables.find(t=>t.cloudTable===name && t.sqlServerTable===name);
  if(!table || !branchId || capture.approval.branchId!==branchId) fail();
  const assertScope=service.cloud.captureSyncScope(branchId);
  const check=()=>{service.assertCurrent(capture);assertScope();};
  check();
  const {batch}=await readPage(limit=>{
    check();
    return service.cloud.bootstrapPage({table:name,branchId,historyDays:7300,cursor,limit});
  },100,{table:name});
  check();
  const next=batch?.cursor??null, rows=batch?.rows;
  if(!Array.isArray(rows)||rows.length>100 || next!==null && (!rows.length||typeof next!=="string"||!next||next.length>512||next===cursor))fail();
  const inside=row=>recordId(row.store_id)===branchId &&
    (name!=="activity_events" || row.branch_id==null || recordId(row.branch_id)===branchId);
  const ids=new Set();
  for(const row of rows){
    if(!row || !inside(row) || !uuid(row.id) || ids.has(recordId(row.id)) || fields[name].some(field=>
        !Object.hasOwn(row,field) || row[field]!==null && !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(String(row[field]))))fail();
    ids.add(recordId(row.id));
  }
  const items=await service.atomic(capture,async(tx,scope)=>{
    check();
    const amountColumns=table.columns.filter(c=>fields[name].includes(c.cloudColumn));
    if(amountColumns.length!==fields[name].length || scope.branchId!==branchId)fail();
    const projection=amountProjection({cloudTable:name,columns:amountColumns},"saved");
    const result=await service.query(tx,`SELECT saved.id,saved.store_id,saved.created_at,
      ${name==="activity_events"?"saved.branch_id":"saved.value_unit"},${projection}
      FROM dbo.[${name}] saved WHERE saved.store_id=@branch AND saved.id IN
        (SELECT CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids))`,
      {branch:branchId,ids:JSON.stringify([...ids])});
    check();
    const local=new Map(result.recordset.map(row=>[recordId(row.id),row]));
    return rows.flatMap(row=>{
      const id=recordId(row.id), saved=local.get(id);
      if(!saved)return [];
      if(!inside(saved))fail();
      const changed=difference({...table,columns:amountColumns},saved,row);
      if(!changed.length)return [];
      const stamp=new Date(saved.created_at);
      return [{id,table:name,at:saved.created_at && Number.isFinite(+stamp)?stamp.toISOString():null,
        differences:changed.map(field=>({field,pc:saved[field]==null?null:String(saved[field]),cloud:row[field]==null?null:String(row[field]),
          pcUnit:saved.value_unit==="percent"?"%":"",cloudUnit:row.value_unit==="percent"?"%":""}))}];
    });
  });
  check();
  return {items,next};
}
module.exports={compareAmounts};
