import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/pos-auth";

type Summary = { status: string; openedAt: string | null; closedAt: string | null; updatedAt?: string | null; rowVersion?: string | null;
  countedCash: string | null; countedCard: string | null; countedDigital: string | null;
  expectedCash: string | null; expectedCard: string | null; expectedDigital: string | null };
type Item = { shiftId: string; status: string; openedAt: string | null; closedAt: string | null };
type Reply = { ok: boolean; error?: string; code?: string; reviewIndex?:number };
type List = Reply & { available: boolean; readOnly?: boolean; items: Item[]; nextAfterId?: string | null };
type PriorCount = { kind:string; at:string|null; cash:string|null; card:string|null; digital:string|null; by:string|null; reason:string|null };
type Preview = Reply & { history?: {local:PriorCount[];cloud:PriorCount[]}; shiftId: string; classification: string; local: Summary; cloud: Summary } & (
  | { readOnly: true; captureKey: null; canApprove: false; canAcceptCloud: false }
  | { readOnly?: false; captureKey: string; canApprove: boolean; canAcceptCloud?: boolean }
);
type Api = { list(options: { afterId?: string | null; limit?: number; shiftIds?:string[] }): Promise<List>; preview(shiftId: string): Promise<Preview>;
  approve(value: { captureKey: string; recoveryId: string; reason: string }): Promise<Reply & { state?: string }>;
  saveReviews?(input:Submission):Promise<Reply & {results?:Outcome[];checkpointAdvanced?:boolean;downloadRecoveryComplete?:boolean}>;
  acceptCloud?(value: { captureKey: string; decisionId: string; reason: string }): Promise<Reply & { state?: string; checkpointAdvanced?: boolean; downloadRecoveryComplete?: boolean }> };
const api = () => typeof window === "undefined" ? undefined : (window.pos as unknown as { sync?: { legacyRecovery?: Api } })?.sync?.legacyRecovery;
const requireOk = <T extends Reply>(reply: T): T => { if (!reply || reply.ok !== true) throw Object.assign(new Error(reply?.error ?? "Saved shift recovery could not be read."), { code: reply?.code, reviewIndex: reply?.reviewIndex }); return reply; };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const textOrNull = (value: unknown) => value === null || typeof value === "string";
const invalid = () => { throw new Error("The saved shift response is incomplete. Update or reconnect this app before reviewing it."); };
function readList(reply: List): List {
  requireOk(reply);
  if (typeof reply.available !== "boolean" || !Array.isArray(reply.items) || !reply.items.every(item => item && UUID.test(item.shiftId) &&
      typeof item.status === "string" && textOrNull(item.openedAt) && textOrNull(item.closedAt)) ||
      (reply.nextAfterId != null && !UUID.test(reply.nextAfterId)) || (reply.readOnly !== undefined && typeof reply.readOnly !== "boolean") ||
      (!reply.available && (reply.items.length !== 0 || reply.readOnly === true))) invalid();
  return reply;
}
function readPreview(reply: Preview): Preview {
  requireOk(reply);
  const fields: Array<keyof Summary> = ["openedAt", "closedAt", "countedCash", "countedCard", "countedDigital", "expectedCash", "expectedCard", "expectedDigital"];
  if (!UUID.test(reply.shiftId) || !["exact","metadata-only-candidate","parent-summary-candidate",
    "legacy-local-closing-needs-review","competing-closings-needs-review","unverified-difference-needs-review"].includes(reply.classification) ||
      typeof reply.canApprove !== "boolean" || (reply.classification === "exact" && (reply.canApprove || reply.canAcceptCloud)) ||
      [reply.local, reply.cloud].some(summary => !summary || typeof summary.status !== "string" || fields.some(field => !textOrNull(summary[field])) ||
        (summary.updatedAt !== undefined && !textOrNull(summary.updatedAt)) || (summary.rowVersion !== undefined && !textOrNull(summary.rowVersion))) ||
      (reply.canApprove && reply.classification !== "legacy-local-closing-needs-review") || (reply.canAcceptCloud !== undefined && typeof reply.canAcceptCloud !== "boolean")) invalid();
  if (reply.history && [reply.history.local,reply.history.cloud].some(list=>!Array.isArray(list)||list.some(item=>
    !item || typeof item.kind!=="string" || ![item.at,item.cash,item.card,item.digital,item.by,item.reason].every(textOrNull)))) invalid();
  if (reply.readOnly === true) {
    if (reply.captureKey !== null || reply.canApprove !== false || reply.canAcceptCloud !== false) invalid();
  } else if ((reply.readOnly !== undefined && reply.readOnly !== false) || typeof reply.captureKey !== "string" || !/^[a-f0-9]{64}$/.test(reply.captureKey)) invalid();
  return reply;
}
const displayValue = (value: string | null | undefined) => value ?? "Not recorded";

type Choice = "pc" | "cloud";
type Decision = { shiftId:string; captureKey:string; choice:Choice; decisionId:string };
type Submission = {reason:string; decisions:Decision[]};
type Outcome = { shiftId:string; decisionId:string; state:"ADOPTED"|"PENDING" };
type RecordReview = { preview?:Preview; decision?:Decision; saved?:Outcome["state"]; error?:string };
type Conflict = { entity_id?:string };
const fields: Array<[string, keyof Summary]> = [["Status", "status"], ["Opened", "openedAt"], ["Closed", "closedAt"], ["Last updated", "updatedAt"], ["Record version", "rowVersion"], ["Counted cash", "countedCash"],
    ["Counted card", "countedCard"], ["Counted digital", "countedDigital"], ["Expected cash", "expectedCash"], ["Expected card", "expectedCard"], ["Expected digital", "expectedDigital"]];
const important = fields.filter(([,key])=>key!=="updatedAt" && key!=="rowVersion");
const pendingMessage = "Cloud acceptance is not yet confirmed.";
const recordDay = (value:string|null) => value?.match(/^\d{4}-\d\d-\d\d/)?.[0] ?? value?.split(",")[0] ?? "Date unavailable";
const clock = (value:string|null) => value?.match(/(?:T|,? )(\d\d:\d\d)/)?.[1] ?? value ?? "—";
const failMessage = (cause:unknown) => cause instanceof Error ? cause.message : "The closing could not be checked.";
function canUse(preview:Preview, choice:Choice, bridge:Api) {
  if (preview.readOnly) return false;
  return choice==="pc" ? preview.canApprove : !!(preview.canAcceptCloud && (bridge.acceptCloud || bridge.saveReviews));
}

async function submit(bridge:Api, input:Submission):Promise<Outcome[]> {
  if (bridge.saveReviews) {
    const response = requireOk(await bridge.saveReviews(input));
    const results = response.results;
    if (response.checkpointAdvanced !== false || response.downloadRecoveryComplete !== false ||
       !Array.isArray(results) || results.length !== input.decisions.length || input.decisions.some((row,i) =>
          results[i]?.shiftId !== row.shiftId || results[i]?.decisionId !== row.decisionId ||
          results[i]?.state !== (row.choice==="pc" ? "PENDING" : "ADOPTED"))) invalid();
    return results!;
  }
  // Older bridges only support one explicit decision at a time.
  if (input.decisions.length !== 1) invalid();
  const {shiftId, captureKey, decisionId, choice} = input.decisions[0];
  if (choice === "pc") {
    const result = requireOk(await bridge.approve({ captureKey, recoveryId:decisionId, reason: input.reason }));
    if (result.state !== "PENDING") invalid();
    return [{shiftId, decisionId, state:"PENDING"}];
  }
  if (!bridge.acceptCloud) invalid();
  const result = requireOk(await bridge.acceptCloud!({ captureKey, decisionId, reason: input.reason }));
  if (result.state !== "ADOPTED" || result.checkpointAdvanced !== false || result.downloadRecoveryComplete !== false) invalid();
  return [{shiftId, decisionId, state:"ADOPTED"}];
}

// Mounted only inside an authorized review, for explicitly identified
// shift conflicts. Re-renders and dismissal must not restart a comparison.
function StartComparison({onStart}:{onStart:()=>void}) {
  const [start]=useState(()=>onStart);
  useEffect(()=>{
    let active=true;
    queueMicrotask(()=>{if(active)start();});
    return ()=>{active=false;};
  },[start]);
  return null;
}

export function LegacyShiftRecoveryReview({conflicts=[],openRequested=false}:{conflicts?:Conflict[];openRequested?:boolean} = {}) {
  const { isAdmin, user, authUserId } = useAuth();
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState<string|null>(null);
  const [list,setList] = useState<List|null>(null);
  const [records,setRecords] = useState<Record<string,RecordReview>>({});
  const [detail,setDetail] = useState<string|null>(null);
  const [reason,setReason] = useState("");
  const [message,setMessage] = useState<string|null>(null);
  const [error,setError] = useState<string|null>(null);
  const [retry,setRetry] = useState<Submission|null>(null);
  const [filtered,setFiltered] = useState(false);
  const sequence = useRef(0), lock = useRef(false);
  const invalidate = useCallback(() => { sequence.current++; lock.current=false; }, []);
  const reset = useCallback(() => {
    invalidate();
    setOpen(false); setBusy(null); setList(null); setRecords({}); setDetail(null);
    setReason(""); setError(null); setMessage(null); setRetry(null); setFiltered(false);
  }, [invalidate]);
  useEffect(() => {
    reset();
    return invalidate;
  }, [isAdmin, user?.staffId, authUserId, reset, invalidate]);
  const bridge = api();
  if (!isAdmin || !bridge) return null;
  const checked = list?.items ?? [];
  const items = checked.filter(item=>{
    const row=records[item.shiftId];
    return row?.saved || (row?.preview && row.preview.classification!=="exact");
  });
  const incomplete=checked.filter(item=>records[item.shiftId]?.error);
  const selected = items.flatMap(item=>records[item.shiftId]?.decision ?? []);
  const pcCount = selected.filter(row=>row.choice==="pc").length;
  const cloudCount = selected.length-pcCount;
  const limit = bridge.saveReviews ? 10 : 1;
  const readOnly = !!list?.readOnly;
  const locked = !!busy || !!retry;
  const run = async (action:string, work:(current:()=>boolean)=>Promise<void>) => {
    if (lock.current) return;
    lock.current=true;
    const request=++sequence.current, current=()=>request===sequence.current;
    setBusy(action); setError(null); setMessage(null);
    try { await work(current); }
    catch (cause) { if (current()) setError(failMessage(cause)); }
    finally { if (current()) {lock.current=false;setBusy(null);} }
  };
  const inspect = async (id:string, current:()=>boolean, readOnlyList:boolean, showDetails:boolean) => {
    try {
      const preview=readPreview(await bridge.preview(id));
      if (preview.shiftId!==id || (readOnlyList && !preview.readOnly)) invalid();
      if (!current()) return;
      setRecords(old=>({...old,[id]:{preview}}));
      if (showDetails) setDetail(id);
    } catch (cause) {
      if (!current()) return;
      setRecords(old=>({...old,[id]:{error:failMessage(cause)}}));
    }
  };
  const load = (afterId:string|null=null,targeted=false) => run("Reading shifts",async current=>{
    const ids = [...new Set(conflicts.flatMap(row=>row.entity_id && UUID.test(row.entity_id)?[row.entity_id.toLowerCase()]:[]))];
    const narrow=targeted && ids.length>0 && ids.length<=100;
    const result=readList(await bridge.list({afterId,limit:10,...(narrow?{shiftIds:ids}:{})}));
    if (!current()) return;
    if (!result.available || (list && !!result.readOnly!==readOnly)) {
      setRecords({}); setDetail(null); setReason(""); setRetry(null);
      if (result.available) {setList(null);throw new Error("Review access changed. Reopen the saved shifts.");}
    }
    if(result.items.length>10 || result.nextAfterId && result.nextAfterId===afterId)invalid();
    const merged = new Map<string,Item>();
    if (result.available && afterId) for (const item of checked) merged.set(item.shiftId,item);
    for (const item of result.items) {
      const id=item.shiftId.toLowerCase();
      if (merged.has(id) || (narrow && !ids.includes(id))) invalid();
      merged.set(id,{...item,shiftId:id});
    }
    setList({...result,items:[...merged.values()]}); setFiltered(narrow);
    // Only the current page is read. Don't re-capture earlier selections.
    for (const item of result.items) {
      if (!current()) return;
      await inspect(item.shiftId.toLowerCase(),current,!!result.readOnly,false);
    }
  });
  const choose = (preview:Preview,choice:Choice) => {
    if (locked || readOnly || !preview.captureKey || !canUse(preview,choice,bridge)) return;
    const id=preview.shiftId, record=records[id];
    if (!record || record.saved || (!record.decision && selected.length>=limit)) return;
    const decision=record.decision?.choice===choice ? undefined :
      {shiftId:id,choice,decisionId:crypto.randomUUID(),captureKey:preview.captureKey};
    setRecords(old=>({...old,[id]:{preview,decision}}));
    if (!decision && selected.length===1) setReason("");
    setMessage(null);setError(null);
  };
  const save = () => run("Saving choices",async current=>{
    const input=retry ?? {decisions:selected,reason:reason.trim()};
    if (readOnly || !input.decisions.length || input.decisions.length>limit || input.reason.length<3) return;
    try {
      const results=await submit(bridge,input);
      if (!current()) return;
      setRecords(old=>{
        const next={...old};
        for (const row of results) next[row.shiftId]={saved:row.state};
        return next;
      });
      setDetail(null); setRetry(null); setReason("");
      setMessage("Decisions saved on this PC. " + (pcCount?pendingMessage+" ":"") + "Normal recovery will verify the saved records.");
    } catch (cause) {
      if (!current()) return;
      const issue=cause as {code?:string;reviewIndex?:number}|null;
      const failed=issue?.reviewIndex===undefined ? null : input.decisions[issue.reviewIndex];
      if (failed) {
        setRecords(old=>({...old,[failed.shiftId]:{error:failMessage(cause)}}));
        setDetail(null); setRetry(null);
        setError("Check shift "+failed.shiftId.slice(0,8)+" again. No choices in this group were saved.");
      } else if (["SYNC_BRANCH_FORBIDDEN","PERMISSION_DENIED","ELEGACY_RECOVERY_REVIEW_CHANGED","EREVIEWED_SOURCE_CHANGED"].includes(issue?.code??"")) {
        setRecords({});setList(null);setReason("");setRetry(null);
        setError("Access or the saved records changed. Close this review and reopen it.");
      } else {
        setRetry(input);
        setError(failMessage(cause)+" Save unconfirmed. Retry the same choices or close and check recovery.");
      }
    }
  });
  const start=()=>{if (!lock.current) {setOpen(true);void load(null,true);}};
  return <>
    {openRequested && conflicts.length<=100 && conflicts.some(row=>row.entity_id && UUID.test(row.entity_id)) &&
      <StartComparison onStart={start}/>}
    <Button type="button" variant="outline" onClick={start}>Review saved closings</Button>
    <Dialog open={open} onOpenChange={value=>{if(!value && busy!=="Saving choices") reset();}}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-3 overflow-hidden p-4 sm:max-w-3xl sm:p-5">
        <DialogHeader className="shrink-0">
          <DialogTitle>Review shift closings</DialogTitle>
          <DialogDescription>Each choice applies to the whole closing. Bills and payments are checked separately. Leave undecided rows blank.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain pr-1" aria-label="Saved shifts">
          {list?.available===false && <p className="text-sm">This database needs the reviewed recovery metadata upgrade before saved closings can be reviewed. Existing shifts have not been changed.</p>}
          {readOnly && <p role="status" className="text-sm">Read-only comparison. Saving a recovery decision requires the approved recovery metadata upgrade on this PC.</p>}
          {list?.available && !busy && !items.length && !incomplete.length &&
            <p role="status" className="rounded-lg bg-muted p-3 text-sm">No conflicting closings found in this group.</p>}
          {incomplete.map(item=><div key={item.shiftId} className="rounded-lg border p-3 text-sm">
            <p role="alert">Comparison unavailable · {item.shiftId.slice(0,8)} · {records[item.shiftId].error}</p>
            <Button type="button" variant="outline" size="sm" disabled={locked}
              onClick={()=>void run("Reading comparison",current=>inspect(item.shiftId,current,readOnly,false))}>Compare again</Button>
          </div>)}
          {!!items.length && <table className="w-full table-fixed border-separate border-spacing-0 text-xs tabular-nums [overflow-wrap:anywhere]" aria-label="Conflicting shift closings">
            <thead><tr className="bg-muted text-left">
              <th scope="col" className="w-[34%] rounded-l-lg p-2">Shift</th>
              <th scope="col" className="p-2 text-center">This PC</th>
              <th scope="col" className="rounded-r-lg p-2 text-center">Cloud</th>
            </tr></thead>
            {items.map(item=>{
              const id=item.shiftId, record=records[id], preview=record.preview;
              const active=detail===id, choice=record.decision?.choice;
              const timestamp=preview?.local.openedAt ?? item.openedAt;
              const short=items.some(other=>other.shiftId!==id && other.shiftId.slice(0,8)===id.slice(0,8)) ? id:id.slice(0,8);
              if(record.saved)return <tbody key={id}><tr><th className="p-2 text-left">{short}</th><td colSpan={2} className="p-2">{record.saved==="PENDING"?"PC closing queued":"Cloud closing saved locally"}</td></tr></tbody>;
              if(!preview)return null;
              const diffs=important.filter(([,key])=>preview.local[key]!==preview.cloud[key]);
              const visible=fields.filter(([,key])=>preview.local[key]!==undefined || preview.cloud[key]!==undefined);
              const actionable=!readOnly && (canUse(preview,"pc",bridge)||canUse(preview,"cloud",bridge));
              return <tbody key={id} aria-label="Closing comparison">
                <tr className={choice?"bg-primary/10":"bg-muted/40"}>
                  <th scope="row" className="border-t p-2 text-left">
                    <div>{recordDay(timestamp)}</div>
                    <div className="font-normal text-muted-foreground">{clock(timestamp)} · {short}</div>
                  </th>
                  {(["pc","cloud"] as const).map(side=>{
                    const allowed=canUse(preview,side,bridge);
                    return <td key={side} className="border-t p-1 text-center">
                      {actionable ? <Button type="button" size="sm" variant={choice===side?"default":"outline"}
                        className="w-full min-w-0 whitespace-normal px-1 text-xs" aria-pressed={choice===side}
                        disabled={!allowed || locked || (!choice && selected.length>=limit)} onClick={()=>choose(preview,side)}>
                        {choice===side?"✓ ":""}{side==="pc"?"This PC":"Cloud"}
                      </Button> : (side==="pc"?preview.local.status:preview.cloud.status)}
                    </td>;
                  })}
                </tr>
                {diffs.map(([title,key])=><tr key={key}>
                  <th scope="row" className="px-2 py-1 text-left font-normal text-muted-foreground">{title}</th>
                  <td className="px-1 py-1 text-center">{displayValue(preview.local[key])}</td>
                  <td className="px-1 py-1 text-center">{displayValue(preview.cloud[key])}</td>
                </tr>)}
                <tr><td colSpan={3} className="pb-2"><div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="min-w-0 flex-1 px-2 text-muted-foreground">
                    {readOnly||preview.readOnly?"Read-only comparison":preview.classification==="competing-closings-needs-review"
                      ?"Both closings are final. Keeping the PC amounts requires an authorized central correction."
                      :preview.canApprove?"The cloud has no closing yet. The PC closing can be submitted for acceptance."
                      :!actionable?"No safe choice is available on this PC."
                      :!diffs.length?"Saved history or record details differ. Check the comparison.":"Only verified choices are enabled."}
                  </span>
                  <Button type="button" size="sm" variant="ghost" aria-expanded={active}
                    aria-label={"Compare "+item.status+" · "+short} onClick={()=>setDetail(active?null:id)}>{active?"Less detail":"Compare"}</Button>
                </div></td></tr>
                {active && <tr><td colSpan={3}><div className="space-y-2 rounded-lg border p-2">
                  <table className="w-full table-fixed text-left text-xs tabular-nums [overflow-wrap:anywhere]">
                    <thead className="bg-muted"><tr><th className="p-2">Shift</th><th className="p-2">Local SQL Server</th><th className="p-2">Cloud</th></tr></thead>
                    <tbody>{visible.map(([title,key])=>{
                      const changed=preview.local[key]!==preview.cloud[key];
                      return <tr key={key} className={changed?"border-t bg-amber-500/10":"border-t"}>
                        <th className="p-2 text-left font-medium">{title}</th>
                        <td className="p-2">{displayValue(preview.local[key])}</td>
                        <td className="p-2">{displayValue(preview.cloud[key])}</td>
                      </tr>;
                    })}</tbody>
                  </table>
                  <p className="break-all px-2 text-xs text-muted-foreground">Shift {id}</p>
                  {preview.history && <details className="rounded-lg border p-3 text-sm">
                    <summary className="cursor-pointer font-medium">Previous counts and corrections</summary>
                    {(["local","cloud"] as const).map(side=><div key={side} className="mt-3">
                      <h4 className="font-semibold">{side==="local"?"This PC":"Cloud"}</h4>
                      {!preview.history![side].length && <p className="text-xs">No saved counts available</p>}
                      {preview.history![side].map((entry,index)=><div key={index} className="border-t py-2 text-xs">
                        <p>{entry.kind} · {displayValue(entry.at)} · {displayValue(entry.by)}</p>
                        <p>Cash {displayValue(entry.cash)} · Card {displayValue(entry.card)} · Digital {displayValue(entry.digital)}</p>
                        {entry.reason && <p className="text-muted-foreground">{entry.reason}</p>}
                      </div>)}
                    </div>)}
                  </details>}
                </div></td></tr>}
              </tbody>;
            })}
          </table>}
          {list?.nextAfterId && <Button type="button" variant="ghost" disabled={locked} onClick={()=>void load(list.nextAfterId,filtered)}>Check next 10 shifts</Button>}
        </div>
        <div className="max-h-[46dvh] shrink-0 space-y-2 overflow-y-auto border-t pt-3 text-xs">
          {busy && <p role="status" className="text-muted-foreground">{busy}…</p>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          {message && <p role="status">{message}</p>}
          {selected.length>0 && <>
            <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
              <Label htmlFor="legacy-closing-reason">Administrator review reason</Label>
              <span>{pcCount} PC · {cloudCount} cloud</span>
            </div>
            <Input id="legacy-closing-reason" placeholder="What did you verify for these shifts?" maxLength={400} disabled={locked} value={reason} onChange={event=>setReason(event.target.value)}/>
            <p className="text-muted-foreground">{pcCount>0?"PC choices are queued for acceptance. ":""}{cloudCount>0?"Cloud choices update this PC and retain its previous record. ":""}{selected.length>=limit?"Save this group before selecting more.":"Select a choice again to clear it."}</p>
          </>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy==="Saving choices"} onClick={reset}>{message || retry?"Close":"Leave pending"}</Button>
            {!readOnly && !message && list?.available && items.some(item=>!records[item.shiftId]?.saved) &&
              <Button type="button" size="sm" disabled={!!busy || !selected.length || reason.trim().length<3} onClick={()=>void save()}>
                {retry?"Retry save":selected.length?"Save "+selected.length+(selected.length===1?" choice":" choices"):"Save choices"}
              </Button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
