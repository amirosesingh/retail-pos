import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/lib/pos-auth";
import { usePos } from "@/lib/pos-store";
import { formatDateTime } from "@/lib/time-zone";
import { readCount, type CountSummary, type CountReceipt, type Decision } from "@/lib/transfer-count";
import { recordId } from "@/lib/sale-identity";

const decisions = {
  confirmed: "Shortage confirmed",
  returned: "Excess returned to sender",
  documented: "Reconciled with a separate stock document",
};

export function PendingCounts() {
  const { user, can, terminalStoreId } = useAuth();
  const { currentStore } = usePos();
  if (!user || !can("can_approve_transfer")) return null;
  return <PendingList key={JSON.stringify([user.staffId,terminalStoreId,currentStore.id])} />;
}
function PendingList() {
  const { stores, state } = usePos();
  const [page, setPage] = useState(0);
  const [revision, refresh] = useState(0);
  const [list, set] = useState<CountSummary[]>([]);
  const [error, fail] = useState(false);
  // A committed transfer notification wakes the existing POS refresh. No new sync worker.
  const latest = state.transfers.reduce((max,t) => t.verifiedAt && t.verifiedAt > max ? t.verifiedAt : max, "");
  useEffect(() => {
    let active = true;
    readCount({action:"open",offset:page*50}).then(rows => {
      if (active) { set(rows); fail(false); }
    }).catch(() => { if (active) {set([]); fail(true);} });
    return () => { active=false; };
  },[page,revision,latest]);
  const name = (id:string) => stores.find(s => s.id===id)?.name ?? id;
  if (!list.length && !page && !error) return null;
  return <section className="stock-panel space-y-2 p-4" aria-label="Open quantity reviews">
    <div className="stock-toolbar"><strong>Quantity review</strong>
      <Button variant="outline" size="sm" onClick={() => refresh(n=>n+1)}>Check again</Button></div>
    {error && <p role="alert">Open quantity reviews could not be loaded. Reconnect and try again.</p>}
    {list.slice(0,50).map(row => <div key={row.id} className="stock-toolbar border-t py-2">
      <div className="stock-reference"><strong>{row.ref}</strong><time>{formatDateTime(row.at)}</time>
        <span>{name(row.from)} → {name(row.to)}</span></div>
      <span>{row.short} short · {row.extra} held</span>
      <Button size="sm" asChild><Link to="/transfers/$id" params={{id:row.id}}>Review</Link></Button>
    </div>)}
    {(page>0 || list.length>50) && <div className="stock-actions">
      <Button disabled={!page} variant="outline" onClick={() => {set([]);setPage(page-1);}}>Previous</Button>
      <Button disabled={list.length<=50} variant="outline" onClick={() => {set([]);setPage(page+1);}}>Next</Button>
    </div>}
  </section>;
}

export function CountReview({ id, saved }: { id:string; saved?:CountReceipt }) {
  const {user, terminalStoreId, can} = useAuth();
  const {currentStore} = usePos();
  if (!user || (!can("can_approve_transfer") && !can("can_receive_transfer"))) return null;
  return <Review key={JSON.stringify([user.staffId,terminalStoreId,currentStore.id,id])} id={recordId(id)} saved={saved} />;
}

function Review({id,saved}:{id:string;saved?:CountReceipt}) {
  const { state } = usePos();
  const [row, set] = useState(saved);
  const [message, fail] = useState("");
  const [decision, choose] = useState<Decision | "">("");
  const [note, edit] = useState("");
  const [busy, lock] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (saved) return;
    let active = true;
    readCount({action:"detail",id}).then(data => { if (active) {set(data ?? undefined);fail("");} })
      .catch(() => { if (active) fail("Could not verify the count. Reconnect to check its status."); });
    return () => { active=false; };
  },[id,saved,revision]);
  async function resolve() {
    if (!decision || busy || note.trim().length<3) return;
    lock(true);
    try {
      const result = await readCount({action:"resolve",id,decision,note:note.trim()});
      if (!result?.resolution) throw new Error("Unconfirmed resolution");
      set(result); fail("");
    } catch { fail("Resolution unconfirmed. Reopen the saved review before retrying."); }
    finally {lock(false);}
  }
  if (!row && !message) return null;
  return <section className="stock-panel space-y-3 p-4">
    {message && <p role="alert">{message} <Button variant="outline" onClick={()=>refresh(n=>n+1)}>Reload</Button></p>}
    {row && <>
      <div><strong>{row.short || row.extra ? row.resolution ? "Quantity review resolved" : "Quantity review open" : "Count confirmed"}</strong>
        <p className="text-muted-foreground">{row.operator} · {formatDateTime(row.at)}</p></div>
      <p>{row.posted} added to stock · {row.short} short · {row.extra} extra held at receipt</p>
      <Table clientDataControls={false}>
        <TableHeader><TableRow>{["Item","Sent","Counted","Added","Short","Extra"].map(t => <TableHead key={t}>{t}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{row.lines.map(line=><TableRow key={line.id}>
          <TableCell>{state.products.find(p=>p.id===line.id)?.name ?? line.name}</TableCell>
          <TableCell>{line.sent}</TableCell><TableCell>{line.counted}</TableCell><TableCell>{line.posted}</TableCell>
          <TableCell>{line.sent-line.posted}</TableCell><TableCell>{line.counted-line.posted}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
      {row.note && <p>{row.note}</p>}
      {row.resolution && <p>{decisions[row.resolution.request.decision]} · {row.resolution.request.note}
        <small className="block">{row.resolution.operator} · {formatDateTime(row.resolution.at)}</small></p>}
      {row.mayResolve && <fieldset className="space-y-3 border-t pt-3" disabled={busy}>
        <p>Keep extras separate. Record any stock correction through the authorized stock workflow first.
          Closing this review preserves the original count and leaves all quantities and prices unchanged.</p>
        <label className="block">Resolution
          <select className="mt-1 block w-full rounded-lg border bg-background p-2" value={decision} onChange={e=>choose(e.target.value as Decision)}>
            <option disabled value="">Choose an outcome</option>
            {row.extra===0 && <option value="confirmed">{decisions.confirmed}</option>}
            {row.extra>0 && !row.short && <option value="returned">{decisions.returned}</option>}
            <option value="documented">{decisions.documented}</option>
          </select>
        </label>
        <label className="block">Evidence or document reference<Input maxLength={500} value={note} onChange={e=>edit(e.target.value)}/></label>
        <Button disabled={busy || !!message || !decision || note.trim().length<3} onClick={resolve}>Resolve difference</Button>
      </fieldset>}
    </>}
  </section>;
}
