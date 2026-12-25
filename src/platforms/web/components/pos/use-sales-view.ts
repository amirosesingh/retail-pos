import { useSyncExternalStore } from "react";
import { useAuth } from "@/lib/pos-auth";
import { sessionEpoch } from "@/lib/session-epoch";
import { dailyViews, type DailyView } from "@/lib/daily-sales-visibility";

// Keep just the mode for this signed-in operator. Never persist rules or sale
// detail in browser storage. Every destination verifies its own branch set.
let selection: { key: string; mode: DailyView } | undefined;
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
export function useSalesView(fallback: DailyView = "all") {
  const { user, isAdmin, ready, can, terminalStoreId } = useAuth();
  const staff =
    ready && can("can_view_sales_reports") && (isAdmin || can("can_view_filtered_sales"))
      ? user?.staffId
      : undefined;
  const key = JSON.stringify([staff, sessionEpoch(), user?.storeId, terminalStoreId]);
  const mode = useSyncExternalStore(
    subscribe,
    () => (!staff ? "all" : selection?.key === key ? selection.mode : fallback),
    () => "all" as const,
  );
  function change(value: DailyView) {
    if (!staff || !(value in dailyViews)) return;
    selection = { key, mode: value };
    listeners.forEach((notify) => notify());
  }
  return { staff, mode, change };
}
