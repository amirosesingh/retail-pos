import { DEFAULT_PROFIT_BASIS, type ProfitBasis } from "@/lib/profit-report";
import { useEffect, useState } from "react";
import { pageDataScope } from "@/lib/page-data-cache";
import { useAuth } from "@/lib/pos-auth";
import { effectiveTimeZone } from "@/lib/time-zone";
import type { TradingWindow } from "@/lib/home-trading";

type Options = {
  basis: ProfitBasis;
  picked: string[];
  period: TradingWindow | null;
  grouping: "daily" | "monthly";
  kind: "bar" | "line";
};
const defaults: Options = { basis: DEFAULT_PROFIT_BASIS, picked: [], period: null, grouping: "daily", kind: "bar" };
// Only a direct Home tab change carries display options. A new visit starts
// at all locations. Each destination still applies its authorized directory.
let pending: { target: string; scope: string; options: Options } | null = null;

export function useHomeFilters(path: string, currentStore: string) {
  const { user, terminalStoreId, canSwitchStores } = useAuth();
  const scope = JSON.stringify([
    pageDataScope(user),
    user?.storeId,
    terminalStoreId,
    canSwitchStores,
    currentStore,
    effectiveTimeZone(),
  ]);
  const [saved, save] = useState(() => ({
    scope,
    options: pending?.target === path && pending.scope === scope ? pending.options : defaults,
  }));
  useEffect(() => {
    if (pending?.target === path) pending = null;
  }, [path]);
  const options = saved.scope === scope ? saved.options : defaults;
  if (saved.scope !== scope) save({ scope, options: defaults });
  const update = (patch: Partial<Options>) =>
    save((current) => ({ scope, options: { ...current.options, ...patch } }));
  function switchTab(target: string) {
    const handoff = { target, scope, options };
    pending = handoff;
    window.setTimeout(() => {
      if (pending === handoff) pending = null;
    }, 5000);
  }
  return {
    switchTab,
    pricing: { basis: options.basis, setBasis: (basis: ProfitBasis) => update({ basis }) },
    picked: options.picked,
    setPicked: (picked: string[]) => update({ picked }),
    selectedPeriod: options.period,
    setPeriod: (period: TradingWindow | null) => update({ period }),
    controls: {
      kind: options.kind,
      grouping: options.grouping,
      onKindChange: (kind: Options["kind"]) => update({ kind }),
      onGroupingChange: (grouping: Options["grouping"]) => update({ grouping }),
    },
  };
}
