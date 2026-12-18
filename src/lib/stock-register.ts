import type { Transfer, TransferItem } from "@/core/types/pos-types";
import { sameBranchId } from "./branch-id";

export function requestedItems(items: TransferItem[]) {
  return {
    items: new Set(items.map(item => item.productId)).size,
    units: items.reduce((total, item) => total + item.qty, 0),
  };
}

/** Unknown historical quantities are different from a confirmed zero. */
function totalFor(items: TransferItem[], key: "approvedQty" | "dispatchedQty" | "verifiedQty") {
  let total = 0;
  for (const item of items) {
    const value = item[key];
    if (value === undefined || !Number.isFinite(value)) return null;
    total += value;
  }
  return total;
}

export function stockMovementRow(t: Transfer, branch: string) {
  const incoming = sameBranchId(t.toStoreId, branch);
  const outgoing = sameBranchId(t.fromStoreId, branch);
  const request = t.kind === "request";
  const completed = t.status === "completed" || t.status === "completed_with_discrepancy";
  const sent = completed || t.status === "dispatched" || t.status === "received";
  const approved = sent || t.status === "approved";
  const ordered = requestedItems(t.items);
  const approvedUnits = approved ? totalFor(t.items, "approvedQty") : null;
  const sentUnits = sent ? totalFor(t.items, "dispatchedQty") : null;
  const countedUnits = completed ? totalFor(t.items, "verifiedQty") : null;
  const [stage, units] = request ? ["Requested", ordered.units] as const
    : completed ? ["Counted", countedUnits] as const
    : sent ? ["Sent", sentUnits] as const
    : approved ? ["Approved", approvedUnits] as const
    : ["Planned", ordered.units] as const;

  // An approval, arrival and actual stock posting are separate events.
  const [event, time] = completed && (t.postedAt || t.verifiedAt) ? [t.postedAt ? "Posted" : "Counted", t.postedAt ?? t.verifiedAt!]
    : t.status === "received" && t.receivedAt ? ["Arrived", t.receivedAt]
    : sent && t.dispatchedAt ? ["Sent", t.dispatchedAt]
    : approved && t.approvedAt ? ["Approved", t.approvedAt]
    : (t.status === "cancelled" || t.status === "rejected") && t.updatedAt ? ["Updated", t.updatedAt]
    : ["Created", t.createdAt];

  // A request and its fulfilment can both be in the register. Only the
  // transfer contributes dispatched and counted stock to these totals.
  const summary: Record<string, number> = {
    requests: Number(request),
    requested: request ? ordered.units : 0,
    awaiting: Number(outgoing && t.status === "awaiting_approval"),
    ready: Number(outgoing && t.status === "approved"),
    inbound: Number(incoming && t.status === "dispatched"),
    arrived: Number(incoming && t.status === "received"),
  };
  if (!request) {
    if (approved) summary[approvedUnits === null ? "missingApproved" : "approved"] = approvedUnits ?? 1;
    if (sent) summary[sentUnits === null ? "missingSent" : "sent"] = sentUnits ?? 1;
    if (completed) summary[countedUnits === null ? "missingCounted" : "counted"] = countedUnits ?? 1;
  }
  return { event, time, stage, units, summary };
}
