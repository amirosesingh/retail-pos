import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { subject } from "@/lib/sync-subject";
import { sameBranchId } from "@/lib/branch-id";

type Activity = { day: string; items: {table:string;pending:number;failed:number}[]; pending: number; failed: number };
export type DailyReport = {ok: true; branchId: string; rows: Activity[]; older: boolean} | {ok: false; code: string};
const formatDay = new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});

export function DailySyncProgress({branchId,read,revision,onFailure}: {
  branchId:string; read:(before:string|null)=>Promise<DailyReport>; revision:number; onFailure:(code:string|null)=>void;
}) {
  const [report,setReport]=useState<DailyReport>();
  const [pages,setPages]=useState<string[]>([]);
  const before=pages.at(-1)??null;
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      try {
        const next=await read(before);
        if (!active) return;
        if(next.ok && !sameBranchId(next.branchId,branchId))throw new Error();
        onFailure(next.ok ? null : next.code);
        setReport(next);
      } catch {
        if(active){onFailure("UNAVAILABLE");setReport({ok:false,code:"UNAVAILABLE"});}
      }
    };
    const timer=window.setTimeout(()=>void load(),120);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[read,branchId,before,revision,onFailure]);
  if(report?.ok===false)return null;
  const rows=report?.ok?report.rows:[];
  const older=rows.at(-1)?.day;
  if(report?.ok && !rows.length && !before)return null;
  return <section aria-label="Pending by date" className="min-w-0 space-y-2">
    <header className="flex items-center justify-between gap-2">
      <h4 className="flex items-center gap-2 text-sm font-semibold"><CalendarDays className="size-4 text-primary" />Pending by date</h4>
      <div className="flex gap-1">
        {before || (report?.ok && report.older) ? <>
          <Button type="button" size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={!report?.ok||!report.older||!older}
            onClick={()=>{if(older){setReport(undefined);setPages([...pages,older]);}}}><ChevronLeft/>Older</Button>
          <Button type="button" size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={!before}
            onClick={()=>{setReport(undefined);setPages(pages.slice(0,-1));}}>Newer<ChevronRight/></Button>
        </>:null}
      </div>
    </header>
    <div className="overflow-hidden rounded-xl border bg-card">
      {!report||!rows.length?<p role="status" className="p-4 text-sm text-muted-foreground">
        {!report?"Checking activity…":"No older changes waiting."}
      </p>:<div className="max-h-72 overflow-y-auto">
        <table className="w-full table-fixed text-left text-xs tabular-nums [overflow-wrap:anywhere]">
          <thead className="sticky top-0 bg-muted text-muted-foreground"><tr>
            <th scope="col" className="w-[30%] p-3 font-medium">Date saved</th>
            <th scope="col" className="py-3 font-medium">Data</th>
            <th scope="col" className="w-[27%] p-3 text-right font-medium">Pending</th>
          </tr></thead>
          {rows.map(row=><tbody key={row.day} className="border-t">
            {row.items.map((item,i)=><tr key={item.table} className="hover:bg-muted/35">
              {!i?<th scope="rowgroup" rowSpan={row.items.length} className="p-3 align-top font-medium">
                <time dateTime={row.day}>{formatDay.format(new Date(row.day))}</time>
              </th>:null}
              <td className="py-3">{subject(item.table)}
              </td>
              <td className="p-3 text-right font-semibold">{item.pending.toLocaleString()}</td>
            </tr>)}
          </tbody>)}
        </table>
      </div>}
    </div>
  </section>;
}
