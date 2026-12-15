import { sameBranchId } from "./branch-id";

export function approvalBranchLabel(branchId: string | null | undefined, stores: readonly { id: string; name: string; code?: string }[]): string {
  if (!branchId) return "All branches";
  const store = stores.find(entry => sameBranchId(entry.id, branchId));
  return store ? `${store.name}${store.code ? ` (${store.code})` : ""}` : `Branch ${branchId}`;
}

/** These wire fields have a dedicated readable discount review. */
export const approvalDisplayFields = (payload: Record<string, unknown>) =>
  Object.entries(payload).filter(([key]) => !["requested_discounts", "approved_discounts"].includes(key));

export function approvalDecisionText(row: { status: string; decidedByName: string | null; decidedBy: string | null }): string | null {
  if (row.status !== "approved" && row.status !== "rejected") return null;
  const actor = row.decidedByName?.trim() || row.decidedBy?.trim() || "User not recorded";
  return `${row.status === "approved" ? "Approved" : "Rejected"} by ${actor}`;
}

export function approvalQueueEmptyState(status: string, mine: boolean, filtered: boolean) {
  if (filtered) return ["No matches on this page", "Adjust the filters or check another page."];
  if (status === "pending") return mine
    ? ["You have no pending requests", "Choose another status to see your previous requests."]
    : ["No pending approval requests", "New requests for this branch scope will appear here automatically."];
  return [`No ${status === "all" ? "approval" : status} requests`,
    mine ? "Try another status to see your requests." : "Try another status or branch scope to view other requests."];
}

export function approvalBillLabel(action: string, reference: string | null): string {
  if (reference) return reference;
  if (action === "refund") return "Receipt number unavailable";
  return action === "stock_transfer" ? "" : "Draft bill";
}
