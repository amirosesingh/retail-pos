import { useState } from "react";
import { FileText, Plus, Printer, Truck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { matchesInventorySearch } from "@/lib/inventory-page-search";
import { money } from "@/lib/pos-store";
import { formatDateTime } from "@/lib/time-zone";
import {
  termLabels, dispatchDraft, outstanding, quoteDocument, type ClusterMode, type InvoiceDraft, type WholesaleDocument,
  type WholesaleWorkspaceData,
} from "@/lib/wholesale-documents";
import { InventoryHeader, InventorySearch } from "./InventoryWorkspace";
import { WholesaleEditor } from "./WholesaleEditor";
import { CollectPayment } from "./WholesalePayment";
import { Accounts } from "./WholesaleAccounts";
import "./wholesale.css";

type Data = WholesaleWorkspaceData;
type Paper = { doc: WholesaleDocument; delivery: boolean; draft?: boolean };
const modes = { internal: "Internal transfer", wholesale: "Wholesale sale" };

export function DocumentView({ paper, onBack, onToggle, data, onPaid }: { data: Data; onPaid: (doc: WholesaleDocument) => void; paper: Paper; onBack: () => void; onToggle: () => void }) {
  const { doc, delivery, draft } = paper;
  const internal = doc.mode === "internal";
  const title = delivery ? "Delivery order" : internal ? "Internal transfer invoice" : "Wholesale invoice";
  const totalUnits = doc.lines.reduce((sum, item) => sum + item.quantity, 0);
  return <>
    <div className="stock-toolbar">
      <Button variant="outline" onClick={onBack}>Back</Button>
      <div className="stock-actions">
        <Button variant="outline" onClick={onToggle}>{delivery ? "Invoice" : "Delivery order"}</Button>
        <Button onClick={() => window.print()}><Printer /> Print</Button>
      </div>
    </div>
    <article className="stock-panel wholesale-paper space-y-6 p-4 sm:p-7">
      <header className="flex flex-wrap justify-between gap-4">
        <div><p className="text-xs font-semibold uppercase tracking-wider text-primary">{data.demo && "Demo "}{draft && "Draft"}</p>
          <h2 className="text-2xl font-semibold">{title}</h2>
          {internal && !delivery && <p>For stock records only. No payment due.</p>}
        </div>
        <div className="stock-reference"><strong>{delivery ? doc.delivery : doc.reference}</strong>
          <time dateTime={doc.issuedAt}>{formatDateTime(doc.issuedAt)}</time>
          <span>{delivery ? doc.reference : doc.delivery}{doc.shipmentRef && " · " + doc.shipmentRef}</span>
        </div>
      </header>
      <div className="grid gap-4 border-y py-4 sm:grid-cols-2">
        <div><p className="text-xs text-muted-foreground">From</p><strong>{doc.origin.name}</strong>
          <p>{doc.origin.address}</p><p>{doc.origin.phone}</p></div>
        <div><p className="text-xs text-muted-foreground">{delivery ? "Deliver to" : "To"}</p>
          <strong>{doc.customer}</strong><p>{doc.address}</p></div>
      </div>
      <Table clientDataControls={false}>
        <TableHeader><TableRow><TableHead>Product</TableHead><TableHead>Units</TableHead>
          {!delivery && <TableHead>Unit price</TableHead>}{!delivery && <TableHead>Amount</TableHead>}
        </TableRow></TableHeader>
        <TableBody>{doc.lines.map(line => <TableRow key={line.productId}>
          <TableCell>{line.product.name}<small className="block text-muted-foreground">{line.product.sku} · {line.product.barcode}</small></TableCell>
          <TableCell>{line.quantity}</TableCell>
          {!delivery && <TableCell>{money(line.unit / 100)}
            {line.method === "discount" && Number(line.value) > 0 && <small className="block">{line.value}% off</small>}</TableCell>}
          {!delivery && <TableCell>{money(line.amount / 100)}</TableCell>}
        </TableRow>)}</TableBody>
      </Table>
      <div className="flex flex-wrap justify-between gap-3 border-t pt-4">
        <p>{doc.lines.length} items · {totalUnits} units</p>
        {!delivery && <strong className="text-lg">{internal ? "Transfer value" : "Invoice total"} {money(doc.total / 100)}</strong>}
      </div>
      {!delivery && !internal && <section className="space-y-2 border-t pt-3">
        {doc.terms && <strong>Payment terms · {termLabels[doc.terms]}</strong>}
        {doc.collections?.map(row => <div key={row.id} className="flex flex-wrap justify-between gap-2">
          <span>{[row.method === "cash" ? "Cash" : row.method === "bank" ? "Bank transfer" : row.machine ?? "Card",
            row.cardType, row.reference].filter(Boolean).join(" · ")}
            <small className="block text-muted-foreground">{formatDateTime(row.at)} · {row.operator}</small></span>
          <strong>{money(row.amount / 100)}</strong>
        </div>)}
        <p className="text-right font-semibold">{outstanding(doc) ? "Outstanding " + money(outstanding(doc) / 100) : "Paid in full"}</p>
      </section>}
      {doc.description && <p>{doc.description}</p>}
      <p>Prepared by {doc.operator}</p>
      {delivery && <div className="grid grid-cols-2 gap-5 pt-8">
        <p className="border-t pt-2">Released by / date</p><p className="border-t pt-2">Received by / date</p>
      </div>}
    </article>
    {!delivery && outstanding(doc) > 0 && data.collect && <CollectPayment key={doc.id + "-" + outstanding(doc)} doc={doc} data={data} done={onPaid} />}
  </>;
}

function PairRules({ data }: { data: Data }) {
  const [from, setFrom] = useState(data.clusters[0]?.id ?? "");
  const [to, setTo] = useState(data.clusters[1]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const current = data.rules.find(rule => rule.from === from && rule.to === to);
  const [choice, setChoice] = useState<ClusterMode>();
  const mode = choice ?? current?.mode;
  const cluster = (id: string) => data.clusters.find(item => item.id === id)?.name;
  async function save() {
    if (!mode || !from || !to || from === to || busy) return;
    setBusy(true);
    try {
      await data.saveRule({ from, to, mode });
      toast.success(data.demo ? "Demo rule saved" : "Cluster rule saved");
    } catch (error) { toast.error(String(error)); } finally { setBusy(false); }
  }
  return <section className="stock-panel">
    <div className="space-y-4 p-4">
      <p>Choose how to handle each direction. Issued documents keep their original terms.</p>
      <fieldset disabled={busy} className="wholesale-fields">
        <label>Sending cluster<select value={from} onChange={e => {
          const next = e.target.value;
          setFrom(next);
          if (next === to) setTo(from);
          setChoice(undefined);
        }}>{data.clusters.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Receiving cluster<select value={to} onChange={e => { setTo(e.target.value); setChoice(undefined); }}>
          {data.clusters.filter(item => item.id !== from).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Accounting treatment<select value={mode ?? ""} onChange={e => setChoice(e.target.value as ClusterMode)}>
          <option value="" disabled>Choose a rule</option><option value="internal">Internal transfer</option>
          <option value="wholesale">Wholesale sale</option>
        </select></label>
        <Button disabled={!mode || !to || mode === current?.mode} onClick={save}>Save rule</Button>
      </fieldset>
      <p className="text-muted-foreground">{mode === "internal" ? "Internal transfers have no amount due." :
        "Review unit prices before issuing a wholesale invoice."}</p>
    </div>
    <Table clientDataControls={false}>
      <TableHeader><TableRow><TableHead>Sending cluster</TableHead><TableHead>Receiving cluster</TableHead>
        <TableHead>Rule</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
      <TableBody>{data.rules.map(rule => <TableRow key={JSON.stringify([rule.from, rule.to])}>
        <TableCell>{cluster(rule.from)}</TableCell><TableCell>{cluster(rule.to)}</TableCell>
        <TableCell>{modes[rule.mode]}</TableCell><TableCell><div className="stock-actions">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => {
            setFrom(rule.from); setTo(rule.to); setChoice(undefined);
          }}>Edit</Button>
        </div></TableCell>
      </TableRow>)}</TableBody>
    </Table>
  </section>;
}

export default function WholesaleWorkspace({ data, location }: { data: Data; location?: React.ReactNode }) {
  const [tab, setTab] = useState("Invoices");
  const [query, setQuery] = useState(data.page?.search ?? "");
  const [customer, setCustomer] = useState<string>();
  const [editor, setEditor] = useState<InvoiceDraft>();
  const [paper, setPaper] = useState<Paper>();
  const issued = new Map(data.documents.filter(doc => doc.shipmentId).map(doc => [doc.shipmentId, doc]));
  const inter = tab === "Inter-cluster";
  const reporting = tab === "Sales & balances";
  const report = data.report ?? data.documents.reduce((totals, d) => {
    if (d.mode === "wholesale") {
      totals.sales += d.total; totals.outstanding += outstanding(d); totals.collected += d.total - outstanding(d);
    }
    return totals;
  }, { sales: 0, collected: 0, outstanding: 0, payable: 0 });
  const showTab = (next: string) => {
    setTab(next); setQuery(""); setCustomer(undefined);
    if (data.page?.search || data.page?.index) data.page.change(0, "");
  };
  const rows = inter ? data.shipments.map(shipment => ({
    id: shipment.id, ref: shipment.reference, at: shipment.at, from: shipment.origin.name,
    to: shipment.destination.name, doc: shipment.issued ?? issued.get(shipment.id), draft: dispatchDraft(shipment, data.rules),
    quantity: shipment.lines.reduce((sum, entry) => sum + entry.quantity, 0),
  })) : data.documents.map(doc => ({
    id: doc.id, ref: doc.reference, at: doc.issuedAt, from: doc.origin.name,
    to: doc.customer, doc, draft: undefined, quantity: doc.lines.reduce((sum, entry) => sum + entry.quantity, 0),
  }));
  const visible = rows.filter(row => (!reporting || row.doc?.mode === "wholesale") && matchesInventorySearch(data.page ? "" : query, row.ref, row.from, row.to,
    row.doc?.delivery, row.doc?.reference, row.doc?.shipmentRef, row.doc?.description));
  return <div className="pos-page-container stock-workspace wholesale">
    {paper ? <DocumentView paper={paper} data={data} onPaid={doc => setPaper({ doc, delivery: false })} onBack={() => setPaper(undefined)}
      onToggle={() => setPaper({ ...paper, delivery: !paper.delivery })} /> :
    editor ? <WholesaleEditor data={data} initial={editor} onCancel={() => setEditor(undefined)}
      onIssued={doc => { setEditor(undefined); setQuery(""); setPaper({ doc, delivery: false }); }} /> : <>
      <InventoryHeader path="/inventory-hub" title="Wholesale" description={data.demo ? "Local demo · Stock and accounts stay unchanged" : data.sources[0]?.name ?? "Invoices and collections"}>
        {location}
        <Button disabled={!data.sources.length} onClick={() => setEditor({
          operationId: crypto.randomUUID(), originId: data.sources[0].id, customer: "", address: "",
          mode: "wholesale", entries: [],
        })}><Plus /> New invoice</Button>
      </InventoryHeader>
      <div className="stock-toolbar">
        <div className="stock-tabs">{["Invoices", ...(data.accounts ? ["Customers"] : []), "Inter-cluster", ...(data.mayEditRules !== false ? ["Cluster rules"] : []), "Sales & balances"].map(name =>
          <Button key={name} aria-pressed={tab === name} variant={tab === name ? "default" : "outline"}
            onClick={() => showTab(name)}>{name}</Button>)}</div>
        {tab !== "Customers" && tab !== "Cluster rules" && <form className="stock-actions" onSubmit={e => { e.preventDefault(); data.page?.change(0, query); }}>
          <InventorySearch label="Search reference or name" value={query} onChange={text => {
            setQuery(text); if (!text && data.page?.search) data.page.change(0, "");
          }} />
          {data.page && <Button type="submit" variant="outline">Search</Button>}
        </form>}
      </div>
      {reporting && <div>
        <h2 className="mb-2 font-semibold">Wholesale sales and balances · All dates</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Object.entries({ Sales: report.sales, Collected: report.collected, Outstanding: report.outstanding, "Cluster payable": report.payable })
            .map(([title, value]) => <div className="stock-panel p-3" key={title}>
              <p className="text-muted-foreground">{title}</p><strong className="text-lg">{money(value / 100)}</strong>
            </div>)}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Totals include every wholesale invoice at this location. Search filters the list only.</p>
      </div>}
      {tab === "Customers" && data.accounts ? <Accounts api={data.accounts} initialId={customer}
        select={row => { setCustomer(row.id); setEditor({ operationId: crypto.randomUUID(), originId: row.source,
          customerId: row.id, customer: row.name, address: row.address, mode: "wholesale", entries: [] }); }}
        open={doc => { setCustomer(doc.customerId); setPaper({ doc, delivery: false }); }} /> :
        tab === "Cluster rules" ? <PairRules data={data} /> : <section className="stock-panel">
        {inter && <p className="border-b p-4 text-muted-foreground">Only dispatched transfers between different clusters appear here.</p>}
        {!visible.length ? <p className="p-5">No matching records.</p> : <Table clientDataControls={false}>
          <TableHeader><TableRow><TableHead>Reference</TableHead><TableHead>Route</TableHead>
            <TableHead>Type</TableHead><TableHead>{inter ? "Units sent" : "Value"}</TableHead>
            {reporting && <><TableHead>Collected</TableHead><TableHead>Outstanding</TableHead></>}
            <TableHead className="text-right">Documents</TableHead></TableRow></TableHeader>
          <TableBody>{visible.map(({ id, ref, at, from, to, doc, draft, quantity }) => {
            const mode = doc?.mode ?? draft?.mode;
            return <TableRow key={id}>
              <TableCell className="stock-reference"><strong>{ref}</strong><time dateTime={at}>{formatDateTime(at)}</time>
                <span>{doc?.description ?? (inter ? doc?.reference : doc?.shipmentRef)}</span></TableCell>
              <TableCell><div className="stock-route">{from} → {to}</div></TableCell>
              <TableCell>{mode ? modes[mode] : "Rule needed"}
                {doc?.terms && <small className="block text-muted-foreground">{termLabels[doc.terms]} · {outstanding(doc) ? money(outstanding(doc) / 100) + " due" : "Paid"}</small>}{!doc && mode && <small className="block text-primary">Draft</small>}</TableCell>
              <TableCell>{inter ? quantity : doc && money(doc.total / 100)}</TableCell>
              {reporting && doc && <><TableCell>{money((doc.total - outstanding(doc)) / 100)}</TableCell>
                <TableCell>{money(outstanding(doc) / 100)}</TableCell></>}
              <TableCell><div className="stock-actions">
                {doc ? <Button size="sm" variant="outline" onClick={() => setPaper({ doc, delivery: false })}><FileText /> Invoice</Button>
                  : draft ? <Button size="sm" onClick={() => setEditor({ ...draft, operationId: crypto.randomUUID() })}>Review invoice</Button>
                  : data.mayEditRules !== false ? <Button size="sm" onClick={() => showTab("Cluster rules")}>Set rule</Button> : "Ask an administrator to set a rule."}
                {(doc || draft) && <Button variant="outline" size="sm" onClick={() => {
                  try {
                    const preview = doc ?? (draft && quoteDocument(data, draft, {
                      reference: (mode === "internal" ? "IT-" : "WH-") + ref,
                      delivery: "DO-" + ref, issuedAt: at, operator: "Dispatch team",
                    }));
                    if (preview) setPaper({ doc: preview, delivery: true, draft: !doc });
                  } catch (error) { toast.error(String(error)); }
                }}><Truck /> Delivery order</Button>}
              </div></TableCell>
            </TableRow>;
          })}</TableBody>
        </Table>}
      </section>}
      {data.page && tab !== "Customers" && tab !== "Cluster rules" && (!!data.page.index || data.page.more) && <div className="stock-toolbar">
        <Button variant="outline" disabled={!data.page.index} onClick={() => data.page?.change(data.page.index - 1, data.page.search)}>Previous</Button>
        <Button variant="outline" disabled={!data.page.more} onClick={() => data.page?.change(data.page.index + 1, data.page.search)}>Next</Button>
      </div>}
    </>}
  </div>;
}
