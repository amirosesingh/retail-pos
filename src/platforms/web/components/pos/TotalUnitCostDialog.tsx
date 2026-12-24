import { useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/lib/pos-auth";
import { usePos } from "@/lib/pos-store";
import { emptyUnitCostSettings, updateUnitCostRules, validUnitCostRule } from "@/lib/total-unit-cost";
import { notifyError } from "@/lib/notify";

export function TotalUnitCostDialog({ open, onOpenChange, selected, initialTarget = "default", productName }: { open: boolean; onOpenChange: (open: boolean) => void; selected: string[]; initialTarget?: "default" | "selected"; productName?: string }) {
  const { state, updateGlobalSettings, saveConfiguredSettings } = usePos();
  const { isAdmin, can } = useAuth();
  const settings = state.settings.integrations.totalUnitCost ?? emptyUnitCostSettings;
  const [target, setTarget] = useState<"default" | "selected" | "reset">(initialTarget);
  const startingRule = initialTarget === "selected" && selected.length === 1
    ? settings.overrides?.[selected[0]] ?? settings.defaultRule
    : settings.defaultRule;
  const [percent, setPercent] = useState(String(startingRule.percent));
  const [amount, setAmount] = useState(String(startingRule.amount));
  const [busy, setBusy] = useState(false);
  const rule = { percent: Number(percent), amount: Number(amount) };
  const allowed = isAdmin && can("can_view_cost_margin");
  const changeTarget = (next: "default" | "selected" | "reset") => {
    setTarget(next);
    const nextRule = next === "selected" && selected.length === 1
      ? settings.overrides?.[selected[0]] ?? settings.defaultRule
      : settings.defaultRule;
    setPercent(String(nextRule.percent));
    setAmount(String(nextRule.amount));
  };
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value); }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader><DialogTitle>Total Unit Cost</DialogTitle></DialogHeader>
      <p className="text-xs text-muted-foreground">Purchase Cost is the supplier cost before charges. Total Unit Cost adds your percentage and per-unit amount, and determines the catalog margin. Saved receipts and purchase costs stay unchanged. Estimated historical profit uses the current charges and may change.</p>
      {productName && <p className="rounded-md bg-muted/40 px-3 py-2 text-sm font-medium">{productName}</p>}
      <div className="space-y-2">
        <Label htmlFor="unit-cost-target">Apply to</Label>
        <select id="unit-cost-target" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={target} disabled={busy} onChange={e => changeTarget(e.target.value as typeof target)}>
          {!productName && <option value="default">All items using the default</option>}
          <option value="selected" disabled={!selected.length}>Selected items ({selected.length}) — custom override</option>
          <option value="reset" disabled={!selected.length}>Selected items ({selected.length}) — reset to default</option>
        </select>
      </div>
      {target !== "reset" && <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2"><Label htmlFor="unit-cost-percent">Additional %</Label><Input id="unit-cost-percent" type="number" min="0" max="10000" step="0.01" value={percent} disabled={busy} onChange={e => setPercent(e.target.value)} /></div>
        <div className="space-y-2"><Label htmlFor="unit-cost-amount">Amount per unit</Label><Input id="unit-cost-amount" type="number" min="0" max="100000000" step="0.01" value={amount} disabled={busy} onChange={e => setAmount(e.target.value)} /></div>
      </div>}
      <p className="text-xs text-muted-foreground">{target === "default" ? "New products and products without custom overrides use this default. Individual overrides are preserved." : target === "reset" ? "Only selected products return to the current default." : "Only selected products change; their custom rules stay fixed when the default changes."}</p>
      {!selected.length && <p className="text-xs text-muted-foreground">To edit particular products, select their row checkboxes before opening Actions, or use the pencil icon on a product row.</p>}
      <DialogFooter><Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={!allowed || busy || (target !== "default" && !selected.length) || (target !== "reset" && (!percent.trim() || !amount.trim() || !validUnitCostRule(rule)))} onClick={async () => {
        if (!allowed || busy) return;
        setBusy(true);
        try {
          const next = updateUnitCostRules(settings, target, selected, target === "reset" ? { percent: 0, amount: 0 } : rule);
          updateGlobalSettings({ integrations: { ...state.settings.integrations, totalUnitCost: next } });
          await saveConfiguredSettings();
          toast.success("Total Unit Cost settings saved");
          onOpenChange(false);
        } catch (error) { notifyError(error, "Saving Total Unit Cost"); }
        finally { setBusy(false); }
      }}>{busy ? "Saving…" : "Save"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
