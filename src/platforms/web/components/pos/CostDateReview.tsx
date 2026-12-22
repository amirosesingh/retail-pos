import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { reviewPurchaseCosts } from "@/core/api/effective-cost";
import { costBatches, costGroupReady, previewProfit, type CostBatch, type CostTiming } from "@/lib/effective-cost";
import { requestBackgroundRefresh } from "@/lib/background-refresh";
import type { Product } from "@/core/types/pos-types";
import type { CostChange } from "@/lib/inventory-purchase-cost";
import { money, usePos } from "@/lib/pos-store";
import { sessionEpoch } from "@/lib/session-epoch";
import { effectiveTimeZone, posDayKey } from "@/lib/time-zone";
import { useReportSales } from "@/lib/use-report-sales";
import type { ProfitReport } from "@/lib/profit-report";

const sourceLabels = {
  now: "New sales only", created: "Product creation", first: "First stock received",
  missing: "Fill missing costs", custom: "Selected date",
};

function figures(report: ProfitReport) {
  const { revenue, profit, marginPct } = report.totals;
  if (!report.included) return "Unavailable";
  return money(profit) + (revenue > 0 ? " · " + marginPct.toFixed(2) + "%" : "") +
    (report.included < report.count ? ` (${report.included}/${report.count} bills)` : "");
}

export function CostDateReview({ changes, timing, date, staff, stale, selected, onBack, onDone, setBusy }: {
  changes: CostChange[]; timing: CostTiming; date: string; staff: string; stale: boolean; selected: Product[];
  onBack: () => void; onDone: (applied: Map<string, number>) => void; setBusy: (b: boolean) => void;
}) {
  const { state, currentStore } = usePos();
  const [input] = useState(() => ({ changes, timing, date, staff, branch: currentStore.id, epoch: sessionEpoch() }));
  const [batches, setBatches] = useState<CostBatch[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const [saved, setSaved] = useState(0);
  const [retry, setRetry] = useState<string>();
  const applied = useRef(new Map<string,number>());
  const branch = currentStore.id;
  const same = input.branch === branch && input.epoch === sessionEpoch() && input.staff === staff;
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    void (async () => {
      const groups = costBatches(input.changes,input.branch,input.staff,input.timing,input.date);
      const checked = [];
      for (const group of groups) checked.push(await reviewPurchaseCosts(group,false,input.epoch,abort.signal));
      if (!abort.signal.aborted) setBatches(checked);
    })().catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [input]);
  const rows = useMemo(() => batches.flatMap(b => b.plan), [batches]);
  const products = useMemo(() => new Map(state.products.map(p => [p.id,p.name])), [state.products]);
  const amounts = useMemo(() => new Map(input.changes.map(c => [c.id,c])), [input]);
  const earliest = rows.reduce((start,r) => r.bills && r.from ? Math.min(start,Date.parse(r.firstBill ?? r.from)) : start, Infinity);
  const latest = rows.reduce((end,r) => r.bills ? Math.max(end, r.lastBill ? Date.parse(r.lastBill) : Date.now()) : end, 0);
  const hasSales = Number.isFinite(earliest);
  const history = useReportSales([], [branch], hasSales ? posDayKey(earliest) : posDayKey(), latest ? posDayKey(latest) : posDayKey(), same && hasSales, "cloud");
  const rules = state.settings.integrations.totalUnitCost;
  const impact = useMemo(() => previewProfit(batches,state.products,history.sales,rules),
    [batches,state.products,history.sales,rules]);
  const loading = hasSales && (history.loading || history.refreshing);
  const changed = stale && !retry;
  const blocked = !same || changed || !rows.length || saving || loading || !!history.error || !impact.complete;
  const format = new Intl.DateTimeFormat("en-GB",{ dateStyle:"medium", timeStyle:"medium", timeZone:effectiveTimeZone() });
  const submit = async () => {
    const signal = controller.current?.signal;
    if (blocked || pending.current || !signal) return;
    pending.current = true;
    setSaving(true); setBusy(true); setError("");
    try {
      for (const batch of batches) {
        if (applied.current.has(batch.request.items[0]!.id)) continue;
        if (stale && !costGroupReady(batch, retry, selected)) {
          setRetry(undefined);
          throw new Error("Inventory changed. Review the remaining products again.");
        }
        setRetry(batch.operation);
        const confirmed = await reviewPurchaseCosts(batch,true,input.epoch,signal);
        for (const row of confirmed.plan) {
          const item = amounts.get(row.id)!;
          applied.current.set(row.id,row.keepCurrent ? item.cost : item.next);
        }
        setSaved(applied.current.size);
      }
      onDone(applied.current);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to verify the save.");
    } finally {
      pending.current = false;
      setSaving(false); setBusy(false);
      if (input.epoch === sessionEpoch()) requestBackgroundRefresh();
    }
  };
  if (!same) return <p role="alert">Session changed. Reopen Inventory.</p>;
  return <>
    {!rows.length && !error && <p role="status">Checking receipt dates and subsequent costs…</p>}
    {rows.length > 0 && <>
      <p className="text-sm font-medium">{currentStore.name} · {effectiveTimeZone()}</p>
      <div className="max-h-[30dvh] divide-y overflow-y-auto rounded-xl border text-sm">
        {rows.map(row => {
          const item = amounts.get(row.id)!;
          return <div key={row.id} className="space-y-1 p-3">
            <p className="font-medium [overflow-wrap:anywhere]">{products.get(row.id)} · {money(item.next)}</p>
            <p className="text-xs">{sourceLabels[row.source]}{row.from && " · " + format.format(Date.parse(row.from))}
              {row.until && " to before " + format.format(Date.parse(row.until))} · {row.bills} earlier {row.bills === 1 ? "bill" : "bills"}</p>
            {row.source === "created" && <p className="text-xs text-muted-foreground">{timing === "first"
              ? "No verified receipt. Using the product creation date." : "The item was created after the selected time."}</p>}
            <p className="text-xs text-muted-foreground">{row.keepCurrent ? "Later cost protected. Current cost stays " + money(item.cost)
              : "Current cost " + money(item.cost) + " → " + money(item.next)}</p>
          </div>;
        })}
      </div>
      {hasSales && (loading ? <p role="status">Checking earlier bills…</p> :
        history.error || !impact.complete ? <p role="alert">Could not match all bills. Go back and review again.</p> :
        <div className="space-y-1 rounded-xl bg-muted p-3 text-xs">
          <strong>Profit and margin · {impact.count} affected {impact.count === 1 ? "bill" : "bills"} · before → after</strong>
          {([["Purchase cost",impact.purchase],["Total unit cost (est.)",impact.total]] as const).map(([label, pair]) =>
            <div key={label}><p>{label}</p><p className="font-medium tabular-nums">{figures(pair.before)} → {figures(pair.after)}</p></div>)}
          <p>Only bills with complete costs contribute. Estimated totals use current charges.</p>
        </div>)}
      <p className="text-xs text-muted-foreground">Earlier corrections apply to this branch only. Automatic first costs and current purchase costs are shared across the catalogue. Original receipts, payments, variants and quantities stay unchanged.</p>
      {batches.length>1 && <p className="text-xs">Saves in groups of 100. Confirmed groups remain saved if a later group stops.</p>}
    </>}
    {saved>0 && <p role="status">{saved} of {changes.length} confirmed.</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {changed && !saving && <p role="alert">Inventory changed. Reopen the selection before saving.</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" disabled={saving} onClick={() => saved ? onDone(applied.current) : onBack()}>{saved ? "Close" : "Back"}</Button>
      <Button disabled={blocked} onClick={submit}>{saving ? "Saving…" : retry ? "Retry same save" : "Save " + rows.length + (rows.length === 1 ? " cost" : " costs")}</Button>
    </div>
  </>;
}
