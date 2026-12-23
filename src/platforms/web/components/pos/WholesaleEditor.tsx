import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { matchesInventorySearch } from "@/lib/inventory-page-search";
import { money } from "@/lib/pos-store";
import {
  termLabels, draftUnits, applyPricing, priceEntries, unitPrice, type InvoiceDraft, type InvoiceEntry,
  type PriceEntry, type PriceMode, type WholesaleDocument, type WholesaleWorkspaceData,
} from "@/lib/wholesale-documents";
import { InventoryHeader, InventorySearch } from "./InventoryWorkspace";

import { emptyTender, tenderValue } from "@/lib/wholesale-tender";
import { Accounts } from "./WholesaleAccounts";
import { PaymentFields } from "./WholesalePayment";

function PriceField({ name, price, setPrice }: {
  name: string; price: PriceEntry; setPrice: (price: PriceEntry) => void;
}) {
  return <div className="wholesale-price">
    <select aria-label={"Pricing for " + name} value={price.method}
      onChange={e => setPrice({ method: e.target.value as PriceMode, value: "" })}>
      <option value="discount">% off</option><option value="price">Unit price</option>
    </select>
    <Input aria-label={"Value for " + name} inputMode="decimal" value={price.value}
      placeholder={price.method === "price" ? "0.00" : "0–100"}
      aria-invalid={price.value !== "" && unitPrice(0, price) === null}
      onChange={e => setPrice({ method: price.method, value: e.target.value })} />
  </div>;
}

export function WholesaleEditor({ data, initial, onCancel, onIssued }: {
  data: WholesaleWorkspaceData; initial: InvoiceDraft; onCancel: () => void; onIssued: (doc: WholesaleDocument) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [bulk, setBulk] = useState<PriceEntry>({ method: "discount", value: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shipment = data.shipments.find(item => item.id === initial.shipmentId);
  const linked = !!initial.shipmentId;
  const accounts = !linked ? data.accounts : undefined;
  const [pick, setPick] = useState(false);
  const required = !!accounts && (!draft.terms || (draft.terms !== "now" && !draft.customerId));
  const [tender, setTender] = useState(emptyTender);
  const [paid, setPaid] = useState(false);
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<ReturnType<WholesaleWorkspaceData["products"]>>([]);
  const [added, setAdded] = useState<typeof hits>([]);
  const search = data.searchProducts;
  useEffect(() => {
    if (!query.trim() || !search) return;
    let active = true;
    const timer = setTimeout(() => {
      search(query.trim()).then(rows => { if (active) setHits(rows); })
        .catch(() => { if (active) setError("Product search failed. Please retry."); })
        .finally(() => { if (active) setSearching(false); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [query, search]);
  const products = useMemo(() => new Map([...data.products(draft.originId), ...added].map(p => [p.id, p])), [data, draft.originId, added]);
  const results = search ? hits : query.trim() ? [...products.values()].filter(p => p.available > 0 &&
    matchesInventorySearch(query, p.name, p.sku, p.barcode)).slice(0, 6) : [];
  const { entries } = draft;
  function change(patch: Partial<InvoiceDraft>) {
    setDraft(current => ({ ...current, ...patch }));
    setError("");
  }
  function edit(id: string, values: Partial<InvoiceEntry>) {
    change({ entries: entries.map(item => item.productId === id ? { ...item, ...values } : item) });
  }
  function apply(all: boolean) {
    change({ entries: applyPricing(entries, bulk, all ? undefined : new Set(selected)) });
    setSelected([]);
  }
  async function issue() {
    if (busy || required || pick) return;
    setBusy(true);
    try {
      const payment = draft.mode === "wholesale" && total && (paid || draft.terms === "now")
        ? tenderValue(tender, total, data) : undefined;
      if (draft.terms === "now" && total && payment?.amount !== total)
        throw new Error("For a part payment, select credit or payment on delivery.");
      onIssued(await data.issue({ ...draft, payment, entries: entries.map(line => ({
        ...line, retail: products.get(line.productId)?.retail,
      })) }));
    }
    catch (err) { setError(err instanceof Error ? err.message : "The invoice could not be created."); }
    finally { setBusy(false); }
  }
  let total: number | undefined;
  let invalid = "";
  if (entries.length) {
    try { total = priceEntries(entries, products).total; }
    catch (err) { invalid = err instanceof Error ? err.message : "Check the items."; }
  }
  const canApply = unitPrice(0, bulk) !== null;
  return <>
    <InventoryHeader path="/inventory-hub" title={linked ? "Review invoice" : "New wholesale invoice"}
      description={shipment ? shipment.reference + " · Dispatch quantities are locked" : (data.demo ? "Local demo · " : "") + "Prices apply to this invoice only"}>
      <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
    </InventoryHeader>
    {accounts && <fieldset className="stock-panel space-y-3 p-4" disabled={busy}>
      <div className="stock-toolbar"><strong>Payment terms</strong>
        <div className="stock-actions">
          {(["now", "credit", "delivery"] as const).map(term => <Button key={term} aria-pressed={draft.terms === term}
            variant={draft.terms === term ? "default" : "outline"} onClick={() => {
              if (term === draft.terms) return;
              change({ terms: term }); setPaid(false); setTender(emptyTender);
              setPick(term !== "now" && !draft.customerId);
            }}>{termLabels[term]}</Button>)}
        </div>
      </div>
      <div className="stock-toolbar">
        <p>{!draft.terms ? "Choose terms for this invoice." : draft.terms === "now" ? "Record payment in full." :
          draft.terms === "credit" ? "Leave the balance on account. Record a deposit only if received." :
            "Collect the balance when the customer receives the goods."}</p>
        <Button variant="outline" onClick={() => setPick(!pick)}>{pick ? "Close search" : draft.customerId ? "Change account" : "Find or create account"}</Button>
      </div>
      {pick && <Accounts api={accounts} select={row => {
        change({ customerId: row.id, customer: row.name, address: row.address }); setPick(false);
      }} />}
      {draft.terms && required && !pick && <p role="status">Select a customer account to track the balance.</p>}
    </fieldset>}
    <fieldset className="stock-panel wholesale-fields p-4" disabled={busy}>
      <label>Dispatch from<select value={draft.originId} disabled={linked || entries.length > 0}
        onChange={e => change({ originId: e.target.value })}>
        {data.sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
      </select></label>
      <label>{linked ? "Receiving branch" : "Customer"}<Input maxLength={180} value={draft.customer} readOnly={linked || !!draft.customerId || (!!accounts && draft.terms !== "now")}
        placeholder="Business name" onChange={e => change({ customer: e.target.value })} /></label>
      {linked && <label>Issue as<select value={draft.mode} onChange={e => {
        setPaid(false); setTender(emptyTender); change({ mode: e.target.value as InvoiceDraft["mode"] });
      }}>
        <option value="internal">Internal · no revenue or payable</option>
        <option value="wholesale">Wholesale sale</option>
      </select></label>}
      <label>Delivery address<Input maxLength={500} value={draft.address} onChange={e => change({ address: e.target.value })} /></label>
      <label>Description (optional)<Input maxLength={500} placeholder="Route or order number" value={draft.description ?? ""}
        onChange={e => change({ description: e.target.value })} /></label>
    </fieldset>
    <section className="stock-panel min-w-0" inert={busy}>
      {!linked && <div className="space-y-2 border-b p-4">
        <InventorySearch label="Find product, SKU or barcode" value={query} onChange={value => {
          setQuery(value); setHits([]); setSearching(!!value.trim() && !!search); setError("");
        }} />
        {searching && <p role="status">Finding products…</p>}
        {query.trim() && !error && !searching && !results.length && <p>No available products match.</p>}
        {results.map(p => <div key={p.id} className="flex items-center justify-between gap-2 border-t pt-2">
          <span>{p.name}<small className="block text-muted-foreground">{p.sku} · {p.available} available · {money(p.retail / 100)}</small></span>
          <Button variant="outline" size="sm" disabled={entries.some(item => item.productId === p.id)}
            onClick={() => {
              change({ entries: [...entries, { productId: p.id, method: "discount", value: "0", quantity: 1 }] });
              if (search) setAdded([...added.filter(item => item.id !== p.id), p]);
              setHits([]); setQuery("");
            }}><Plus /> Add</Button>
        </div>)}
      </div>}
      {entries.length > 0 && <>
        <div className="stock-toolbar bg-muted/30">
          <div><h2 className="font-semibold">Set prices together</h2>
            <p className="text-xs text-muted-foreground">Discounts use the original selling price.</p></div>
          <PriceField name="group" price={bulk} setPrice={setBulk} />
          <div className="stock-actions">
            <Button variant="outline" disabled={!canApply || !selected.length} onClick={() => apply(false)}>
              Apply to selected ({selected.length})</Button>
            <Button disabled={!canApply} onClick={() => apply(true)}>Apply to all</Button>
          </div>
        </div>
        <Table clientDataControls={false}>
          <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>Units</TableHead><TableHead>Pricing</TableHead>
            <TableHead>Unit price</TableHead><TableHead>Amount</TableHead>{!linked && <TableHead>Remove</TableHead>}
          </TableRow></TableHeader>
          <TableBody>{entries.map(line => {
            const id = line.productId;
            const p = products.get(id);
            const unit = p ? unitPrice(p.retail, line) : null;
            return <TableRow key={id}>
              <TableCell><label className="flex items-start gap-2">
                <Checkbox className="mt-1" checked={selected.includes(id)} aria-label={"Select " + p?.name}
                  onCheckedChange={checked => setSelected(checked === true ? [...selected, id] : selected.filter(value => value !== id))} />
                <span>{p?.name ?? "Product unavailable"}{p && <small className="block text-muted-foreground">{p.sku} · Retail {money(p.retail / 100)}</small>}</span>
              </label></TableCell>
              <TableCell>{linked ? line.quantity : <Input className="w-20" inputMode="numeric" aria-label={"Units for " + p?.sku}
                value={line.quantity || ""} onChange={e => {
                  const quantity = draftUnits(e.target.value, 8);
                  if (quantity !== null) edit(id, { quantity });
                }} />}</TableCell>
              <TableCell><PriceField name={p?.sku ?? id} price={line} setPrice={entry => edit(id, entry)} /></TableCell>
              <TableCell>{unit === null ? "—" : money(unit / 100)}</TableCell>
              <TableCell>{unit === null || !Number.isSafeInteger(unit * line.quantity) ? "—" : money(unit * line.quantity / 100)}</TableCell>
              {!linked && <TableCell><Button variant="ghost" size="icon" aria-label={"Remove " + p?.sku} onClick={() => {
                change({ entries: entries.filter(item => item.productId !== id) });
                setSelected(selected.filter(value => value !== id));
              }}><Trash2 /></Button></TableCell>}
            </TableRow>;
          })}</TableBody>
        </Table>
      </>}
      {draft.mode === "wholesale" && total !== undefined && total > 0 && <>
        {(!accounts || (draft.terms && draft.terms !== "now")) && <div className="stock-toolbar border-t">
          <span className="font-medium">{accounts ? "Received today" : "Payment"}</span>
          <div className="stock-tabs">
            <Button variant={paid ? "outline" : "default"} aria-pressed={!paid} onClick={() => setPaid(false)}>{accounts ? "Nothing received" : "Unpaid"}</Button>
            <Button variant={paid ? "default" : "outline"} aria-pressed={paid} onClick={() => setPaid(true)}>Record payment</Button>
          </div>
        </div>}
        {(paid || draft.terms === "now") && <PaymentFields data={data} balance={total} value={tender} change={setTender} />}
      </>}
      <p role="alert" className="p-4 text-destructive empty:hidden">{invalid || error}</p>
      <div className="stock-toolbar">
        <p>{entries.length} items · {entries.reduce((sum, item) => sum + item.quantity, 0)} units</p>
        <strong className="text-lg">{draft.mode === "internal" ? "Transfer value" : "Total"} {total === undefined ? "—" : money(total / 100)}</strong>
        <Button onClick={issue} disabled={busy || pick || required || total === undefined || !draft.customer.trim()}>{data.demo ? "Create demo invoice" : "Issue invoice"}</Button>
      </div>
    </section>
  </>;
}
