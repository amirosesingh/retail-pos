import { type Dispatch, type SetStateAction, useEffect, useMemo, useRef, useState } from "react";
import { ClearanceItemImport } from "./ClearanceItemImport";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Plus, X } from "lucide-react";
import { ClearanceItemTable, type ClearanceTableItem } from "./ClearanceItemTable";
import { lookupClearanceBatch } from "@/lib/clearance-client";
import { productCodes } from "@/lib/product-lookup";
import { routedQuery } from "@/core/api/db-query";
import { Switch } from "./ui/switch";
import { ClearanceCashierPreview } from "./ClearanceCashierPreview";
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

export function ClearanceCampaigns({
  rules,
  now,
  draft,
  setDraft,
}: {
  rules: Promotion[];
  now: number;
  draft: ClearanceEdit | null;
  setDraft: Dispatch<SetStateAction<ClearanceEdit | null>>;
}) {
  const { state, saveClearanceCampaign } = usePos();
  const { isAdmin, canSwitchStores, terminalStoreId, user } = useAuth();
  const groups = useStoreGroups();
  const { flags, ready } = usePublicFlags();
  const [confirmDevices, setConfirmDevices] = useState(false);
  const [importPending, setImportPending] = useState(false);
  const [importedItems, setImportedItems] = useState<Record<string, ClearanceTableItem>>({});
  const [savedItems, setSavedItems] = useState<Record<string, ClearanceTableItem>>({});
  const [detailsError, setDetailsError] = useState(false);
  const [retry, setRetry] = useState(0);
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
  const catalogue = useMemo(
    () => new Map(state.products.map((p) => [p.id.toLowerCase(), p])),
    [state.products],
  );
  const selectedIds = useMemo(
    () => new Set(draft?.value.productIds.map((id) => id.toLowerCase())),
    [draft?.value.productIds],
  );
  const [lookupResult, setLookupResult] = useState<{
    key: string;
    items: ClearanceTableItem[];
    error?: boolean;
  }>();
  const searchKey = JSON.stringify([target, user?.staffId, ownBranch, search]);
  useEffect(() => {
    if (!search || !target || search.length > 500) return;
    let current = true;
    const timer = setTimeout(() => {
      void lookupClearanceBatch(target, [{ barcode: search }, { sku: search }, { name: search }])
        .then((rows) => {
          if (current)
            setLookupResult({
              key: searchKey,
              items: rows.flatMap((r) => (r.status === "matched" ? [r] : [])),
            });
        })
        .catch(() => {
          if (current) setLookupResult({ key: searchKey, items: [], error: true });
        });
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search, searchKey, target]);
  const matches = useMemo(() => {
    if (!search) return [];
    const found = eligible.filter(
      (p) =>
        !selectedIds.has(p.id.toLowerCase()) &&
        (p.name.toLowerCase().includes(search) ||
          productCodes(p).some((code) => code.includes(search))),
    );
    const exact = found.find((p) => productCodes(p).includes(search));
    const scoped = lookupResult?.key === searchKey ? lookupResult.items : [];
    const unique = new Map<string, ClearanceTableItem>();
    for (const item of [...scoped, ...(exact ? [exact] : []), ...found]) {
      if (!selectedIds.has(item.id.toLowerCase()) && !unique.has(item.id))
        unique.set(item.id, item);
      if (unique.size === 5) break;
    }
    return [...unique.values()];
  }, [search, eligible, selectedIds, lookupResult, searchKey]);
  const missingIds = useMemo(
    () => [...selectedIds].filter((id) => !catalogue.has(id) && !importedItems[id]),
    [selectedIds, catalogue, importedItems],
  );
  useEffect(() => {
    let current = true;
    setDetailsError(false);
    if (missingIds.length) {
      void (async () => {
        const items: Record<string, ClearanceTableItem> = {};
        for (let start = 0; current && start < missingIds.length; start += 100) {
          const batch = missingIds.slice(start, start + 100);
          const rows = await routedQuery("products", {
            columns: "id,name,barcode,sku",
            in: { column: "id", values: batch },
            limit: batch.length,
          });
          for (const row of rows)
            items[String(row.id).toLowerCase()] = {
              id: String(row.id),
              name: String(row.name),
              barcode: String(row.barcode ?? ""),
              sku: String(row.sku ?? ""),
            };
        }
        if (current) {
          setSavedItems(items);
          setDetailsError(missingIds.some((id) => !items[id]));
        }
      })().catch(() => {
        if (current) setDetailsError(true);
      });
    }
    return () => {
      current = false;
    };
  }, [missingIds, retry, ownBranch, user?.staffId, target]);
  const open = (value: ClearanceEdit) => {
    setQuery("");
    setImportPending(false);
    setImportedItems({});
    setSavedItems({});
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
  const changeLocation = (scope: "BRANCH" | "CLUSTER", scopeId: string) => {
    setQuery("");
    setSavedItems({});
    setImportedItems({});
    setDraft(
      (d) =>
        d && {
          ...d,
          target: { scope, scopeId },
          value: { ...d.value, revision: crypto.randomUUID() },
        },
    );
  };
  const toggleItem = (id: string) => {
    if (!draft) return;
    const ids = draft.value.productIds.includes(id)
      ? draft.value.productIds.filter((p) => p !== id)
      : [...draft.value.productIds, id];
    const limits = { ...draft.value.itemLimits };
    delete limits[id.toLowerCase()];
    setValue({
      productIds: ids,
      itemLimits: draft.value.mode === "item_limits" ? limits : undefined,
    });
  };
  const canEnable = (mode?: string) =>
    flags.clearanceReady && (mode !== "item_limits" || flags.itemLimitsReady);
  const selected = (draft?.value.productIds ?? []).map((id) => {
    const key = id.toLowerCase();
    const item = importedItems[key] ?? catalogue.get(key) ?? savedItems[key];
    return {
      id,
      name: item?.name ?? id,
      barcode: item?.barcode ?? catalogue.get(key)?.barcode,
      sku: item?.sku ?? catalogue.get(key)?.sku,
    };
  });
  const needsLimit =
    draft?.value.mode === "item_limits"
      ? selected.filter((p) => {
          const rate = draft.value.itemLimits?.[p.id.toLowerCase()];
          return !(
            rate &&
            rate >= 0.01 &&
            rate <= 100 &&
            Math.abs(rate * 100 - Math.round(rate * 100)) < 1e-8
          );
        }).length
      : 0;
  if (!draft)
    return (
      <section className="campaign-card space-y-3" aria-label="Clearance campaigns">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2>Clearance campaigns</h2>
            <p className="text-sm text-muted-foreground">
              Fixed discounts, cashier limits or a different limit per item.
            </p>
          </div>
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
      </section>
    );
  return (
    <>
      <header className="space-y-2">
        <button
          className="text-sm text-muted-foreground hover:underline"
          type="button"
          disabled={busy}
          onClick={() => setDraft(null)}
        >
          ← All promotions
        </button>
        <div className="campaign-actions">
          <h1>{draft.previous ? "Edit clearance campaign" : "New clearance campaign"}</h1>
          <span className="rounded-full bg-muted px-3 py-1 text-sm">
            {draft.value.active ? "Enabled" : "Paused"}
          </span>
        </div>
      </header>
      <form
        id="clearance-form"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (importPending || needsLimit || !selected.length) return;
          const fields = new FormData(e.currentTarget);
          const instant = (field: "startsAt" | "endsAt") => {
            const wallTime = String(fields.get(field) ?? "");
            return wallTime ? posDateTimeToIso(wallTime) : null;
          };
          try {
            const value = {
              ...draft.value,
              // The stored campaign summary is required by existing readers.
              // Only the individual limits authorize per-item discounts.
              percent:
                draft.value.mode === "item_limits"
                  ? Math.max(0, ...Object.values(draft.value.itemLimits ?? {}))
                  : draft.value.percent,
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
          <section className="campaign-card space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                Campaign name
                <Input
                  required
                  maxLength={120}
                  value={draft.value.name}
                  onChange={(e) => setValue({ name: e.target.value })}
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
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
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
                      itemLimits: mode === "item_limits" ? {} : undefined,
                      ...(draft.value.mode === "item_limits" ? { percent: 0 } : {}),
                    });
                  }}
                >
                  <option value="fixed">Fixed discount</option>
                  <option value="item_limits">Up to a different limit per item</option>
                  <option value="up_to">Up to (cashier chooses)</option>
                </select>
              </label>
              {draft.value.mode !== "item_limits" && (
                <label className="block">
                  {draft.value.mode === "up_to" ? "Maximum discount (%)" : "Discount (%)"}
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
              )}
            </div>
            <details className="space-y-3" open={!!(draft.value.startsAt || draft.value.endsAt)}>
              <summary>Campaign schedule ({effectiveTimeZone()})</summary>
              <div className="grid gap-2 sm:grid-cols-2">
                {(["startsAt", "endsAt"] as const).map((field) => (
                  <label key={field}>
                    {field === "startsAt" ? "Starts (optional)" : "Ends (optional)"}
                    <Input
                      type="datetime-local"
                      name={field}
                      defaultValue={draft.value[field] ? posDateTimeInput(draft.value[field]!) : ""}
                    />
                  </label>
                ))}
              </div>
            </details>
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
              Changes save online. Offline tills use their last synchronized campaign and follow its
              saved end time.
            </p>
          </section>
          <section className="campaign-card campaign-items space-y-3">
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
                const ids = [...new Set([...draft.value.productIds, ...items.map((p) => p.id)])];
                const perItem =
                  items.some((p) => p.discount !== undefined) || draft.value.mode === "item_limits";
                const rates = { ...draft.value.itemLimits };
                for (const item of items) {
                  if (item.discount !== undefined) rates[item.id.toLowerCase()] = item.discount;
                }
                setImportedItems((old) => ({
                  ...old,
                  ...Object.fromEntries(items.map((p) => [p.id.toLowerCase(), p])),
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
              Search catalogue
              <Input
                maxLength={500}
                placeholder="Search by barcode, product name or SKU"
                value={query}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {search &&
              (matches.length ? (
                <ClearanceItemTable
                  label="Catalogue search results"
                  items={matches}
                  action={(item) => (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      aria-label={`Add ${item.name}`}
                      onClick={() => {
                        setImportedItems((old) => ({ ...old, [item.id.toLowerCase()]: item }));
                        toggleItem(item.id);
                        setQuery("");
                      }}
                    >
                      <Plus aria-hidden="true" className="size-4" />
                    </Button>
                  )}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {lookupResult?.key !== searchKey
                    ? "Searching the catalogue…"
                    : lookupResult.error
                      ? "Catalogue lookup unavailable. Try the search again."
                      : "No more matching items in this location."}
                </p>
              ))}
            <div className="space-y-1">
              <h3 className="text-sm font-medium">Selected items ({selected.length})</h3>
              {selected.length > 0 && (
                <ClearanceItemTable
                  label="Selected items"
                  items={selected}
                  discount={
                    draft.value.mode === "item_limits"
                      ? (item) => (
                          <Input
                            className="h-8 px-1 text-right"
                            type="number"
                            min="0.01"
                            max="100"
                            step="0.01"
                            aria-label={`Maximum discount for ${item.name} (%)`}
                            required
                            value={draft.value.itemLimits?.[item.id.toLowerCase()] || ""}
                            onChange={(e) =>
                              setValue({
                                itemLimits: {
                                  ...draft.value.itemLimits,
                                  [item.id.toLowerCase()]: Number(e.target.value),
                                },
                              })
                            }
                          />
                        )
                      : undefined
                  }
                  action={(item) => (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => toggleItem(item.id)}
                    >
                      <X aria-hidden="true" className="size-4" />
                    </Button>
                  )}
                />
              )}
              {needsLimit > 0 && (
                <p role="status" className="text-sm text-muted-foreground">
                  Enter a limit from 0.01% to 100% for {needsLimit}{" "}
                  {needsLimit === 1 ? "item" : "items"}.
                </p>
              )}
              {detailsError && (
                <p className="text-sm">
                  Some item details could not be loaded.{" "}
                  <Button type="button" variant="link" onClick={() => setRetry((n) => n + 1)}>
                    Retry
                  </Button>
                </p>
              )}
            </div>
          </section>
        </fieldset>
      </form>
      <ClearanceCashierPreview items={selected} value={draft.value} />
      <div className="flex flex-wrap justify-end gap-3">
        <Button type="button" variant="outline" disabled={busy} onClick={() => setDraft(null)}>
          Cancel
        </Button>
        <Button
          type="submit"
          form="clearance-form"
          disabled={busy || importPending || !!needsLimit || !draft.value.productIds.length}
        >
          {busy ? "Saving…" : "Save campaign"}
        </Button>
      </div>
    </>
  );
}
