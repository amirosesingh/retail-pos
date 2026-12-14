import { useListSearch } from "@/platforms/web/components/pos/ListSearch";
import { CampaignListRow, campaignState, campaignSchedule } from "./CampaignListRow";
import { type Dispatch, type SetStateAction, useEffect, useMemo, useRef, useState } from "react";
import { ClearanceItemImport } from "./ClearanceItemImport";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Check, Plus, X } from "lucide-react";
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
import {
  campaignStores,
  clearanceEdit,
  clearanceCount,
  CLEARANCE_ITEM_LIMIT,
  LEGACY_CLEARANCE_ITEM_LIMIT,
  type ClearanceEdit,
} from "@/lib/clearance-campaign";
import { effectiveTimeZone, posDateTimeInput, posDateTimeToIso } from "@/lib/time-zone";
import {
  ITEM_LIMITS_CLIENTS_READY,
  LARGE_CLEARANCE_CLIENTS_READY,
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
  const { isAdmin, can, canSwitchStores, terminalStoreId, user } = useAuth();
  const groups = useStoreGroups();
  const { flags, ready } = usePublicFlags();
  const [confirmDevices, setConfirmDevices] = useState(false);
  const [importPending, setImportPending] = useState(false);
  const [importedItems, setImportedItems] = useState<Record<string, ClearanceTableItem>>({});
  const [savedItems, setSavedItems] = useState<Record<string, ClearanceTableItem>>({});
  const [detailsError, setDetailsError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selectedQuery, setSelectedQuery] = useState("");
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
    // Match Inventory search across both views. Membership is separate from sellability.
    return state.products.filter((p) => locations.some((s) => visible(p, s.id)));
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
    const scoped = lookupResult?.key === searchKey ? lookupResult.items : [];
    const exact = new Map<string, ClearanceTableItem>();
    for (const item of scoped) exact.set(item.id.toLowerCase(), item);
    const partial: ClearanceTableItem[] = [];
    for (const item of eligible) {
      const codes = productCodes(item);
      const key = item.id.toLowerCase();
      if (codes.includes(search)) exact.set(key, item);
      else if (
        !exact.has(key) &&
        (item.name.toLowerCase().includes(search) || codes.some((code) => code.includes(search)))
      ) {
        partial.push(item);
      }
    }
    return [...exact.values(), ...partial];
  }, [search, eligible, lookupResult, searchKey]);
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
            columns: "id,name,barcode,sku,is_archived",
            in: { column: "id", values: batch },
            limit: batch.length,
          });
          for (const row of rows)
            items[String(row.id).toLowerCase()] = {
              id: String(row.id),
              name: String(row.name),
              barcode: String(row.barcode ?? ""),
              sku: String(row.sku ?? ""),
              archived: row.is_archived === true,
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
    setSelectedQuery("");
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
    if (!selectedIds.has(id.toLowerCase()) && selectedIds.size >= CLEARANCE_ITEM_LIMIT) {
      toast.error("This campaign is full. Remove an item before adding another.");
      return;
    }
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
  const selected = useMemo(
    () =>
      (draft?.value.productIds ?? []).map((id) => {
        const key = id.toLowerCase();
        const item = importedItems[key] ?? catalogue.get(key) ?? savedItems[key];
        return {
          id,
          name: item?.name ?? id,
          archived: catalogue.get(key)?.archived ?? item?.archived,
          barcode: item?.barcode ?? catalogue.get(key)?.barcode,
          sku: item?.sku ?? catalogue.get(key)?.sku,
        };
      }),
    [draft?.value.productIds, catalogue, importedItems, savedItems],
  );
  const largeSaveBlocked =
    selected.length > LEGACY_CLEARANCE_ITEM_LIMIT && !flags.largeClearanceReady;
  const filterSelection = selected.length > 25;
  const shown = useMemo(() => {
    const needle = selectedQuery.trim().toLowerCase();
    return !filterSelection || !needle
      ? selected
      : selected.filter((item) =>
          [item.name, item.barcode, item.sku].some((field) =>
            field?.toLowerCase().includes(needle),
          ),
        );
  }, [selected, filterSelection, selectedQuery]);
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
  const list = useListSearch(rules, {
    Campaign: rule=>rule.name || "Untitled rule",
    Discount: rule=>rule.saleCampaign!.mode==="item_limits"?"Per-item limits":(rule.saleCampaign!.mode==="up_to"?"Up to ":"Fixed ")+rule.value+"% off",
    Items: rule=>rule.saleCampaign!.productIds.length,
    Location: rule=>{const c=rule.saleCampaign!;return [c.scope,locationName(c.scope,c.scopeId)]},
    Schedule: campaignSchedule,Status: rule=>campaignState(rule,now),
  },{name:"Clearance",scope:JSON.stringify([ownBranch,canSwitchStores,user?.staffId,user?.permissions])});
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
        {!!rules.length&&list.controls}
        {list.active && !!rules.length&&!list.results.length&&<p role="status" className="text-sm text-muted-foreground">No matching clearance campaigns.</p>}
        {list.results.map((rule) => {
          const c = rule.saleCampaign!;
          return (
            <CampaignListRow
              key={rule.id}
              rule={rule}
              now={now}
              busy={busy}
              details={
                <>
                  {c.mode === "item_limits"
                    ? "Per-item limits"
                    : (c.mode === "up_to" ? "Up to " : "") + rule.value + "% off"}{" "}
                  · {c.productIds.length.toLocaleString()} {c.productIds.length === 1 ? "item" : "items"} · {c.scope === "BRANCH" ? "Branch" : "Cluster"} ·{" "}
                  {locationName(c.scope, c.scopeId)}
                </>
              }
              canEnable={canEnable(c.mode)}
              onEdit={() => open(editFor(rule))}
              onToggle={(active) => {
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
          if (importPending || needsLimit || largeSaveBlocked || !selected.length) return;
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
                const ids = [
                  ...draft.value.productIds,
                  ...items.map((p) => p.id).filter((id) => !selectedIds.has(id.toLowerCase())),
                ];
                if (ids.length > CLEARANCE_ITEM_LIMIT) {
                  toast.error("The selection changed. Review the workbook again.");
                  return;
                }
                setSelectedQuery("");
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
                  key={searchKey}
                  label="Catalogue search results"
                  items={matches}
                  action={(item) =>
                    selectedIds.has(item.id.toLowerCase()) ? (
                      <span
                        className="flex size-8 items-center justify-center"
                        title="Already added"
                      >
                        <Check aria-hidden="true" className="size-4 text-primary" />
                        <span className="sr-only">{item.name} already added</span>
                      </span>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        disabled={selected.length >= CLEARANCE_ITEM_LIMIT}
                        aria-label={`Add ${item.name}`}
                        onClick={() => {
                          setImportedItems((old) => ({ ...old, [item.id.toLowerCase()]: item }));
                          setSelectedQuery("");
                          toggleItem(item.id);
                          setQuery("");
                        }}
                      >
                        <Plus aria-hidden="true" className="size-4" />
                      </Button>
                    )
                  }
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {lookupResult?.key !== searchKey
                    ? "Searching the catalogue…"
                    : lookupResult.error
                      ? "Catalogue lookup unavailable. Try the search again."
                      : "No matching items in this location."}
                </p>
              ))}
            <div className="space-y-1">
              <div className="campaign-actions">
                <h3 className="text-sm font-medium">Selected items</h3>
                <span role="status" className="text-sm tabular-nums">
                  {clearanceCount(selected.length)} / {clearanceCount(CLEARANCE_ITEM_LIMIT)}
                </span>
              </div>
              {selected.length >= CLEARANCE_ITEM_LIMIT && (
                <p className="text-sm">
                  Campaign full. You can still update discounts or remove items.
                </p>
              )}
              {largeSaveBlocked && (
                <div className="campaign-result campaign-warning space-y-2">
                  <p>
                    Older devices cannot read more than 1,000 items, even when paused. An
                    administrator must verify all devices before saving this campaign.
                  </p>
                  {isAdmin && can("can_access_pos_settings") && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!ready || confirmDevices}
                      onClick={async () => {
                        if (
                          !window.confirm(
                            "Have you verified every POS and management device can read 5,000 items? This confirms support for all locations. It does not activate any campaign.",
                          )
                        )
                          return;
                        setConfirmDevices(true);
                        try {
                          await setPublicFlag(LARGE_CLEARANCE_CLIENTS_READY, true);
                        } catch (error) {
                          notifyError(error, "Confirming large campaign support");
                        } finally {
                          setConfirmDevices(false);
                        }
                      }}
                    >
                      Confirm 5,000-item support
                    </Button>
                  )}
                </div>
              )}
              {filterSelection && (
                <Input
                  type="search"
                  aria-label="Filter selected items"
                  placeholder="Find selected name, barcode or SKU"
                  value={selectedQuery}
                  onChange={(event) => setSelectedQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.preventDefault();
                  }}
                />
              )}
              {filterSelection && !shown.length && (
                <p className="text-sm">No selected items match.</p>
              )}
              {shown.length > 0 && (
                <ClearanceItemTable
                  key={filterSelection ? selectedQuery : ""}
                  label="Selected items"
                  items={shown}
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
          disabled={
            busy ||
            importPending ||
            largeSaveBlocked ||
            !!needsLimit ||
            !draft.value.productIds.length
          }
        >
          {busy ? "Saving…" : "Save campaign"}
        </Button>
      </div>
    </>
  );
}
