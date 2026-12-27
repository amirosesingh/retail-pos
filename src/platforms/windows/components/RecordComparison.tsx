import { Fragment, useEffect, useRef, useState } from "react";
import { ChevronDown, ArrowUpRight, RefreshCw } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { subject } from "@/lib/sync-subject";
import { formatDateTime } from "@/lib/time-zone";
import type { Entry } from "./recovery-problems";

type Row = {
  reference:string; at:string|null; side:"pc"|"cloud"|"both";
  differences:{field:string;pc?:string;cloud?:string}[];
};
type Result = {ok:false} | {ok:true; restricted:true} | {
  ok:true; restricted?:false; items:Row[]; table:string; phase:"pc"|"cloud"; checked:number; next:string|null;
};
export type CompareReader = (options:{recordTable:string;cursor:string|null})=>Promise<Result>;

function destination(name:string) {
  if(name.startsWith("shift") || name==="drawer_events")return ["/shifts","Shifts"] as const;
  if(name.startsWith("purchase_order"))return ["/purchasing","Purchasing"] as const;
  if(name==="suppliers")return ["/suppliers","Suppliers"] as const;
  if(name==="promotions")return ["/promotions","Promotions"] as const;
  if(name.startsWith("coupon_") || name==="issued_vouchers")return ["/coupons","Coupons"] as const;
  if(name.startsWith("product") || name==="uom_units")return ["/inventory","Inventory"] as const;
  if(name.startsWith("stock_"))return ["/stock-operations","Stock operations"] as const;
  if(name.startsWith("booking"))return ["/bookings","Bookings"] as const;
  if(name==="payment_types")return ["/settings/payment-methods","Payment methods"] as const;
  if(["sales","sale_items","payment_transactions","held_orders"].includes(name))return ["/receipts","Bill history"] as const;
  if(["authorization_requests","authorization_log"].includes(name))return ["/approvals","Approvals"] as const;
  if(["audit_logs","system_audit_logs","activity_events","offline_sync_audit_log"].includes(name))return ["/audit","Audit trail"] as const;
  if(["staff_roles","user_roles","cashiers","app_users"].includes(name))return ["/staff","Staff"] as const;
}

function RecordRows({rows}:{rows:Row[]}) {
  const [open,setOpen]=useState<number|null>(null);
  return <table className="w-full table-fixed text-left text-xs tabular-nums [overflow-wrap:anywhere]">
    <thead className="bg-muted"><tr><th className="w-[38%] p-2">Date and record</th>
      <th>This PC</th><th>Cloud</th><th className="w-[46px]"><span className="sr-only">Compare</span></th></tr></thead>
    <tbody>{rows.map(({reference,at,side,differences},i)=><Fragment key={i}>
      <tr className="border-t"><th className="p-1.5">{at?formatDateTime(new Date(at)):"Date unavailable"}
        <span className="block font-normal text-muted-foreground">{reference}</span></th>
        <td>{side==="cloud"?"Unmatched":"Present"}</td><td>{side==="pc"?"Unmatched":"Present"}</td>
        <td><Button type="button" size="icon" variant="ghost" className="size-9" aria-expanded={open===i}
          aria-label={"Compare record "+reference} onClick={()=>setOpen(open===i?null:i)}>
          <ChevronDown className={open===i?"rotate-180":""} aria-hidden="true"/></Button></td>
      </tr>
      {open===i && (side!=="both"?<tr><td colSpan={4} className="p-2 text-muted-foreground">
        No match in the other snapshot. Check pending work and branch access before any correction.
      </td></tr>:differences.map(pair=><tr key={pair.field} className="bg-amber-500/10 border-t">
        <th className="p-2 font-medium">{subject(pair.field)}</th>
        {pair.pc===undefined?<td colSpan={3}>Different · protected</td>:<><td>{pair.pc}</td><td colSpan={2}>{pair.cloud}</td></>}
      </tr>))}
    </Fragment>)}</tbody>
  </table>;
}

type Scan={phase:"idle"|"reading"|"more"|"done"|"protected"|"failed";pc:number;cloud:number;cursor:string|null;rows:Row[];prior:number};
const start:Scan={phase:"idle",pc:0,cloud:0,cursor:null,rows:[],prior:0};
const pageSize=10;
const batchThreshold=100;
function Details({entry,read,recovering}:{entry:Entry;read:CompareReader;recovering:boolean}) {
  const [scan,setScan]=useState(start);
  const [offset,setOffset]=useState(0);
  const [filter,setFilter]=useState<"both"|"all">("both");
  const request=useRef(0);
  useEffect(()=>()=>{request.current++;},[]);
  const {table}=entry;
  const link=destination(table);
  const rows=scan.rows.filter(row=>filter==="all" || row.side==="both");
  const changed=scan.rows.filter(row=>row.side==="both").length;
  const reading=scan.phase==="reading";
  const replace=scan.phase==="more" && scan.rows.length>=batchThreshold;
  async function compare(){
    if(reading || recovering)return;
    const id=++request.current;
    let next=scan.phase==="more"?scan:start;
    if(next===start || replace){setOffset(0);setFilter("both");}
    if(replace)next={...next,prior:next.prior+next.rows.length,rows:[]};
    setScan({...next,phase:"reading"});
    try {
      // One bounded page per request. Pause at useful intervals. No
      // polling when the table closes or during an ordinary status refresh.
      for(let i=0;i<12;i++){
        const result=await read({recordTable:table,cursor:next.cursor});
        if(request.current!==id)return;
        if(!result.ok)throw Error();
        if(result.restricted){setScan({...start,phase:"protected"});return;}
        if(result.table!==table || !Array.isArray(result.items) || result.items.length>500 ||
          result.next!==null && (!result.next || result.next===next.cursor))throw Error();
        next={...next,[result.phase]:next[result.phase]+result.checked,
          cursor:result.next,rows:[...next.rows,...result.items],phase:result.next?"more":"done"};
        if(!result.next || next.rows.length>=batchThreshold)break;
        setScan({...next,phase:"reading"});
      }
      setScan(next);
    } catch {
      if(request.current===id)setScan({...start,phase:"failed"});
    }
  }
  return <div className="space-y-2 bg-muted/25 p-2.5 text-xs">
    {entry.reason && <p className="font-medium">{entry.reason}</p>}
    {table==="shifts"?<p>Use the shift review above to compare each closing and choose a source when available.</p>:
      <>
        {scan.phase==="protected"?<p>This table has a separate access or history policy. Only the comparison summary is available here.</p>:<>
          <p>Read-only comparison by record ID. Pending uploads and changes during the check can affect the results.</p>
          {recovering && <p role="status">Recovery is checking this table. Wait for it to finish before starting a comparison.</p>}
          {scan.phase==="failed" && <p role="alert">Comparison incomplete. Check this till’s connection and access, then try again.</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span role="status">{reading?"Checking… ":""}{scan.pc+scan.cloud>0 && "Cloud records checked "+scan.cloud+" · PC keys scanned "+scan.pc}</span>
            {reading?<Button type="button" size="sm" variant="outline" onClick={()=>{request.current++;setScan(start);setOffset(0);}}>Stop comparison</Button>:
              <Button type="button" size="sm" variant="outline" disabled={recovering} onClick={()=>void compare()}><RefreshCw aria-hidden="true"/>
              {scan.phase==="more"?"Check next batch":scan.phase==="idle"?"Compare records":"Compare again"}</Button>}
          </div>
          {scan.phase==="more" && <p>Partial results. {replace?"The next batch replaces these rows.":"Continue to check the remaining pages."}</p>}
          {scan.prior>0 && <p>Showing this batch only. Earlier batches had {scan.prior} different or unmatched records.</p>}
          {(scan.rows.length>0 || scan.phase==="done") && <>
            <div className="flex flex-wrap gap-1">{(["both","all"] as const).map(kind=>
              <Button key={kind} size="sm" type="button" aria-pressed={filter===kind} variant={filter===kind?"secondary":"ghost"}
                onClick={()=>{setOffset(0);setFilter(kind);}}>
                {kind==="both"?"Different · "+changed:"Include unmatched · "+scan.rows.length}
              </Button>)}</div>
            {rows.length?<RecordRows key={filter+offset} rows={rows.slice(offset,offset+pageSize)}/>:
              <p>No differing fields found for matching IDs in this batch.</p>}
            {rows.length>pageSize && <div className="flex flex-wrap items-center justify-between gap-1">
              <Button type="button" variant="outline" size="sm" disabled={!offset} onClick={()=>setOffset(offset-pageSize)}>Previous</Button>
              <span>{offset+1}–{Math.min(offset+pageSize,rows.length)} of {rows.length}</span>
              <Button type="button" variant="outline" size="sm" disabled={offset+pageSize>=rows.length} onClick={()=>setOffset(offset+pageSize)}>Next</Button>
            </div>}
          </>}
        </>}
      </>}
    {link && <Link className="inline-flex items-center gap-1 py-1 font-medium text-primary underline" to={link[0]}>
      Open {link[1]}<ArrowUpRight aria-hidden="true" className="size-3.5"/></Link>}
  </div>;
}

export function RecordComparison({entries,read,recovering}:{entries:Entry[];read?:CompareReader;recovering?:string}){
  const [selected,setSelected]=useState<string|null>(null);
  return <table className="w-full table-fixed text-left text-xs tabular-nums [overflow-wrap:anywhere]">
    <thead className="bg-muted"><tr><th className="w-[42%] p-2">Table</th><th>This PC</th><th>Cloud</th>
      {read && <th className="w-[46px]"><span className="sr-only">Details</span></th>}</tr></thead>
    <tbody>{entries.map(entry=>{
      const label=subject(entry.table),open=selected===entry.table;
      return <Fragment key={entry.table}>
        <tr className="border-t"><th className="p-1.5 font-medium">{label}</th>
          <td>{entry.local??"—"}</td><td>{entry.cloud??"—"}</td>
          {read && <td><Button size="icon" type="button" variant="ghost" className="size-9" aria-expanded={open}
            aria-label={"Inspect "+label} onClick={()=>setSelected(open?null:entry.table)}>
            <ChevronDown aria-hidden="true" className={open?"rotate-180":""}/></Button></td>}
        </tr>
        {read && open && <tr><td colSpan={4}><Details key={entry.table} entry={entry} read={read} recovering={recovering===entry.table}/></td></tr>}
      </Fragment>;
    })}</tbody>
  </table>;
}
