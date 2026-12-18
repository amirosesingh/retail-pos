import { useMemo } from "react";
import { r2 } from "@/core/types/pos-types";
import { approvalBillCost, estimateApprovalMargin, marginColumnsAllowed } from "@/lib/approval-margin";
import { ticketDiscounts, type AuthorizationRequest } from "@/lib/authorization";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { formatMoney } from "@/lib/currency";
import { useAuth } from "@/lib/pos-auth";
import { usePos } from "@/lib/pos-store";
import { useVisibility } from "@/lib/ui-visibility";

/** Mounted only for an active decision with a POS context, never for history. */
export function ApprovalMargin({ row, total }: { row: AuthorizationRequest; total: number }) {
  const { can, user } = useAuth();
  const { visible, visibleRoute, hidden, role } = useVisibility();
  const { ready, currentStore, state } = usePos();
  const { products, settings, stores, transfers } = state;
  const ticket = row.snapshot;
  const allowed = !!user?.staffId && row.status === "pending" && can("can_view_inventory") && can("can_view_cost_margin")
    && visibleRoute("/inventory") && visible("inventory.costColumns")
    && marginColumnsAllowed(hidden, role, user.staffId ?? null, user.permissions);
  const cost = useMemo(() => {
    if (!allowed || !ready || !ticket || currentStore.id !== row.storeId ||
        state.currentStoreId !== row.storeId || ticket.storeId !== row.storeId) return null;
    return approvalBillCost(ticket, currentStore.id, products,
      createCatalogueVisibility(settings, stores, transfers),
      settings.integrations.totalUnitCost, ticketDiscounts(row.payload));
  }, [allowed, ready, currentStore.id, state.currentStoreId, row.storeId, row.payload,
    ticket, products, settings, stores, transfers]);
  if (!allowed) return null;
  const margin = estimateApprovalMargin(cost, total);
  return (
    <div className="approval-margin" role="status">
      <span>Est. margin <small>Current shop costs</small></span>
      {margin ? (
        <strong className={margin.profit < 0 ? "text-destructive" : "text-foreground"}>
          {formatMoney(margin.profit)}{margin.percent !== null && " · " + r2(margin.percent) + "%"}
        </strong>
      ) : <span>Unavailable</span>}
    </div>
  );
}
