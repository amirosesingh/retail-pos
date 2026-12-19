import type { StatusHistoryRecord } from "./status-history.server";

// The count writer records this at receipt. It does not change the original
// reason on resolution. Only the authorized review reader knows current status.
export function transferReceiptReason(reason: string): string {
  const prefix = "Physical count differs. Pending quantity review";
  if (reason !== prefix && !reason.startsWith(prefix + " · ")) return reason;
  return "Physical count differed. Review opened at receipt." + reason.slice(prefix.length);
}

// The transfer trigger records a branch copy at each end. Collapse a pair
// only when the event IDs prove the same revision and all displayed facts
// agree. Keep operator reports and the underlying audit rows intact.
export function transferHistoryView(rows: StatusHistoryRecord[]) {
  const waiting = new Map<string, string>();
  return rows.filter(row => {
    const branch = row.store_id;
    const from = row.metadata?.from_store_id;
    const to = row.metadata?.to_store_id;
    if (row.entity_type !== "stock_transfer" ||
        !["transfer_status", "request_status"].includes(row.status_kind) ||
        !branch || typeof from !== "string" || typeof to !== "string" || from === to ||
        (branch !== from && branch !== to)) return true;
    const prefix = `stock_transfer:${row.entity_id}:${row.new_status}:${branch}:`;
    if (!row.client_event_id?.startsWith(prefix)) return true;
    const revision = row.client_event_id.slice(prefix.length);
    if (!/^[0-9]+$/.test(revision)) return true;
    const key = JSON.stringify([row.entity_id, from, to, revision, row.status_kind,
      row.previous_status, row.new_status, row.occurred_at, row.actor_id,
      row.actor_name, row.actor_role, row.reason, row.terminal_id]);
    const other = waiting.get(key);
    if (other && other !== branch) {
      waiting.delete(key);
      return false;
    }
    waiting.set(key, branch);
    return true;
  });
}
