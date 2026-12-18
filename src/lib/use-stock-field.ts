import { useAuth } from "./pos-auth";
import { usePersonalAppearance } from "./personal-appearance";
import { usePos } from "./pos-store";
import { tableColumnHidden } from "./table-column-policy";

/** Preserve role and personal visibility when a former column moves under a reference. */
export function useStockField(tableId: string, column: number) {
  const { user, isAdmin } = useAuth();
  const { state } = usePos();
  const { profile } = usePersonalAppearance();
  const role = isAdmin ? "admin" : user?.metaRole ?? user?.role ?? null;
  return !profile.tableViews[tableId]?.includes(column) && !tableColumnHidden(
    state.settings.visibility?.hidden ?? {}, tableId, column, role, user?.staffId ?? null, user?.permissions,
  );
}
