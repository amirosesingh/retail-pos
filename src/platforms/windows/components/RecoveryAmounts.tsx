import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

export type AmountTable = "authorization_requests" | "activity_events";
type Pair = { field:string; pc:string|null; cloud:string|null; pcUnit:string; cloudUnit:string };
type Row = { id:string; at:string|null; table:AmountTable; differences:Pair[] };
type Response = {ok:boolean;items:Row[];next:string|null};
type Reader = (query:{amountTable:AmountTable;cursor:string|null})=>Promise<Response>;
const amount = (n:string|null,unit:string) => n==null?"Not recorded":n.replace(/(\.\d*?)0+$/,"$1").replace(/\.$/,"")+unit;
const labels: Record<string,string> = {requested_amount:"Requested",approved_amount:"Approved",amount:"Amount"};

// A difference in an approval or an activity record is evidence. A sync
// decision cannot change a manager's approval or rewrite an event.
export function RecoveryAmounts({table,read}:{table:AmountTable;read:Reader}){
  const [rows,setRows]=useState<Row[]>([]);
  const [expanded,setExpanded]=useState<string|null>(null);
  const [status,setStatus]=useState<"loading"|"done"|"failed"|"more">("loading");
  const [page,setPage]=useState({cursor:null as string|null});
  const [next,setNext]=useState<string|null>(null);
  useEffect(()=>{
    let active=true;
    void (async()=>{
      const collected=new Map<string,Row>(),seen=new Set<string>();
      let cursor=page.cursor;
      for(let i=0;i<5;i++){
        if (!active) return;
        const result=await read({amountTable:table,cursor});
        if (!active) return;
        if(!result.ok || !Array.isArray(result.items) || result.items.some(row=>row.table!==table ||
            !row.id || !row.differences?.length || row.differences.some(pair=>!Object.hasOwn(labels,pair.field))))throw Error();
        for(const row of result.items)collected.set(row.id,row);
        cursor=result.next;
        if(cursor===null) break;
        if(!cursor||cursor===page.cursor||seen.has(cursor))throw Error();
        seen.add(cursor);
        if(collected.size>=10)break;
      }
      if(active){
        setRows(old=>[...new Map([...old,...collected.values()].map(row=>[row.id,row])).values()]);
        setNext(cursor);setStatus(cursor?"more":"done");
      }
    })().catch(()=>{if(active){setStatus("failed");setRows([]);setExpanded(null);}});
    return ()=>{active=false;};
  },[read,table,page]);
  const name=table==="authorization_requests"?"Approval requests":"Activity";
  return <section aria-label={name} className="space-y-2 rounded-xl border p-3 text-xs">
    <h4 className="text-sm font-medium">{name}</h4>
    {status==="loading" && <p role="status">Comparing amounts…</p>}
    {status==="done" && !rows.length && <p>No differences in amounts for matching records.</p>}
    {status==="failed" && <p role="alert">Unable to verify the comparison. Both records are preserved.</p>}
    {rows.length>0 && <>
      <p>{table==="authorization_requests"?"Check the original request in Approvals. Sync cannot approve a different amount.":"Activity is read-only. Check the original transaction."}</p>
      <table className="w-full table-fixed text-left tabular-nums [overflow-wrap:anywhere]">
        <thead><tr className="bg-muted"><th className="w-[40%] p-2">Date and record</th><th colSpan={2}>Difference</th><th className="w-11"><span className="sr-only">Actions</span></th></tr></thead>
        {rows.map(row=><tbody key={row.id}>
          <tr className="border-t"><th className="py-2">{row.at?new Date(row.at).toLocaleString():"Unknown date"}
            <div className="font-normal text-muted-foreground">{row.id.slice(0,8)}</div></th>
            <td colSpan={2}>{row.differences.map(pair=>labels[pair.field]).join(", ")}</td>
            <td><Button type="button" variant="ghost" size="icon" className="size-9" aria-expanded={expanded===row.id}
              title="Compare differences" aria-label={"Compare "+name+" · "+row.id.slice(0,8)}
              onClick={()=>setExpanded(expanded===row.id?null:row.id)}>
              <ChevronDown aria-hidden="true" className={expanded===row.id?"rotate-180":""}/>
            </Button></td></tr>
          {expanded===row.id && <tr><th>Field</th><th>This PC</th><th>Cloud</th><td/></tr>}
          {expanded===row.id && row.differences.map(pair=><tr key={pair.field} className="bg-amber-500/10">
            <th className="py-2">{labels[pair.field]}</th><td>{amount(pair.pc,pair.pcUnit)}</td><td>{amount(pair.cloud,pair.cloudUnit)}</td><td/>
          </tr>)}
        </tbody>)}
      </table>
    </>}
    {(status==="more"||status==="failed") && <Button size="sm" variant="outline" onClick={()=>{
      setStatus("loading");setPage({cursor:status==="failed"?null:next});
    }}>{status==="failed"?"Compare again":"Check more records"}</Button>}
  </section>;
}
