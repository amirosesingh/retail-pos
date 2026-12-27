import { useId, useState } from "react";
import { ChevronDown, RotateCw } from "lucide-react";
import { subject } from "@/lib/sync-subject";

export type RecoveryRun = {
  branchId:string;
  table?:string;
  running:boolean;
  phase:"downloading"|"applying"|"checking"|"paused"|"waiting"|"blocked"|"held"|"complete";
  total:number;
  verified:number;
  rows?:number;
  pages?:number;
  restored?:number;
  holds:{table:string;code:string;reason:string;waiting?:string[]}[];
};

const phases = {
  downloading:"Receiving records", applying:"Checking local records", checking:"Comparing both copies",
  paused:"Waiting to resume", waiting:"Waiting to retry", blocked:"Verification stopped",
  held:"Recovery pending", complete:"Table checks complete",
};

export function RecoveryProgress({run,paused}:{run:RecoveryRun;paused:boolean}) {
  const [open,setOpen]=useState(true);
  const id=useId();
  const live=run.running && !paused;
  const phase=paused?"Paused":phases[run.phase];
  const remaining=Math.max(0,run.total-run.verified);
  return <section aria-label="Recovery" className="min-w-0 rounded-xl border bg-muted/25 p-3 text-sm [overflow-wrap:anywhere]">
    <button type="button" aria-label={open?"Hide recovery details":"Show recovery details"} aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}
      className="flex min-h-9 w-full flex-wrap items-center gap-2 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-ring">
      <RotateCw aria-hidden className={live?"size-4 animate-spin text-primary motion-reduce:animate-none":"size-4 text-muted-foreground"}/>
      <span className="font-semibold">Recovery</span>
      <span className="min-w-0 flex-1 text-xs text-muted-foreground" role="status">{phase}</span>
      <ChevronDown aria-hidden className={open?"size-4 rotate-180":"size-4"}/>
    </button>
    <div hidden={!open} id={id} className="space-y-2 pt-1">
      <div className="flex flex-wrap justify-between gap-1 text-xs tabular-nums">
        <span>{run.verified} of {run.total} tables verified</span>
        {!!remaining && <span>{remaining} remaining</span>}
      </div>
      <div role="progressbar" aria-label="Verified tables" aria-valuenow={run.verified} aria-valuemin={0} aria-valuemax={run.total}
        className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none"
          style={{width:String(100*run.verified/run.total)+"%"}}/>
      </div>
      {run.table && (run.running || ["paused","blocked","waiting"].includes(run.phase)) &&
        <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs">
          <strong>{subject(run.table)}</strong>
          {!!run.pages && <span className="tabular-nums text-muted-foreground">{run.rows?.toLocaleString()} checked · {run.restored?.toLocaleString()} restored this pass</span>}
        </div>}
      {!!run.holds.length && <ul className="max-h-40 space-y-1 overflow-y-auto text-xs">
        {run.holds.map(item=><li key={item.table} className="flex flex-wrap justify-between gap-x-2 text-amber-800 dark:text-amber-300">
          <strong>{subject(item.table)}</strong><span>{item.reason}</span>
          {!!item.waiting?.length && <details className="min-w-0 basis-full text-foreground">
            <summary className="cursor-pointer rounded-md py-2 font-medium focus-visible:ring-2 focus-visible:ring-ring">
              {item.waiting.length} linked {item.waiting.length===1?"table":"tables"} waiting
            </summary>
            <ul className="list-inside list-disc space-y-1 pb-2 text-muted-foreground">
              {item.waiting.map(table=><li key={table}>{subject(table)}</li>)}
            </ul>
          </details>}
        </li>)}
      </ul>}
      <p className="text-xs leading-relaxed text-muted-foreground">{paused
        ? "Saved progress is retained. Resume to continue synchronization."
        : run.phase==="blocked" ? "Open Database errors to check the branch or missing record. No progress was saved for that page."
        : run.phase==="held" ? "Saved work is protected. Linked tables wait for verification. See Database errors for details."
        : run.phase==="waiting" || run.phase==="paused" ? "The POS will recheck the connection and resume from saved progress."
        : "Closing this panel keeps recovery running. Pause sync stops both tasks."}</p>
    </div>
  </section>;
}
