import {subject} from "@/lib/sync-subject";
import type {RecoveryRun} from "./RecoveryProgress";

const closingTables=new Set(["shifts","shift_cash_counts","shift_reconciliations","shift_close_events","shift_notifications","shift_variance_alerts"]);
export function closingHold(holds:RecoveryRun["holds"]=[]){
  return holds.some(hold=>closingTables.has(hold.table) && hold.code==="ELOCAL_PENDING_UNVERIFIED");
}
export function recoveryProblems(holds:RecoveryRun["holds"]=[]){
  return holds.map(hold=>subject(hold.table)+" · "+hold.reason);
}
