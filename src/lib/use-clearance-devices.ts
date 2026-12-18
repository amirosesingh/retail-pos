import { useQuery } from "@tanstack/react-query";
import type { ClearanceScope } from "./clearance-campaign";
import { loadClearanceDevices } from "./clearance-client";
import { pageDataScope } from "./page-data-cache";
import { useAuth } from "./pos-auth";
import { usePos } from "./pos-store";

export function useClearanceDevices(view: "marketing" | "settings", selection?: ClearanceScope) {
  const { user, ready, can, canSwitchStores, terminalStoreId } = useAuth();
  const { currentStore } = usePos();
  const target: ClearanceScope = selection ?? { scope: "BRANCH", scopeId: currentStore.id };
  const enabled =
    ready &&
    !!user &&
    !!target.scopeId &&
    can(view === "settings" ? "can_manage_terminals" : "can_manage_promotions");
  const query = useQuery({
    queryKey: [
      "clearance-devices",
      view,
      ...pageDataScope(user),
      currentStore.id,
      target.scope,
      target.scopeId,
      user?.storeId,
      user?.metaRole,
      terminalStoreId,
      canSwitchStores,
    ],
    queryFn: ({ signal }) => loadClearanceDevices(view, target, signal),
    enabled,
    networkMode: "always",
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  // Never keep an old success visible after a failed or denied read.
  return {
    report: enabled && query.isSuccess ? query.data : undefined,
    checking: query.isFetching,
    retry: () => {
      if (enabled) void query.refetch({ cancelRefetch: false });
    },
  };
}
export type DeviceCheck = ReturnType<typeof useClearanceDevices>;
