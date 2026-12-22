import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { Product, Promotion } from "@/core/types/pos-types";
import { inventorySellingPrice } from "@/lib/inventory-filters";
import { displayedInventoryMargin, needsCostReview, productMargin } from "@/lib/inventory-metrics";
import { percentageCost, previewCost, type CostMode, type CostProgress } from "@/lib/inventory-purchase-cost";
import { money, usePos } from "@/lib/pos-store";
import { totalUnitCost, type TotalUnitCostSettings } from "@/lib/total-unit-cost";
import { effectiveTimeZone, posDateTimeInput } from "@/lib/time-zone";
import type { CostTiming } from "@/lib/effective-cost";
import { CostDateReview } from "./CostDateReview";
import { usePagination } from "./TablePagination";

const choices = [["below", "Below selling price"], ["of", "Of selling price"], ["amount", "Exact amount"]] as const;

export function PurchaseCostDialog({ products, offers, rules, showSku, onClose, administrator, individual }: {
  products: Product[];
  offers: Map<string, Promotion>;
  rules?: TotalUnitCostSettings;
  showSku: boolean;
  administrator?: string;
  individual?: boolean;
  onClose: (submitted: boolean, applied?: Map<string, number>) => void;
}) {
  const { updatePurchaseCosts } = usePos();
  const [initial] = useState(products);
  const [mode, setMode] = useState<CostMode>(individual ? "amount" : "below");
  const [percent, setPercent] = useState("");
  const [custom, setCustom] = useState(new Map<string, string>());
  const [excluded, setExcluded] = useState(new Set<string>());
  const [replace, setReplace] = useState(!!individual);
  const missing = initial.some(p => needsCostReview(p.cost));
  const [timing, setTiming] = useState<CostTiming>(missing ? "default" : "now");
  const [date, setDate] = useState("");
  const [posting, setPosting] = useState(false);
  const historical = timing === "first" || timing === "custom";
  const amountMode = mode === "amount";
  const [confirm, setConfirm] = useState(false);
  const [progress, setProgress] = useState<CostProgress>({ cloud: 0, local: 0, offline: 0 });
  const [phase, setPhase] = useState<"edit" | "saving" | "finished">("edit");
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const stale = products.length !== initial.length || products.some((p, i) =>
    p.id !== initial[i].id || p.price !== initial[i].price || p.cost !== initial[i].cost);
  const existing = initial.filter(p => !needsCostReview(p.cost)).length;
  const data = useMemo(() => initial.map(p => {
    const input = custom.get(p.id) || percent;
    const result = excluded.has(p.id) ? { status: "Excluded" as const } : previewCost(p, mode, input, replace, historical);
    const sale = inventorySellingPrice(p, offers.get(p.id));
    const next = result.status === "Ready" ? result.change.next : null;
    const total = next === null ? null : totalUnitCost(next, p.id, rules);
    const margin = total === null ? null : productMargin(sale, total);
    return { p, result, sale, next, total, margin };
  }), [initial, mode, custom, percent, replace, excluded, rules, offers, historical]);
  const changes = data.flatMap(row => row.result.status === "Ready" ? [row.result.change] : []);
  const invalid = data.filter(row => row.result.status.startsWith("Check")).length;
  const losses = data.filter(row => row.margin !== null && row.margin < 0).length;
  const overrides = data.filter(row => row.next !== null && custom.has(row.p.id)).length;
  const pager = usePagination(data, 10);
  const busy = posting || phase === "saving";
  const finished = phase === "finished";
  const completed = progress.local + progress.cloud;
  const processed = completed + progress.offline;
  const close = () => { if (!busy) onClose(processed > 0); };
  const blocked = stale || !changes.length || invalid > 0 || (timing === "custom" && !date);
  const save = async () => {
    if (blocked || !confirm || pending.current) return;
    pending.current = new AbortController();
    setPhase("saving");
    try {
      await updatePurchaseCosts(changes, setProgress, pending.current.signal);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check Inventory before retrying.");
    } finally {
      setPhase("finished");
    }
  };
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[92dvh] max-w-3xl gap-3 overflow-y-auto p-4 sm:p-5" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{confirm && administrator ? "Review cost dates" : individual ? "Set purchase cost" : "Set purchase costs"}</DialogTitle>
        <DialogDescription>{initial.length} selected · {confirm && administrator
          ? "Check the dates and any protected later costs."
          : "Shared products use the current cost across branches."}</DialogDescription>
      </DialogHeader>
      {confirm && administrator ? <CostDateReview changes={changes} timing={timing} date={date} staff={administrator}
        stale={stale} selected={products} setBusy={setPosting} onBack={() => setConfirm(false)}
        onDone={applied => onClose(true, applied)} /> : phase === "edit" ? <>
        {administrator && <fieldset className="min-w-0 space-y-2 text-sm">
          <legend className="font-medium">Apply purchase cost from</legend>
          <div className="flex flex-wrap gap-1.5">
            {([["default","Fill missing costs"],["now","Now onwards"],["first","First stock received"],["custom","Custom date and time"]] as const)
              .filter(([key]) => key !== "default" || missing).map(([key,label]) =>
              <button type="button" key={key} aria-pressed={timing === key} onClick={() => setTiming(key)}
                className="rounded-xl border px-3 py-2 text-xs font-medium aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary">{label}</button>)}
          </div>
          {timing === "custom" && <label className="block text-xs">Branch time · {effectiveTimeZone()}
            <Input type="datetime-local" className="min-w-0 max-w-full" max={posDateTimeInput(Date.now())}
              value={date} onChange={e => setDate(e.target.value)} /></label>}
          <p className="text-xs text-muted-foreground">{timing === "default" ? "Fill eligible gaps from product creation. Existing costs change from now." :
            timing === "now" ? "Earlier bills keep their costs, including missing costs." :
            "Correct this branch until the next recorded cost change. Review dates before saving."}</p>
        </fieldset>}
        <div className={administrator ? "grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_1fr_8rem]" :
          "grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_8rem]"}>
          {choices.filter(([key]) => administrator || key !== "amount").map(([value, label]) => {
            const example = percentageCost(100, percent || "30", value);
            return <button key={value} type="button" disabled={confirm} aria-pressed={mode === value}
              className="min-w-0 rounded-xl border p-2.5 text-left text-sm font-medium aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary"
              onClick={() => { if ((value === "amount") !== amountMode) { setCustom(new Map()); setPercent(""); } setMode(value); }}>
              {label}
              <span className="mt-1 block text-xs font-normal">{value === "amount" ? "Per unit" : example === null ? "Check percentage" :
                `${percent || "30"}% ${value === "below" ? "off" : "of"} 100 → ${example}`}</span>
            </button>;
          })}
          <label className={`flex min-w-0 items-center gap-2 text-sm font-medium sm:grid sm:gap-1 ${administrator ? "" : "col-span-2 sm:col-span-1"}`}>
            {amountMode ? "Amount" : "Percentage"}
            <Input value={percent} placeholder="e.g. 30" inputMode="decimal" disabled={confirm}
              className="min-w-0 flex-1 sm:w-full" onChange={e => setPercent(e.target.value)} />
          </label>
        </div>
        {!individual && existing > 0 && <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={replace} disabled={confirm} onCheckedChange={v => setReplace(v === true)} />
          Include {existing} with existing purchase costs
        </label>}
        <p className="text-xs text-muted-foreground">
          {!individual && "Leave a row blank to use the group value. Untick free items. "}Margin includes charges and fixed discounts.
        </p>
        <div className="max-h-[41dvh] min-h-32 overflow-y-auto rounded-xl border">
          <div className="sticky top-0 z-10 hidden grid-cols-[2fr_1fr_1fr_5rem_1fr_1fr_1fr] items-center gap-2 bg-muted p-2 text-right text-xs font-medium sm:grid">
            <span className="text-left">Product</span><span>Regular</span><span>Current</span>
            <span>{amountMode ? "Amount" : "Row %"}</span><span>New cost</span><span>Total unit</span><span>Margin</span>
          </div>
          {pager.pageItems.map(({ p, result, sale, next, total, margin }) => {
            const locked = result.status === "Protected";
            const skip = excluded.has(p.id);
            return <div key={p.id} className="grid min-w-0 grid-cols-3 items-center gap-2 border-b p-2 text-right text-xs tabular-nums last:border-0 sm:grid-cols-[2fr_1fr_1fr_5rem_1fr_1fr_1fr]">
              <label className="col-span-3 flex min-w-0 items-center gap-2 text-left font-medium sm:col-span-1">
                <Checkbox aria-label={`Include ${p.name}`} checked={!locked && !skip} disabled={locked || confirm}
                  onCheckedChange={checked => setExcluded(prev => {
                    const copy = new Set(prev);
                    if (checked) copy.delete(p.id); else copy.add(p.id);
                    return copy;
                  })} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}
                  {showSku && p.sku && <span className="block font-normal text-muted-foreground">{p.sku}</span>}
                  {sale !== p.price && <span className="block text-primary">Sale {money(sale)}</span>}
                </span>
              </label>
              <span><small className="block text-[0.72rem] text-muted-foreground sm:hidden">Regular</small>{money(p.price)}</span>
              <span><small className="block text-[0.72rem] text-muted-foreground sm:hidden">Current</small>{needsCostReview(p.cost) ? "Review" : money(p.cost)}</span>
              <label><small className="block text-[0.72rem] text-muted-foreground sm:hidden">{amountMode ? "Amount" : "Row %"}</small>
                <Input value={custom.get(p.id) ?? ""} aria-label={`${amountMode ? "Cost" : "Percentage"} for ${p.name}`}
                  disabled={confirm || skip || locked} inputMode="decimal" placeholder={skip || locked ? "—" : percent || (amountMode ? "0.00" : "%")}
                  className="h-8 min-w-0 px-1 text-right" onChange={e => {
                    const value = e.target.value;
                    setCustom(prev => {
                      const copy = new Map(prev);
                      if (value) copy.set(p.id, value); else copy.delete(p.id);
                      return copy;
                    });
                  }} />
              </label>
              <span className="font-semibold text-primary"><small className="block text-[0.72rem] font-normal text-muted-foreground sm:hidden">New cost</small>
                {next === null ? result.status : money(next)}</span>
              <span><small className="block text-[0.72rem] text-muted-foreground sm:hidden">Total unit</small>{total === null ? "—" : money(total)}</span>
              <span className={margin !== null && margin < 0 ? "font-semibold text-destructive" : ""}>
                <small className="block text-[0.72rem] text-muted-foreground sm:hidden">Margin</small>{margin === null ? "—" : `${displayedInventoryMargin(margin)}%`}
              </span>
            </div>;
          })}
        </div>
        {pager.pageCount > 1 && <div className="flex items-center justify-end gap-2 text-xs">
          {pager.from}–{pager.to} of {pager.total}
          <Button variant="outline" size="icon" aria-label="Previous costs" disabled={pager.page === 1} onClick={() => pager.setPage(pager.page - 1)}><ChevronLeft /></Button>
          <Button variant="outline" size="icon" aria-label="Next costs" disabled={pager.page === pager.pageCount} onClick={() => pager.setPage(pager.page + 1)}><ChevronRight /></Button>
        </div>}
        <div className="text-sm" role="status">
          {changes.length} to update · {initial.length - changes.length} unchanged
          {overrides > 0 && ` · ${overrides} custom ${overrides === 1 ? "rate" : "rates"}`}
          {losses > 0 && <span className="text-destructive"> · {losses} below cost</span>}
          {stale ? <p className="text-destructive">Products changed. Close and review your selection again.</p> :
            invalid > 0 && <p className="text-xs text-muted-foreground">{amountMode ? "Enter a positive cost with up to two decimal places." : "Enter 0–100% with up to two decimal places."} Each new cost must be at least 0.01. Fix or untick flagged products.</p>}
          {confirm && <p className="mt-1">Save these purchase costs? A first recorded cost can fill missing costs in older reports. Selling prices, stock, variant costs and receipt records stay unchanged.</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => confirm ? setConfirm(false) : close()}>{confirm ? "Back" : "Cancel"}</Button>
          {confirm ? <Button key="save" disabled={blocked} onClick={save}>Save {changes.length} {changes.length === 1 ? "cost" : "costs"}</Button> :
            <Button key="review" disabled={blocked} onClick={() => setConfirm(true)}>Review changes</Button>}
        </div>
      </> : <>
        <div role="status" className="space-y-2 text-sm">
          <strong>{busy ? "Updating" : "Saved"} {completed} of {changes.length} purchase costs</strong>
          {progress.local > 0 && <p>{progress.local} saved on this PC for synchronization.</p>}
          {progress.offline > 0 && <p>One cost queued, awaiting confirmation. Check synchronization before trying again.</p>}
          {error && <p role="alert" className="text-destructive">{initial.find(p => p.id === changes[processed]?.id)?.name} · {error}</p>}
          {finished && processed < changes.length && <p>{changes.length - processed} unconfirmed or not started. Review Inventory before continuing.</p>}
        </div>
        {finished && <Button className="justify-self-end" onClick={close}>Done</Button>}
      </>}
    </DialogContent>
  </Dialog>;
}
