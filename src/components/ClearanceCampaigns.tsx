import { useMemo, useRef, useState } from "react";
import { ClearanceItemImport } from "./ClearanceItemImport";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Checkbox } from "./ui/checkbox";
import { Switch } from "./ui/switch";
import { Dialog, DialogContent, DialogTitle, DialogFooter } from "./ui/dialog";
import { usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { useStoreGroups, selectableGroups, groupName } from "@/lib/store-groups";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { campaignStores, clearanceEdit, type ClearanceEdit } from "@/lib/clearance-campaign";
import {
  formatDateTime,
  effectiveTimeZone,
  posDateTimeInput,
  posDateTimeToIso,
} from "@/lib/time-zone";
import {
  ITEM_LIMITS_CLIENTS_READY,
  CLEARANCE_CLIENTS_READY,
  usePublicFlags,
  setPublicFlag,
} from "@/lib/public-flags";
import type { Promotion } from "@/core/types/pos-types";
import { notifyError } from "@/lib/notify";
import { toast } from "sonner";

function editFor(rule: Promotion): ClearanceEdit {
  const { scope, scopeId, productIds, startsAt, endsAt, revision } = rule.saleCampaign!;
  return {
    id: rule.id,
    previous: { scope, scopeId, revision },
    target: { scope, scopeId },
    value: {
      name: rule.name,
      mode: rule.saleCampaign?.mode ?? "fixed",
      active: rule.active,
      percent: rule.value!,
      itemLimits: rule.saleCampaign?.itemLimits,
      productIds,
      startsAt,
      endsAt,
      revision: crypto.randomUUID(),
    },
  };
}

export function ClearanceCampaigns({ rules, now }: { rules: Promotion[]; now: number }) {
  const { state, saveClearanceCampaign } = usePos();
  const { isAdmin, canSwitchStores, terminalStoreId, user } = useAuth();
  const groups = useStoreGroups();
  const { flags, ready } = usePublicFlags();
  const [confirmDevices, setConfirmDevices] = useState(false);
  const [draft, setDraft] = useState<ClearanceEdit | null>(null);
  const [importPending, setImportPending] = useState(false);
  const [importedNames, setImportedNames] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const uncertainToggle = useRef<ClearanceEdit | null>(null);
  const ownBranch = terminalStoreId || user?.storeId || state.currentStoreId;
  const branches = state.stores.filter(
    (s) => s.active !== false && !s.archivedAt && (canSwitchStores || s.id === ownBranch),
  );
  const locationName = (scope: string, id: string) =>
    scope === "BRANCH"
      ? (state.stores.find((s) => s.id === id)?.name ?? id)
      : groupName(groups, id);
  const target = draft?.target;
  const eligible = useMemo(() => {
    if (!target) return [];
    const visible = createCatalogueVisibility(state.settings, state.stores, state.transfers);
    const locations = campaignStores(target, state.stores);
    return state.products.filter((p) => !p.archived && locations.some((s) => visible(p, s.id)));
  }, [target, state.products, state.stores, state.settings, state.transfers]);
  const search = query.toLowerCase().trim();
  const matches = eligible
    .filter((p) => [p.name, p.barcode, p.sku].some((v) => v?.toLowerCase().includes(search)))
    .slice(0, 100);
  const open = (value: ClearanceEdit) => {
    setQuery("");
    setImportedNames({});
    setDraft(value);
  };
  const setValue = (patch: Partial<ClearanceEdit["value"]>) =>
    setDraft((d) => d && { ...d, value: { ...d.value, ...patch, revision: crypto.randomUUID() } });
  const save = async (edit: ClearanceEdit, close: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const checked = clearanceEdit.safeParse(edit);
      if (!checked.success)
        throw new Error(checked.error.issues[0]?.message ?? "Check the campaign details.");
      await saveClearanceCampaign(checked.data);
      if (close) setDraft(null);
      uncertainToggle.current = null;
      toast.success(edit.value.active ? "Clearance campaign saved" : "Clearance campaign paused");
    } catch (e) {
      notifyError(e, "Saving clearance campaign");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const changeLocation = (scope: "BRANCH" | "CLUSTER", scopeId: string) =>
    setDraft(
      (d) =>
        d && {
          ...d,
          target: { scope, scopeId },
          value: { ...d.value, revision: crypto.randomUUID() },
        },
    );
  const toggleItem = (id: string) => {
    if (!draft) return;
    const ids = draft.value.productIds.includes(id)
      ? draft.value.productIds.filter((p) => p !== id)
      : [...draft.value.productIds, id];
    setValue({
      productIds: ids,
      itemLimits:
        draft.value.mode === "item_limits"
          ? Object.fromEntries(
              ids.map((p) => [
                p.toLowerCase(),
                draft.value.itemLimits?.[p.toLowerCase()] ?? draft.value.percent,
              ]),
            )
          : undefined,
    });
  };
  const canEnable = (mode?: string) =>
    flags.clearanceReady && (mode !== "item_limits" || flags.itemLimitsReady);
  const productNames = useMemo(
    () => new Map(state.products.map((p) => [p.id, p.name])),
    [state.products],
  );
  const eligibleIds = new Set(eligible.map((p) => p.id));
  const unavailable = draft?.value.productIds.filter((id) => !eligibleIds.has(id)) ?? [];
  return (
    <section
      className="space-y-3 rounded-lg border border-border p-4"
      aria-label="Clearance campaigns"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Clearance campaigns</h2>
        <Button
          disabled={busy || !branches.length}
          onClick={() =>
            open({
              id: crypto.randomUUID(),
              previous: null,
              target: {
                scope: "BRANCH",
                scopeId: branches.find((s) => s.id === ownBranch)?.id ?? branches[0].id,
              },
              value: {
                name: "",
                active: flags.clearanceReady,
                percent: 10,
                mode: "fixed",
                productIds: [],
                startsAt: null,
                endsAt: null,
                revision: crypto.randomUUID(),
              },
            })
          }
        >
          New clearance campaign
        </Button>
      </div>
      {!rules.length && (
        <p className="text-sm text-muted-foreground">No clearance campaigns in your locations.</p>
      )}
      {rules.map((rule) => {
        const c = rule.saleCampaign!;
        const status = !rule.active
          ? "Paused"
          : c.endsAt && Date.parse(c.endsAt) <= now
            ? "Ended"
            : c.startsAt && Date.parse(c.startsAt) > now
              ? "Scheduled"
              : "Active";
        return (
          <div
            key={rule.id}
            className="flex flex-wrap items-center justify-between gap-3 border-t py-3"
          >
            <div>
              <button
                className="font-medium hover:text-primary"
                disabled={busy}
                onClick={() => open(editFor(rule))}
              >
                {rule.name}
              </button>
              <div className="text-sm">
                {c.mode === "item_limits"
                  ? "Per-item limits"
                  : (c.mode === "up_to" ? "Up to " : "") + rule.value + "% off"}{" "}
                · {c.productIds.length} items · {c.scope === "BRANCH" ? "Branch" : "Cluster"} ·{" "}
                {locationName(c.scope, c.scopeId)}
              </div>
              <div className="text-xs text-muted-foreground">
                {c.startsAt ? formatDateTime(c.startsAt) : "Immediate start"} —{" "}
                {c.endsAt ? formatDateTime(c.endsAt) : "No end time"}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span>{status}</span>
              <Switch
                checked={rule.active}
                aria-label={`Enable ${rule.name}`}
                disabled={busy || (!rule.active && !canEnable(c.mode))}
                onCheckedChange={(active) => {
                  let e = uncertainToggle.current;
                  if (
                    !e ||
                    e.id !== rule.id ||
                    e.previous?.revision !== c.revision ||
                    e.value.active !== active
                  ) {
                    e = editFor(rule);
                    e.value.active = active;
                    uncertainToggle.current = e;
                  }
                  void save(e, false);
                }}
              />
              <Button variant="outline" disabled={busy} onClick={() => open(editFor(rule))}>
                Edit
              </Button>
            </div>
          </div>
        );
      })}
      {!flags.clearanceReady && (
        <div className="text-sm text-muted-foreground">
          You can save paused campaigns. Activation requires all selling devices to support fixed
          and up-to clearance with approvals.
          {isAdmin && (
            <Button
              variant="outline"
              className="ml-2"
              disabled={!ready || confirmDevices}
              onClick={async () => {
                if (
                  !window.confirm(
                    "Have all selling devices been updated and verified to support fixed and up-to clearance with coupon and discount approvals?",
                  )
                )
                  return;
                setConfirmDevices(true);
                try {
                  await setPublicFlag(CLEARANCE_CLIENTS_READY, true);
                } catch (e) {
                  notifyError(e, "Confirming device support");
                } finally {
                  setConfirmDevices(false);
                }
              }}
            >
              Confirm device support
            </Button>
          )}
        </div>
      )}
      {flags.clearanceReady && !flags.itemLimitsReady && (
        <div className="text-sm text-muted-foreground">
          Per-item campaigns can be saved paused until all selling devices support individual
          limits.
          {isAdmin && (
            <Button
              variant="outline"
              disabled={!ready || confirmDevices}
              onClick={async () => {
                if (
                  !window.confirm(
                    "Have all selling devices been updated and verified to enforce each item's own clearance limit?",
                  )
                )
                  return;
                setConfirmDevices(true);
                try {
                  await setPublicFlag(ITEM_LIMITS_CLIENTS_READY, true);
                } catch (e) {
                  notifyError(e, "Confirming device support");
                } finally {
                  setConfirmDevices(false);
                }
              }}
            >
              Confirm per-item support
            </Button>
          )}
        </div>
      )}
      <Dialog
        open={!!draft}
        onOpenChange={(open) => {
          if (!open && !busy) setDraft(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-auto">
          <DialogTitle>
            {draft?.previous ? "Edit clearance campaign" : "New clearance campaign"}
          </DialogTitle>
          {draft && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (importPending) return;
                const fields = new FormData(e.currentTarget);
                const instant = (field: "startsAt" | "endsAt") => {
                  const wallTime = String(fields.get(field) ?? "");
                  return wallTime ? posDateTimeToIso(wallTime) : null;
                };
                try {
                  const value = {
                    ...draft.value,
                    startsAt: instant("startsAt"),
                    endsAt: instant("endsAt"),
                  };
                  void save({ ...draft, value }, true);
                } catch (error) {
                  notifyError(error, "Setting schedule");
                }
              }}
            >
              <fieldset disabled={busy} className="space-y-3">
                <label className="block">
                  Campaign name
                  <Input
                    required
                    maxLength={120}
                    value={draft.value.name}
                    onChange={(e) => setValue({ name: e.target.value })}
                  />
                </label>
                <label className="block">
                  Discount mode
                  <select
                    className="block w-full rounded border bg-background p-2"
                    value={draft.value.mode ?? "fixed"}
                    onChange={(e) => {
                      const mode = e.target.value as NonNullable<ClearanceEdit["value"]["mode"]>;
                      if (
                        draft.value.mode === "item_limits" &&
                        !window.confirm(
                          "Replace the individual item limits with one campaign percentage?",
                        )
                      )
                        return;
                      setValue({
                        mode,
                        active: draft.value.active && canEnable(mode),
                        itemLimits:
                          mode === "item_limits"
                            ? Object.fromEntries(
                                draft.value.productIds.map((id) => [
                                  id.toLowerCase(),
                                  draft.value.percent,
                                ]),
                              )
                            : undefined,
                      });
                    }}
                  >
                    <option value="fixed">Fixed discount</option>
                    <option value="item_limits">Up to a different limit per item</option>
                    <option value="up_to">Up to (cashier chooses)</option>
                  </select>
                </label>
                <label className="block">
                  {draft.value.mode === "item_limits"
                    ? "Default for newly selected items (%)"
                    : draft.value.mode === "up_to"
                      ? "Maximum discount (%)"
                      : "Discount (%)"}
                  <Input
                    type="number"
                    required
                    min="0.01"
                    max="100"
                    step="0.01"
                    value={draft.value.percent || ""}
                    onChange={(e) => setValue({ percent: Number(e.target.value) })}
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label>
                    Apply to
                    <select
                      aria-label="Apply to"
                      className="block w-full rounded border bg-background p-2"
                      value={draft.target.scope}
                      onChange={(e) => {
                        const scope = e.target.value as "BRANCH" | "CLUSTER";
                        changeLocation(
                          scope,
                          scope === "BRANCH"
                            ? (branches[0]?.id ?? "")
                            : (selectableGroups(groups)[0]?.id ?? ""),
                        );
                      }}
                    >
                      <option value="BRANCH">Branch</option>
                      {canSwitchStores && <option value="CLUSTER">Cluster</option>}
                    </select>
                  </label>
                  <label>
                    Location
                    <select
                      aria-label="Location"
                      required
                      className="block w-full rounded border bg-background p-2"
                      value={draft.target.scopeId}
                      onChange={(e) => changeLocation(draft.target.scope, e.target.value)}
                    >
                      <option value="" disabled>
                        Select a location
                      </option>
                      {(draft.target.scope === "BRANCH" ? branches : selectableGroups(groups)).map(
                        (s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                </div>
                <p className="text-sm">Schedule ({effectiveTimeZone()})</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(["startsAt", "endsAt"] as const).map((field) => (
                    <label key={field}>
                      {field === "startsAt" ? "Starts (optional)" : "Ends (optional)"}
                      <Input
                        type="datetime-local"
                        name={field}
                        defaultValue={
                          draft.value[field] ? posDateTimeInput(draft.value[field]!) : ""
                        }
                      />
                    </label>
                  ))}
                </div>
                <ClearanceItemImport
                  key={JSON.stringify([
                    draft.id,
                    draft.target,
                    user?.staffId,
                    ownBranch,
                    canSwitchStores,
                  ])}
                  target={draft.target}
                  limits={draft.value.itemLimits}
                  selected={draft.value.productIds}
                  onPending={setImportPending}
                  onAdd={(items) => {
                    const ids = [
                      ...new Set([...draft.value.productIds, ...items.map((p) => p.id)]),
                    ];
                    const perItem =
                      items.some((p) => p.discount !== undefined) ||
                      draft.value.mode === "item_limits";
                    const rates = Object.fromEntries(
                      ids.map((id) => [
                        id.toLowerCase(),
                        draft.value.itemLimits?.[id.toLowerCase()] ?? draft.value.percent,
                      ]),
                    );
                    for (const p of items) if (p.discount !== undefined) rates[p.id] = p.discount;
                    setImportedNames((old) => ({
                      ...old,
                      ...Object.fromEntries(
                        items.map((p) => [p.id, [p.name, p.barcode].filter(Boolean).join(" · ")]),
                      ),
                    }));
                    setValue({
                      productIds: ids,
                      ...(perItem
                        ? {
                            mode: "item_limits",
                            itemLimits: rates,
                            active: draft.value.active && canEnable("item_limits"),
                          }
                        : {}),
                    });
                  }}
                />
                <label className="block">
                  Items ({draft.value.productIds.length} selected)
                  <Input
                    placeholder="Search by name, SKU or barcode"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                <div className="max-h-44 overflow-y-auto rounded border p-2">
                  {unavailable.map((id) => (
                    <label key={id} className="flex gap-2">
                      <Checkbox
                        type="button"
                        aria-label={productNames.get(id) ?? id}
                        checked
                        onCheckedChange={() => toggleItem(id)}
                      />
                      {importedNames[id] ?? productNames.get(id) ?? id} (outside loaded list)
                    </label>
                  ))}
                  {matches.map((p) => (
                    <label className="flex gap-2 py-1" key={p.id}>
                      <Checkbox
                        type="button"
                        aria-label={[p.name, p.sku].filter(Boolean).join(" ")}
                        checked={draft.value.productIds.includes(p.id)}
                        onCheckedChange={() => toggleItem(p.id)}
                      />
                      {p.name} {p.sku && <small>{p.sku}</small>}
                    </label>
                  ))}
                  {!matches.length && (
                    <p className="text-sm">No matching items in this location.</p>
                  )}
                </div>
                {draft.value.mode === "item_limits" && (
                  <div
                    className="max-h-48 space-y-1 overflow-y-auto"
                    aria-label="Selected item limits"
                  >
                    {draft.value.productIds.map((id) => (
                      <label key={id} className="flex items-center justify-between gap-2 text-sm">
                        {importedNames[id] ?? productNames.get(id) ?? id}
                        <span className="flex items-center gap-1">
                          <Input
                            className="w-24"
                            type="number"
                            min="0.01"
                            max="100"
                            step="0.01"
                            required
                            value={draft.value.itemLimits?.[id.toLowerCase()] || ""}
                            onChange={(e) =>
                              setValue({
                                itemLimits: {
                                  ...draft.value.itemLimits,
                                  [id.toLowerCase()]: Number(e.target.value),
                                },
                              })
                            }
                          />
                          %
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                <label className="flex items-center gap-2">
                  <Switch
                    type="button"
                    aria-label="Campaign enabled"
                    checked={draft.value.active}
                    disabled={!canEnable(draft.value.mode) && !draft.value.active}
                    onCheckedChange={(active) => setValue({ active })}
                  />
                  Campaign enabled
                </label>
                <p className="text-xs text-muted-foreground">
                  Changes save online. Offline tills use their last synchronized campaign and follow
                  its saved end time.
                </p>
              </fieldset>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDraft(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={busy || importPending || !draft.value.productIds.length}
                >
                  {busy ? "Saving…" : "Save campaign"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
