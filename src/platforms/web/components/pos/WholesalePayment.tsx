import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { money } from "@/lib/pos-store";
import { hundredths, outstanding, type WholesaleDocument, type WholesaleWorkspaceData } from "@/lib/wholesale-documents";
import { emptyTender, tenderValue, type Tender } from "@/lib/wholesale-tender";

export function PaymentFields({ value, change, balance, data }: {
  value: Tender; change: (v: Tender) => void; balance: number; data: WholesaleWorkspaceData;
}) {
  const machines = data.machines ?? [];
  const cards = machines.find(m => m.id === value.accountId)?.acceptedCards ?? [];
  const amount = hundredths(value.amount);
  return <div className="space-y-3 border-t p-4">
    <div className="wholesale-fields">
      <label>Amount received<Input inputMode="decimal" value={value.amount}
        placeholder="0.00" onChange={e => change({ ...value, amount: e.target.value })} /></label>
      <label>Payment method<select value={value.method} onChange={e =>
        change({ ...emptyTender, amount: value.amount, method: e.target.value as Tender["method"] })}>
        <option value="cash">Cash</option><option value="bank">Bank transfer</option>
        {machines.length > 0 && <option value="card">Card machine</option>}
      </select></label>
      {value.method === "card" && <label>Card machine<select aria-label="Card machine" value={value.accountId} onChange={e =>
        change({ ...value, accountId: e.target.value, cardType: "" })}>
        <option value="">Choose machine</option>
        {machines.map(m => <option key={m.id} value={m.id}>{[m.name,m.bankName].filter(Boolean).join(" · ")}</option>)}
      </select></label>}
      {cards.length > 0 && <label>Card type<select value={value.cardType}
        onChange={e => change({ ...value, cardType: e.target.value })}>
        <option value="">Choose card type</option>
        {cards.map(card => <option key={card}>{card}</option>)}
      </select></label>}
      {value.method !== "cash" && <label>{value.method === "bank" ? "Bank reference" : "Slip reference"}
        <Input value={value.reference} maxLength={120} onChange={e => change({ ...value, reference: e.target.value })} /></label>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="outline" size="sm" onClick={() => change({ ...value, amount: (balance / 100).toFixed(2) })}>Full amount</Button>
      <span aria-live="polite">{amount !== null && amount <= balance ? "Remaining " + money((balance - amount) / 100)
        : value.amount ? "Check the amount" : "Outstanding " + money(balance / 100)}</span>
    </div>
  </div>;
}

export function CollectPayment({ doc, data, done }: {
  doc: WholesaleDocument; data: WholesaleWorkspaceData; done: (doc: WholesaleDocument) => void;
}) {
  const [value, change] = useState(emptyTender);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [id] = useState(() => crypto.randomUUID());
  async function save() {
    if (!data.collect || busy) return;
    setBusy(true);
    try { done(await data.collect(doc.id, id, tenderValue(value, outstanding(doc), data))); }
    catch (e) { setError(e instanceof Error ? e.message : "Check the payment."); }
    finally { setBusy(false); }
  }
  return <fieldset className="stock-panel print:hidden" disabled={busy}>
    <legend className="px-4 font-semibold">Record collection · {doc.reference}</legend>
    <PaymentFields data={data} value={value} change={change} balance={outstanding(doc)} />
    <div className="stock-toolbar">
      <p role="alert" className="text-destructive">{error}</p>
      <Button onClick={save}>Save collection</Button>
    </div>
  </fieldset>;
}
