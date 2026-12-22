import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";
import * as XLSX from "xlsx";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { checkSheetGroup, sheetGroups, type SheetGroup } from "@/core/api/catalogue-update";
import { catalogueWorkbook } from "@/lib/catalogue-update-workbook";
import { labels, planCatalogueUpdate, type Field, type SheetAccess, type SheetRow, type SheetScope } from "@/lib/catalogue-update";
import type { Product } from "@/core/types/pos-types";
import { requestBackgroundRefresh } from "@/lib/background-refresh";
import { sessionEpoch } from "@/lib/session-epoch";
import { effectiveTimeZone, posDateTimeInput } from "@/lib/time-zone";
import type { CostTiming } from "@/lib/effective-cost";
import { CostDateReview } from "./CostDateReview";
import { useImportWorksheet } from "./use-import-worksheet";
import { parseProductImportFile } from "./product-import-file";

type Props = { products: Product[]; selection: Product[]; branch: string; shop: string; staff: string;
  access: SheetAccess; canExport: boolean; close: () => void };
const pages = 20;
export function CatalogueUpdateDialog({ products, selection, branch, shop, staff, access, canExport, close }: Props) {
  const [epoch] = useState(sessionEpoch);
  const [scope,setScope] = useState<SheetScope>();
  const [chosen,setChosen] = useState(access.allowed);
  const [status,setStatus] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [page,setPage] = useState(0);
  const [review,setReview] = useState<ReturnType<typeof planCatalogueUpdate>>();
  const [groups,setGroups] = useState<SheetGroup[]>([]);
  const [stage,setStage] = useState<"file"|"review"|"cost"|"dates"|"done">("file");
  const [timing,setTiming] = useState<CostTiming>("default");
  const [date,setDate] = useState("");
  const [confirmed,setConfirmed] = useState(0);
  const [attempted,setAttempted] = useState(false);
  const [savedCosts,setSavedCosts] = useState(0);
  const {chooseWorksheet,worksheetDialog} = useImportWorksheet(true);
  const task = useRef<AbortController | null>(null);
  useEffect(()=>()=>task.current?.abort(),[]);
  function download(items: Product[]) {
    if (epoch !== sessionEpoch() || (items.length && !canExport)) return;
    try {
      XLSX.writeFile(catalogueWorkbook(access,chosen,items,branch),items.length ? "catalogue-update.xlsx" : "catalogue-update-template.xlsx");
    } catch(e) {setError((e as Error).message);}
  }
  const run = async (work: (signal: AbortSignal)=>Promise<void>)=>{
    if (task.current || busy) return;
    const action = new AbortController();
    task.current = action;
    setError(""); setBusy(true);
    try { await work(action.signal); }
    catch(e) { if (!action.signal.aborted && (e as Error).name!=="AbortError") setError((e as Error).message); }
    finally {task.current=null;setBusy(false);setStatus("");}
  };
  const upload = (file: File) => run(async signal=>{
    if (!scope) throw Error("Choose where prices apply first.");
    setPage(0);setReview(undefined);setGroups([]);
    const records = await parseProductImportFile(file,p=>setStatus(p.label),chooseWorksheet);
    if (signal.aborted || epoch!==sessionEpoch()) return;
    const result = planCatalogueUpdate(records,products,access,branch);
    setReview(result);
    if (result.issues.length) return;
    if (!result.rows.length) throw Error("No updates found. Fill at least one change column on Updates.");
    const preview = [];
    const planned = sheetGroups(result.rows,branch,staff,scope,epoch);
    for (const group of planned) {
      setStatus("Checking group " + (preview.length+1) + " of " + planned.length);
      preview.push(await checkSheetGroup(group,false,signal));
    }
    setGroups(preview); setStage("review");
  });
  const lookup = useMemo(()=>new Map(groups.flatMap(g=>g.plan.map(p=>[p.id,p] as const))),[groups]);
  const rows = useMemo(()=>review?.rows.filter(r=>r.cost!==undefined ||
    Object.keys(lookup.get(r.product.id)?.changes ?? {}).length) ?? [],[review,lookup]);
  const catalogCount = rows.filter(r=>Object.keys(lookup.get(r.product.id)?.changes ?? {}).length).length;
  const costs = useMemo(()=>rows.flatMap(r=>r.cost===undefined ? [] : [{id:r.product.id,cost:r.product.cost,
    price:lookup.get(r.product.id)?.effectivePrice ?? r.product.price,next:r.cost}]),[rows,lookup]);
  const save = () => run(async signal=>{
    setAttempted(true);
    for(let i=confirmed;i<groups.length;i++) {
      if (groups[i].plan.some(p=>Object.keys(p.changes).length)) {
        setStatus("Saving group " + (i+1) + " of " + groups.length);
        await checkSheetGroup(groups[i],true,signal);
      }
      setConfirmed(i+1);
    }
    if (catalogCount) requestBackgroundRefresh();
    setStage(costs.length ? "cost" : "done");
  });
  const issues = review?.issues ?? [];
  const paging = (n:number)=>n>pages && <div className="flex justify-between items-center text-xs">
    <Button variant="outline" size="sm" disabled={!page} onClick={()=>setPage(page-1)}>Previous</Button>
    {page*pages+1}–{Math.min(n,(page+1)*pages)} of {n}
    <Button variant="outline" size="sm" disabled={(page+1)*pages>=n} onClick={()=>setPage(page+1)}>Next</Button>
  </div>;
  function line(row: SheetRow) {
    const result=lookup.get(row.product.id);
    const values=result?.changes ?? {};
    return <div key={row.line} className="grid min-w-0 gap-1 p-3 text-sm sm:grid-cols-[2fr_3fr]">
      <div><strong>Row {row.line} · {row.product.name}</strong>
        {access.barcode && <p className="text-xs text-muted-foreground">{row.product.barcode}</p>}</div>
      <div>{Object.entries(values).map(([field,v])=><p key={field}>{labels[field as Field]} · {String(result?.before[field as Field] ?? "—")} → <b>{String(v)}</b></p>)}
        {scope==="shared" && values.price!=null && result?.effectivePrice!==values.price &&
          <p className="text-xs">This shop keeps its override · {result?.effectivePrice}</p>}
        {row.cost!==undefined && <p>Purchase cost · {row.product.cost} → {row.cost} · separate review</p>}
      </div>
    </div>;
  }
  const dismiss = ()=>{if(!busy){if(attempted)requestBackgroundRefresh();close();}};
  return <Dialog open onOpenChange={open=>{if(!open)dismiss();}}>
    <DialogContent className="max-h-[92dvh] max-w-3xl gap-3 overflow-y-auto p-4 [overflow-wrap:anywhere]" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{stage==="dates" ? "Review cost dates" : "Bulk update from Excel"}</DialogTitle>
        <DialogDescription>{shop} · Existing products only · Stock stays unchanged</DialogDescription>
      </DialogHeader>
      {stage==="file" && <>
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-semibold">1 · Choose template columns</legend>
          <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">{access.allowed.map(f=>
            <label key={f} className="flex items-center gap-2"><Checkbox aria-label={labels[f]} checked={chosen.includes(f)} disabled={busy}
              onCheckedChange={()=>setChosen(chosen.includes(f)?chosen.filter(c=>c!==f):[...chosen,f])}/>{labels[f]}</label>)}</div>
        </fieldset>
        <p className="text-xs text-muted-foreground">Match using the current barcode, SKU or unique name. Enter changes in the update columns. Blank cells keep their values. Downloaded lists include archived products.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={!chosen.length||busy} onClick={()=>download([])}><Download/>Blank template</Button>
          {canExport && <Button size="sm" variant="outline" disabled={!chosen.length||busy||!products.length} onClick={()=>download(products)}><Download/>All {products.length} products</Button>}
          {canExport && !!selection.length && <Button size="sm" variant="outline" disabled={!chosen.length||busy} onClick={()=>download(selection)}><Download/>{selection.length} selected</Button>}
        </div>
        <fieldset disabled={busy} className="min-w-0 space-y-2 text-sm">
          <legend className="font-semibold">2 · Choose where selling and web prices apply</legend>
          <div className="flex flex-wrap gap-3">{(["shared","branch"] as const).map(s=><label key={s} className="flex items-center gap-2">
            <input type="radio" name="sheet-scope" checked={scope===s} onChange={()=>setScope(s)}/>
            {s==="shared"?"Shared catalogue":"Only "+shop}</label>)}</div>
          <p className="text-xs text-muted-foreground">Other details are shared. Existing price overrides are preserved when changing shared prices. Costs need a separate confirmation.</p>
          <label className="block font-semibold">3 · Upload your Excel file
            <Input className="mt-2" disabled={!scope} type="file" accept=".xlsx,.xls" onChange={e=>{
              const file=e.target.files?.[0];e.target.value="";if(file)void upload(file);
            }}/>
          </label>
        </fieldset>
        {worksheetDialog}
        {!!issues.length && <div className="space-y-1 text-sm" role="alert"><b>{issues.length} rows to correct · Nothing saved</b>
          {issues.slice(page*pages,(page+1)*pages).map(i=><p key={i.line}>Row {i.line} · {i.reason}</p>)}{paging(issues.length)}</div>}
      </>}
      {stage==="review" && <>
        <p className="text-sm font-semibold">{scope==="shared"?"Shared prices":"Prices only for "+shop} · All other details are shared</p>
        <p className="text-sm">{catalogCount} catalogue updates · {costs.length} costs for separate review · {(review?.skipped??0)+(review?.rows.length??0)-rows.length} unchanged rows</p>
        <div className="max-h-[42dvh] min-w-0 divide-y overflow-y-auto rounded-xl border">{rows.slice(page*pages,(page+1)*pages).map(line)}</div>
        {paging(rows.length)}
        {groups.length>1 && <p className="text-xs">{confirmed} of {groups.length} groups checked. Groups of up to 100 save independently. Completed groups remain saved.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={()=>{if(attempted)dismiss();else{setStage("file");setPage(0);}}}>{attempted?"Close":"Back"}</Button>
          <Button disabled={busy||!rows.length} onClick={save}>{attempted?"Retry remaining groups":catalogCount?"Apply "+catalogCount+" updates":"Review costs"}</Button>
        </div>
      </>}
      {stage==="cost" && <>
        <p className="text-sm">{catalogCount} catalogue changes confirmed. {costs.length} purchase costs still need review.</p>
        <p className="font-medium text-sm">Apply purchase costs from</p>
        <div className="flex flex-wrap gap-2">{(["default","now","first","custom"] as const).map((t,i)=>
          <Button key={t} size="sm" variant={t===timing?"default":"outline"} onClick={()=>setTiming(t)}>
            {["Fill missing costs","Now onwards","First stock received","Custom date and time"][i]}</Button>)}</div>
        {timing==="custom" && <label>Branch time · {effectiveTimeZone()}<Input type="datetime-local" value={date} onChange={e=>setDate(e.target.value)} max={posDateTimeInput(Date.now())}/></label>}
        <p className="text-xs">Fill missing costs applies the first cost to eligible gaps. Existing costs change from now. Close to leave costs unchanged.</p>
        <Button disabled={timing==="custom"&&!date} onClick={()=>setStage("dates")}>Review {costs.length} purchase {costs.length===1?"cost":"costs"}</Button>
      </>}
      {stage==="dates" && <CostDateReview changes={costs} timing={timing} date={date} staff={staff} stale={false}
        selected={products} setBusy={setBusy} onBack={()=>setStage("cost")}
        onDone={applied=>{setSavedCosts(applied.size);setStage("done");}}/>}
      {stage==="done" && <><p role="status" className="flex items-center gap-2"><FileSpreadsheet/>{catalogCount} catalogue updates and {savedCosts} purchase costs confirmed.</p>
        <Button onClick={dismiss}>Done</Button></>}
      {status && <p role="status" className="text-sm">{status}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </DialogContent>
  </Dialog>;
}
