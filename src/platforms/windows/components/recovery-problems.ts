import {subject} from "@/lib/sync-subject";
import type {RecoveryRun} from "./RecoveryProgress";

const closingTables=new Set(["shifts","shift_cash_counts","shift_reconciliations","shift_close_events","shift_notifications","shift_variance_alerts"]);
export function closingHold(holds:RecoveryRun["holds"]=[]){
  return holds.some(hold=>closingTables.has(hold.table) && hold.code==="ELOCAL_PENDING_UNVERIFIED");
}
export function recoveryProblems(holds:RecoveryRun["holds"]=[]){
  return holds.map(hold=>subject(hold.table)+" · "+hold.reason);
}

type Count = { table:string; local:string; cloud:string };
export type Entry = Partial<Count> & {table:string; reason?:string};
export function comparisonList(counts:Count[],holds:RecoveryRun["holds"]=[],conflicts:string[]=[]){
  const entries=new Map<string,Entry>();
  const add=(table:string,reason?:string)=>{
    if (!table || entries.has(table)) return;
    entries.set(table,{table,reason});
  };
  for(const hold of holds)add(hold.table,hold.reason);
  for(const table of conflicts)add(table,"Saved conflict");
  for(const row of counts)entries.set(row.table,{...entries.get(row.table),...row});
  for(const hold of holds)for(const table of hold.waiting??[])add(table,"Waiting for "+subject(hold.table));
  return [...entries.values()];
}
