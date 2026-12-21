import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { subject } from "@/lib/sync-subject";
import { sameBranchId } from "@/lib/branch-id";
import { effectiveTimeZone } from "@/lib/time-zone";

type Activity = { day: string; items: {table:string;pending:number;failed:number}[]; pending: number; failed: number };
type Transfer = {table:string;day:string;direction:"push"|"pull"|"recover";count:number};
export type DailyReport = {ok: true; branchId: string; rows: Activity[]; older: boolean;active?:Transfer[]} | {ok: false; code: string};
const formatDay = new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
const actions = {push:"Sending",pull:"Receiving",recover:"Recovering"};

export function DailySyncProgress({branchId,read,revision,pending,active,workRevision,onFailure}: {
  branchId:string; read:(before:string|null,zone?:string)=>Promise<DailyReport>; revision:number;
  pending:number|null;active:boolean;workRevision?:number;onFailure:(code:string|null)=>void;
}) {
  const [report,setReport]=useState<DailyReport>();
  const [live,setLive]=useState<{revision?:number;items:Transfer[]}>();
  const [pages,setPages]=useState<string[]>([]);
  const [queueTick,setQueueTick]=useState(0);
  const refreshTimer=useRef<number | null>(null);
  const lastWork=useRef(workRevision);
  const before=pages.at(-1)??null;
  const zone=effectiveTimeZone();
  // A live read only groups the current page's dates in Main. It never
  // queries SQL or restarts a worker. An old page cannot reappear on reply.
  useEffect(()=>{
    if(!active)return;
    let current=true;
    void read("active",zone).then(next=>{
      if(current && next.ok && sameBranchId(next.branchId,branchId))
        setLive({revision:workRevision,items:next.active??[]});
    }).catch(()=>{if(current)setLive(undefined);});
    return ()=>{current=false;};
  },[active,workRevision,branchId,zone,read]);
  // A page can finish before the coordinator publishes its next total.
  // Collapse bursts and never poll SQL while the worker is idle.
  useEffect(()=>()=>{
    if(refreshTimer.current!==null)window.clearTimeout(refreshTimer.current);
    refreshTimer.current=null;
  },[]);
  useEffect(()=>{
    if(lastWork.current===workRevision)return;
    lastWork.current=workRevision;
    if(pending===0||refreshTimer.current!==null)return;
    refreshTimer.current=window.setTimeout(()=>{
      refreshTimer.current=null;
      setQueueTick(value=>value+1);
    },600);
  },[workRevision,pending]);
  useEffect(()=>{
    if(pending===0){setReport(undefined);return;}
    let current=true;
    const load=async()=>{
      try {
        const next=await read(before,zone);
        if (!current) return;
        if(next.ok && !sameBranchId(next.branchId,branchId))throw new Error();
        onFailure(next.ok ? null : next.code);
        setReport(next);
      } catch {
        if(current){onFailure("UNAVAILABLE");setReport({ok:false,code:"UNAVAILABLE"});}
      }
    };
    const timer=window.setTimeout(()=>void load(),120);
    return ()=>{current=false;window.clearTimeout(timer);};
  },[read,branchId,before,revision,pending,zone,onFailure,queueTick]);
  const rows=pending!==0 && report?.ok?report.rows:[];
  const older=rows.at(-1)?.day;
  const items=new Map<string,{day:string;table:string;pending:number;transfer?:Transfer}>();
  if(active && live && live.revision===workRevision){
    for(const transfer of live.items)
      items.set(transfer.day+"/"+transfer.table,{day:transfer.day,table:transfer.table,pending:0,transfer});
  }
  for(const row of rows)for(const item of row.items){
    const key=row.day+"/"+item.table;
    const entry=items.get(key);
    if(entry)entry.pending=item.pending;
    else items.set(key,{day:row.day,table:item.table,pending:item.pending});
  }
  if(!items.size && !before)return null;
  return <section aria-label="Sync by date" className="min-w-0 space-y-2">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="flex items-center gap-2 text-sm font-semibold"><CalendarDays className="size-4 text-primary" />Sync by date</h4>
      {before || (report?.ok && report.older) ? <div className="flex gap-1">
        <Button type="button" size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={!report?.ok||!report.older||!older}
          onClick={()=>{if(older){setReport(undefined);setPages([...pages,older]);}}}><ChevronLeft/>Older</Button>
        <Button type="button" size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={!before}
          onClick={()=>{setReport(undefined);setPages(pages.slice(0,-1));}}>Newer<ChevronRight/></Button>
      </div>:null}
    </header>
    <div className="max-h-72 overflow-y-auto rounded-xl border bg-card">
      {items.size?<table className="w-full table-fixed text-left text-xs tabular-nums [overflow-wrap:anywhere]">
        <thead className="sticky top-0 bg-muted text-muted-foreground"><tr>
          <th scope="col" className="w-[30%] p-3 font-medium">Record date</th>
          <th scope="col" className="py-3 font-medium">Data</th>
          <th scope="col" className="w-[34%] p-3 text-right font-medium">Status</th>
        </tr></thead>
        <tbody>{[...items].map(([key,item])=><tr key={key} className={item.transfer?"border-t bg-primary/5":"border-t"}>
          <th scope="row" className="p-3 font-medium">{item.day?
            <time dateTime={item.day}>{formatDay.format(new Date(item.day))}</time>:"Undated"}</th>
          <td className="py-3">{subject(item.table)}</td>
          <td className="p-3 text-right">
            {item.transfer?<div className="font-semibold text-primary">{actions[item.transfer.direction]} · {item.transfer.count.toLocaleString()}</div>:null}
            {item.pending>0?<div>{item.pending.toLocaleString()} pending</div>:null}
          </td>
        </tr>)}</tbody>
      </table>:<p className="p-3 text-xs text-muted-foreground">No older changes waiting.</p>}
    </div>
  </section>;
}
