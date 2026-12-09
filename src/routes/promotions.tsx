import { useCampaignTime } from "@/lib/use-campaign-time";
import { ClearanceCampaigns } from "@/components/ClearanceCampaigns";
import { useMembershipTiers } from "@/lib/membership-tiers";
import { Table } from "@/components/ui/table";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { keepExistingMarketingOption, marketingSelectionError } from "@/lib/marketing-catalogue";
import { Crown, Gift, Pencil, Percent, Plus, Sparkles, Trash2, Trophy } from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { money, usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { ITEM_SALE_CLIENTS_READY, setPublicFlag, usePublicFlags } from "@/lib/public-flags";
import { isLive } from "@/lib/pos-promotions";
import type { DiscountType, MemberTier, PromoType, Promotion } from "@/core/types/pos-types";

export const Route = createFileRoute("/promotions")({
  head: () => ({
    meta: [
      { title: "Promotions & Discounts — Retail" },
      {
        name: "description",
        content:
          "Configure loyalty point policies, free-of-charge gifts, birthday discounts and spend-threshold offers applied live at the register.",
      },
      { property: "og:title", content: "Promotions & Discounts — Retail" },
      {
        property: "og:description",
        content: "Point policies, FOC gifts, birthday and threshold discount rules.",
      },
    ],
  }),
  component: Promotions,
});

const typeLabel: Record<PromoType, string> = {
  item_sale: "Selected-item sale",
  points: "Flexible point policy",
  foc: "FOC (free item)",
  birthday: "Birthday discount",
  threshold: "Threshold discount",
  tier: "Membership tier discount",
  code: "Reusable campaign code",
};

const typeIcon: Record<PromoType, typeof Percent> = {
  item_sale: Percent,
  points: Trophy,
  foc: Gift,
  birthday: Sparkles,
  threshold: Percent,
  tier: Crown,
  code: Percent,
};


const blank = (): Promotion => ({
  id: crypto.randomUUID(),
  name: "",
  type: "points",
  active: true,
  pointsPerDollar: 1,
  minBill: 100,
  focQty: 1,
  value: 10,
  valueType: "percent",
  tierRates: { Bronze: 5, Silver: 10, Gold: 15 },
});

function Promotions() {
  const tiers = useMembershipTiers();
  const TIERS: MemberTier[] = [...new Set([...(tiers.data ?? []).map(tier => tier.name), "Bronze", "Silver", "Gold"])];
  const { state, currentStore, saveItemSales, upsertPromotion, removePromotion, togglePromotion } = usePos();
  const { can, isAdmin, canSwitchStores, terminalStoreId, user } = useAuth();
  const { flags, ready: flagsReady } = usePublicFlags();
  const [confirmingDevices, setConfirmingDevices] = useState(false);
  const [draft, setDraft] = useState<Promotion | null>(null);
  const [draftContext,setDraftContext]=useState<{branch:string;original?:Promotion}>({branch:state.currentStoreId});
  const catalogueProducts=useMemo(()=>{
    const visible=createCatalogueVisibility(state.settings,state.stores,state.transfers);
    return state.products.filter(product=>product.archived!==true&&visible(product,state.currentStoreId));
  },[state.settings,state.stores,state.transfers,state.products,state.currentStoreId]);
  const [itemSelection, setItemSelection] = useState<Record<string, string>>({});
  const [itemQuery, setItemQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const openDraft = (value: Promotion, original?: Promotion) => {
    setDraftContext({ branch: state.currentStoreId, original });
    setItemSelection(value.saleProductId ? { [value.saleProductId]: value.id } : {});
    setItemQuery("");
    setDraft(value);
  };
  const matches = useMemo(() => {
    const query = itemQuery.trim().toLowerCase();
    return catalogueProducts.filter(p => [p.name, p.sku, p.barcode].some(field => field?.toLowerCase().includes(query))).slice(0, 100);
  }, [catalogueProducts, itemQuery]);

  // Reusable codes are managed in Coupon Campaigns, not duplicated here.
  const catalogueIds = useMemo(() => new Set(catalogueProducts.map(p => p.id)), [catalogueProducts]);
  const rules = state.promotions.filter(p => p.type !== "code" && (p.type !== "item_sale" ||
    (p.saleProductId && catalogueIds.has(p.saleProductId) && (!p.codeClusterId || p.codeClusterId === currentStore.groupId))));

  const ownBranch = terminalStoreId || user?.storeId || state.currentStoreId;
  const campaigns = state.promotions.filter(rule => rule.saleCampaign && (canSwitchStores ||
    (rule.saleCampaign.scope === "BRANCH" && rule.saleCampaign.scopeId === ownBranch)));
  const allRules = [...rules, ...campaigns];
  const now = useCampaignTime(state.promotions);

  function summary(p: Promotion) {
    switch (p.type) {
      case "item_sale":
        return `${p.value}% off · ${catalogueProducts.find(product => product.id === p.saleProductId)?.name ?? "Catalogue item"}`;
      case "points":
        return `${p.pointsPerDollar ?? 1} pt per $1 spent`;
      case "foc": {
        const product = state.products.find((x) => x.id === p.focProductId);
        return `Spend ${money(p.minBill ?? 0)} → free ${p.focQty ?? 1} × ${product?.name ?? "—"}`;
      }
      case "birthday":
        return `${p.value ?? 0}% off during the member's birthday month`;
      case "threshold":
        return `Spend ${money(p.minBill ?? 0)} → ${
          p.valueType === "percent" ? `${p.value ?? 0}% off` : `${money(p.value ?? 0)} off`
        }`;
      case "tier":
        return TIERS.map((t) => `${t}: ${p.tierRates?.[t] ?? 0}%`).join(" · ");
      case "code":
        return `${p.value ?? 0}${p.valueType === "percent" ? "%" : " fixed"} off with code`;
    }
  }

  if (!can("can_manage_promotions")) {
    return (
      <AppShell>
        <div className="p-6">
          <h1 className="text-2xl font-semibold">Promotions & discounts</h1>
          <p className="mt-2 text-sm text-muted-foreground page-description">
            You do not have permission to manage promotion rules. Active offers are applied automatically
            on your register.
          </p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="pos-page-container">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold">Promotions & discounts</h1>
            <p className="text-sm text-muted-foreground page-description">
              {allRules.filter((p) => isLive(p, new Date(now))).length} live · {allRules.length} rules configured
            </p>
          </div>
          <Button onClick={() => openDraft(blank())}>
            <Plus className="size-4" /> Add promotion / rule
          </Button>
        </header>

        <ClearanceCampaigns rules={campaigns} now={now} />

        <div className="overflow-x-auto rounded-lg border border-border">
          <Table tableId="routes/promotions.native#1" clientDataControls={false} className="w-full text-sm">
            <thead className="bg-surface-2 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Rule</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">Configuration</th>
                <th className="px-3 py-2">Window</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rules.map((p) => {
                const Icon = typeIcon[p.type] ?? Percent;
                const live = isLive(p);
                return (
                  <tr key={p.id} className="align-middle">
                    <td className="px-3 py-2">
                      <button
                        className="font-medium hover:text-primary"
                        onClick={() => openDraft(p,p)}
                      >
                        {p.name || "Untitled rule"}
                      </button>
                    </td>
                    <td className="px-3 py-2">
                      <span className="flex items-center gap-2 text-muted-foreground">
                        <Icon className="size-4" /> {typeLabel[p.type]}
                      </span>
                    </td>
                    <td className="numeric px-3 py-2 text-xs">{summary(p)}</td>
                    <td className="numeric px-3 py-2 text-xs text-muted-foreground">
                      {p.startDate || "—"} → {p.endDate || "—"}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={p.active}
                          onCheckedChange={(v) => {
                            void togglePromotion(p.id, v).catch((error) =>
                              notifyError(error, "Updating promotion"),
                            );
                          }}
                          aria-label={`Toggle ${p.name}`}
                        />
                        <Badge
                          variant="outline"
                          className={
                            live
                              ? "border-success/40 bg-success/10 text-success"
                              : "text-muted-foreground"
                          }
                        >
                          {p.active ? (live ? "Active" : "Out of window") : "Inactive"}
                        </Badge>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit ${p.name || "promotion"}`}
                        title="Edit promotion"
                        onClick={() => openDraft(p, p)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${p.name || "promotion"}`}
                        title="Delete promotion"
                        onClick={async () => {
                          try {
                            await removePromotion(p.id);
                            toast.success("Promotion removed");
                          } catch (error) {
                            notifyError(error, "Removing promotion");
                          }
                        }}
                      >
                        <Trash2 className="size-4 text-destructive" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
              {!rules.length && (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center text-muted-foreground">
                    No other promotion rules.
                  </td>
                </tr>
              )}
            </tbody>
          </Table>
        </div>
      </div>

      <Dialog open={!!draft} onOpenChange={(o) => !o && !saving && setDraft(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{draft?.name ? "Edit promotion" : "Add promotion / rule"}</DialogTitle>
          </DialogHeader>
          {draft && (
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 space-y-1">
                <Label className="text-xs text-muted-foreground">Rule name</Label>
                <Input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="Double points weekend"
                />
              </div>
              <div className="col-span-2 space-y-1">
                <Label className="text-xs text-muted-foreground">Promo type</Label>
                <ThemedSelect
                  ariaLabel="Promo type"
                  value={draft.type}
                  onChange={(v) => setDraft({ ...draft, type: v as PromoType, ...(v === "item_sale" ? { valueType: "percent" as const } : {}) })}
                  options={(Object.keys(typeLabel) as PromoType[]).filter((t) => t !== "code" && (t !== "item_sale" || !!draftContext.original) && (!draftContext.original || (t === "item_sale") === (draftContext.original.type === "item_sale"))).map((t) => ({
                    value: t,
                    label: typeLabel[t],
                  }))}
                />
              </div>

              <div className="col-span-2 space-y-1">
                <Label className="text-xs text-muted-foreground">
                  Partner / collaborator (optional)
                </Label>
                <Input
                  value={draft.partner ?? ""}
                  onChange={(e) => setDraft({ ...draft, partner: e.target.value })}
                  placeholder="e.g. Sarah — Instagram"
                />
                <p className="text-[11px] text-muted-foreground">
                  Coupon redemptions from this rule are grouped under this name in the Coupon Usage
                  report, so collaboration payouts are easy to total.
                </p>
              </div>

              {draft.type === "item_sale" && <fieldset disabled={saving} className="col-span-2 space-y-3">
                {!flags.itemSaleClientsReady && <div className="rounded-lg border p-3 text-sm">
                  <p>Before the first selected-item sale, update every web, Windows and mobile selling device, including offline tills. Older versions charge the regular price and may fail to display Marketing.</p>
                  {isAdmin ? <Button type="button" variant="outline" className="mt-2" disabled={!flagsReady || confirmingDevices} onClick={async () => {
                    setConfirmingDevices(true);
                    try {
                      await setPublicFlag(ITEM_SALE_CLIENTS_READY, true);
                      toast.success("Device compatibility confirmed");
                    } catch (error) { notifyError(error, "Confirming device compatibility"); }
                    finally { setConfirmingDevices(false); }
                  }}>I confirm all selling devices support selected-item sales</Button> : <p className="mt-2">An administrator can confirm the devices here.</p>}
                </div>}
                <label className="block text-sm">Percent off
                  <Input type="number" min="0.01" max="100" step="0.01" value={draft.value ?? ""}
                    onChange={e => {
                      const percent = e.currentTarget.valueAsNumber;
                      setDraft({ ...draft, value: Number.isFinite(percent) ? percent : undefined, valueType: "percent" });
                    }} />
                </label>
                <p className="text-xs text-muted-foreground">{currentStore.groupId ? "Applies at branches in this cluster that carry the selected items." : "Applies wherever the selected catalogue items are sold."} Cashiers receive the sale price automatically.</p>
                <label className="block text-sm">Products ({Object.keys(itemSelection).length} selected)
                  <Input placeholder="Search name, SKU or barcode" value={itemQuery} onChange={e => setItemQuery(e.target.value)} />
                </label>
                <div className="max-h-48 overflow-y-auto rounded-md border p-2">
                  {matches.map(product => <label key={product.id} className="flex items-center gap-2 py-1 text-sm">
                    <Checkbox checked={!!itemSelection[product.id]}
                      disabled={!!draftContext.original && !!draft.saleProductId && draft.saleProductId !== product.id}
                      onCheckedChange={checked => {
                        const id = draftContext.original?.id ?? crypto.randomUUID();
                        setItemSelection(prior => {
                          const next = { ...prior };
                          if (checked === true) next[product.id] = prior[product.id] ?? id;
                          else delete next[product.id];
                          return next;
                        });
                      }} />{product.name} · {product.sku}
                  </label>)}
                  {!matches.length && <p className="text-sm">No matching products.</p>}
                </div>
                {matches.length === 100 && <p className="text-xs">Showing the first 100 matches. Search to narrow the list.</p>}
              </fieldset>}

              {draft.type === "points" && (
                <div className="col-span-2 space-y-1">
                  <Label className="text-xs text-muted-foreground">Points per $1 spent</Label>
                  <Input
                    className="numeric"
                    value={draft.pointsPerDollar ?? 1}
                    onChange={(e) =>
                      setDraft({ ...draft, pointsPerDollar: Number(e.target.value) || 0 })
                    }
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Applies immediately to every future transaction.
                  </p>
                </div>
              )}

              {draft.type === "foc" && (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Minimum bill</Label>
                    <Input
                      className="numeric"
                      value={draft.minBill ?? 0}
                      onChange={(e) => setDraft({ ...draft, minBill: Number(e.target.value) || 0 })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Free quantity</Label>
                    <Input
                      className="numeric"
                      value={draft.focQty ?? 1}
                      onChange={(e) => setDraft({ ...draft, focQty: Number(e.target.value) || 1 })}
                    />
                  </div>
                  <div className="col-span-2 space-y-1">
                    <Label className="text-xs text-muted-foreground">Free product</Label>
                    <ThemedSelect
                      ariaLabel="Free product"
                      placeholder="Select a product…"
                      value={draft.focProductId ?? ""}
                      onChange={(v) => setDraft({ ...draft, focProductId: v })}
                      options={keepExistingMarketingOption(catalogueProducts.map((p) => ({
                        value: p.id,
                        label: `${p.name} · ${money(p.price)}`,
                      })),draft.focProductId,draftContext.original?.type==="foc"?draftContext.original.focProductId:undefined,"product")}
                    />
                  </div>
                </>
              )}

              {draft.type === "tier" && (
                <div className="col-span-2 space-y-2">
                  <Label className="text-xs text-muted-foreground">
                    Discount percent by membership tier
                  </Label>
                  <div className="grid grid-cols-3 gap-2">
                    {TIERS.map((t) => (
                      <div key={t} className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">{t}</Label>
                        <Input
                          className="numeric"
                          value={draft.tierRates?.[t] ?? 0}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              tierRates: {
                                ...{ Bronze: 0, Silver: 0, Gold: 0 },
                                ...(draft.tierRates ?? {}),
                                [t]: Number(e.target.value) || 0,
                              },
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Auto-applies at the register as soon as a member is attached to the ticket.
                  </p>
                </div>
              )}
              {draft.type === "birthday" && (
                <div className="col-span-2 space-y-1">
                  <Label className="text-xs text-muted-foreground">Discount percent</Label>
                  <Input
                    className="numeric"
                    value={draft.value ?? 0}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        value: Number(e.target.value) || 0,
                        valueType: "percent",
                      })
                    }
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Triggers when the attached member's birthday month matches the current month.
                  </p>
                </div>
              )}

              {draft.type === "threshold" && (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Minimum bill</Label>
                    <Input
                      className="numeric"
                      value={draft.minBill ?? 0}
                      onChange={(e) => setDraft({ ...draft, minBill: Number(e.target.value) || 0 })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Discount value</Label>
                    <div className="flex items-center gap-1">
                      <Input
                        className="numeric"
                        value={draft.value ?? 0}
                        onChange={(e) => setDraft({ ...draft, value: Number(e.target.value) || 0 })}
                      />
                      <div className="flex overflow-hidden rounded-md border border-border">
                        {(["amount", "percent"] as DiscountType[]).map((t) => (
                          <button
                            key={t}
                            onClick={() => setDraft({ ...draft, valueType: t })}
                            className={`px-2 py-1.5 text-xs ${
                              (draft.valueType ?? "amount") === t
                                ? "bg-primary/15 text-primary"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {t === "amount" ? "$" : "%"}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              )}

              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Start date (optional)</Label>
                <Input
                  type="date"
                  value={draft.startDate ?? ""}
                  onChange={(e) => setDraft({ ...draft, startDate: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">End date (optional)</Label>
                <Input
                  type="date"
                  value={draft.endDate ?? ""}
                  onChange={(e) => setDraft({ ...draft, endDate: e.target.value })}
                />
              </div>
              <div className="col-span-2 flex items-center justify-between rounded-md border border-border px-3 py-2">
                <span className="text-sm">Active</span>
                <Switch
                  checked={draft.active}
                  onCheckedChange={(v) => setDraft({ ...draft, active: v })}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button disabled={saving || (draft?.type === "item_sale" && !flags.itemSaleClientsReady)}
              onClick={async () => {
                if (!draft || savingRef.current) return;
                if (!draft.name.trim()) {
                  toast.error("Rule name is required");
                  return;
                }
                if (draft.type === "foc" && !draft.focProductId) {
                  toast.error("Select the free product for this rule");
                  return;
                }
                if(draft.type==="foc") {
                  const error=marketingSelectionError({kind:"product",value:draft.focProductId},
                    draftContext.original?.type==="foc"?{kind:"product",value:draftContext.original.focProductId}:undefined,
                    catalogueProducts,draftContext.branch,state.currentStoreId);
                  if(error) {toast.error(error);return;}
                }
                if (draft.type === "item_sale") {
                  if (!draft.value || !Number.isFinite(draft.value) || draft.value <= 0 || draft.value > 100) return void toast.error("Enter a percentage above zero and up to 100.");
                  if (draft.startDate && draft.endDate && draft.startDate > draft.endDate) return void toast.error("End date must be on or after the start date.");
                  const ids = Object.keys(itemSelection);
                  if (!ids.length || ids.some(id => !catalogueIds.has(id)) || state.currentStoreId !== draftContext.branch) return void toast.error("Select products from the current branch catalogue.");
                }
                savingRef.current = true;
                setSaving(true);
                try {
                  if (draft.type === "item_sale") {
                    const target = await saveItemSales(Object.entries(itemSelection).map(([saleProductId, id]) => ({
                      id, saleProductId, name: draft.name.trim(), type: "item_sale", active: draft.active,
                      valueType: "percent", value: draft.value, startDate: draft.startDate, endDate: draft.endDate,
                      codeClusterId: draftContext.original ? draftContext.original.codeClusterId : currentStore.groupId || null,
                      partner: draft.partner,
                    })));
                    toast.success(target === "cloud" ? "Item sale saved" : "Item sale saved locally · upload pending");
                  } else {
                    await upsertPromotion(draft);
                    toast.success("Promotion saved");
                  }
                  setDraft(null);
                } catch (e) {
                  notifyError(e, "Saving the promotion");
                } finally {
                  savingRef.current = false;
                  setSaving(false);
                }
              }}
            >
              Save promotion
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
