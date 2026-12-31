import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { money } from "@/lib/pos-store";
import { formatDateTime } from "@/lib/time-zone";
import { termLabels, outstanding, type WholesaleAccounts, type WholesaleCustomer, type WholesaleDocument } from "@/lib/wholesale-documents";

const size = 20;
const blank = { name: "", phone: "", address: "" };
export function Accounts({ api, select, open, initialId }: {
  api: WholesaleAccounts; select: (row: WholesaleCustomer) => void;
  open?: (doc: WholesaleDocument) => void; initialId?: string;
}) {
  const [query, search] = useState("");
  const [offset, page] = useState(0);
  const [id, choose] = useState(initialId);
  const [rows, list] = useState<WholesaleCustomer[]>();
  const [statement, show] = useState<{ customer: WholesaleCustomer; documents: WholesaleDocument[] }>();
  const [error, fail] = useState("");
  const [newId, create] = useState("");
  const [profile, edit] = useState(blank);
  const [saving, lock] = useState(false);
  const [retry, reload] = useState(0);
  useEffect(() => {
    if (newId) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        if (id) {
          const next = await api.statement(id, offset);
          if (active) show(next);
        } else {
          const next = await api.search(query.trim(), offset);
          if (active) list(next);
        }
      } catch (e) { if (active) fail(e instanceof Error ? e.message : "Could not load accounts."); }
    }, query && !id ? 200 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [api, id, newId, offset, query, retry]);
  function reset(next = 0) {
    page(next); list(undefined); show(undefined); fail("");
  }
  async function save() {
    if (saving || !newId || !profile.name.trim()) return;
    lock(true); fail("");
    try {
      const row = await api.create(newId, profile);
      if (open) { reset(); choose(row.id); create(""); }
      else select(row);
    } catch (e) { fail(e instanceof Error ? e.message : "Could not save this customer."); }
    finally { lock(false); }
  }
  const count = id ? statement?.documents.length : rows?.length;
  const customer = statement?.customer;
  return <section className="stock-panel space-y-3 p-3" aria-label="Customer accounts">
    {newId ? <fieldset disabled={saving} className="space-y-3">
      <div className="wholesale-fields">
        <label>Customer name<Input maxLength={180} value={profile.name} onChange={e => edit({ ...profile, name: e.target.value })} /></label>
        <label>Phone (optional)<Input type="tel" maxLength={60} value={profile.phone} onChange={e => edit({ ...profile, phone: e.target.value })} /></label>
        <label>Address (optional)<Input maxLength={500} value={profile.address} onChange={e => edit({ ...profile, address: e.target.value })} /></label>
      </div>
      <div className="stock-actions">
        <Button variant="outline" onClick={() => { create(""); reset(); }}>Cancel</Button>
        <Button onClick={save} disabled={!profile.name.trim()}>Save customer</Button>
      </div>
    </fieldset> : id ? <>
      <div className="stock-toolbar"><Button variant="outline" onClick={() => { choose(undefined); reset(); }}>All customers</Button>
        {customer && <Button onClick={() => select(customer)}>New invoice</Button>}</div>
      {customer && <div className="space-y-1 break-words"><strong>{customer.name}</strong>
        <p>{[customer.phone, customer.address].filter(Boolean).join(" · ")}</p>
        <p>{customer.open} open invoices · <strong>{money(customer.outstanding / 100)} outstanding</strong></p></div>}
      {statement && (statement.documents.length ? <Table clientDataControls={false}>
        <TableHeader><TableRow>{["Invoice", "Terms", "Total", "Paid", "Balance", "Action"].map(h => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{statement.documents.slice(0,size).map(doc => <TableRow key={doc.id}>
          <TableCell className="stock-reference"><strong>{doc.reference}</strong><time>{formatDateTime(doc.issuedAt)}</time></TableCell>
          <TableCell>{doc.terms && termLabels[doc.terms]}</TableCell>
          <TableCell>{money(doc.total / 100)}</TableCell>
          <TableCell>{money((doc.total - outstanding(doc)) / 100)}</TableCell>
          <TableCell>{money(outstanding(doc) / 100)}</TableCell>
          <TableCell><Button size="sm" variant="outline" onClick={() => open?.(doc)}>{outstanding(doc) ? "View & collect" : "View"}</Button></TableCell>
        </TableRow>)}</TableBody></Table> : <p>No invoices on this account.</p>)}
    </> : <>
      <div className="stock-toolbar"><Input className="max-w-sm" aria-label="Find customer" maxLength={120}
        placeholder="Customer or phone" value={query} onChange={e => { search(e.target.value); reset(); }} />
        <Button variant="outline" onClick={() => { edit(blank); create(crypto.randomUUID()); fail(""); }}>New customer</Button></div>
      {rows && (rows.length ? <div className="divide-y">{rows.slice(0,size).map(c =>
        <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg p-3 text-left hover:bg-muted" key={c.id}
          onClick={() => { if (!open) return select(c); reset(); choose(c.id); }}>
          <span className="min-w-0 break-words"><strong>{c.name}</strong><small className="block text-muted-foreground">{c.phone || c.address}</small></span>
          <span className="text-right">{money(c.outstanding / 100)} due<small className="block text-primary">{open ? "View account" : "Select"}</small></span>
        </button>)}</div> : <p>No matching customers at this location.</p>)}
    </>}
    {error ? <p role="alert" className="text-destructive">{error} {!newId && <Button variant="outline" onClick={() => { reset(offset); reload(n => n+1); }}>Retry</Button>}</p> :
      !newId && count === undefined && <LoadingSkeleton label="Loading accounts…" rows={2} />}
    {!newId && count !== undefined && (!!offset || count > size) && <div className="stock-actions">
      <Button variant="outline" disabled={!offset} onClick={() => reset(offset-size)}>Previous</Button>
      <Button variant="outline" disabled={count <= size} onClick={() => reset(offset+size)}>Next</Button>
    </div>}
  </section>;
}
