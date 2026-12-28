import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { db } from "@/core/api/pos-db";
import { cancelAuthorizationRequest } from "@/lib/authorization-client";
import { sameBranchId } from "@/lib/branch-id";
import { refreshHeldOrders, removeHeldOrder, rowToHeldOrder, type HeldOrder } from "@/lib/held-orders";
import { useAuth } from "@/lib/pos-auth";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import { useUserPermissions } from "@/lib/pos-permissions";
import { sameRecordId } from "@/lib/sale-identity";
import { isCurrentEpoch, sessionEpoch } from "@/lib/session-epoch";
import { logTicketEvent, TICKET_ACTIONS } from "@/lib/ticket-audit";

/** Both Hold Tickets and checkout cancel the selected unpaid ticket through this path. */
export function useCancelHeldBill(storeId: string, available: (order: HeldOrder) => boolean) {
  const { can } = useAuth();
  const { requirePermission } = useUserPermissions();
  const canCancel = can("can_view_held_orders") && can("can_discard_held_order");
  const busy = useRef(false);
  const current = useRef({ storeId, available, canCancel });
  current.current = { storeId, available, canCancel };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function cancel(order: HeldOrder) {
    const epoch = sessionEpoch();
    const allowed = () => mounted.current && isCurrentEpoch(epoch) && current.current.canCancel &&
      !!storeId && sameBranchId(storeId, current.current.storeId) && sameBranchId(order.storeId, storeId) &&
      current.current.available(order);
    if (busy.current || !allowed()) return false;
    busy.current = true;
    try {
      if (!(await requirePermission("can_discard_held_order")) || !allowed()) return false;
      const row = await db.getHeldOrder(order.id, storeId);
      if (!allowed()) return false;
      const saved = row && rowToHeldOrder(row);
      if (!saved || !sameRecordId(saved.id, order.id) || !sameBranchId(saved.storeId, storeId) ||
          saved.status === "completed" || saved.status === "cancelled" ||
          saved.status !== (order.status ?? "held") || saved.billNo !== order.billNo ||
          saved.total !== order.total || Date.parse(saved.heldAt) !== Date.parse(order.heldAt) ||
          saved.pendingRequestId !== (order.pendingRequestId ?? null)) {
        refreshHeldOrders();
        toast.error("This bill changed. Check the saved bills again.");
        return false;
      }
      if (order.pendingRequestId) {
        const auth = await getPosCallerAuth();
        if (!allowed()) return false;
        const cancelled = await cancelAuthorizationRequest({
          data: { ...auth, id: order.pendingRequestId, reason: "Held bill discarded before completion" },
        });
        if (!cancelled.ok) {
          toast.error(cancelled.error || "Could not void the approval. The held bill was kept.");
          return false;
        }
        if (!allowed()) return false;
      }
      const target = await removeHeldOrder(order.id, { storeId, status: saved.status });
      if (!isCurrentEpoch(epoch)) return true;
      logTicketEvent(TICKET_ACTIONS.discarded, {
        holdRef: order.id, lines: order.lines.length, value: order.total,
        heldAt: order.heldAt, heldBy: order.heldBy ?? null, storeId,
      });
      toast.success(target === "offline" ? "Bill cancellation queued for sync" : "Held bill cancelled");
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The held bill could not be cancelled");
      return false;
    } finally {
      busy.current = false;
    }
  }

  return { canCancel, cancel };
}
