import { auditDetails } from "./audit-row-normalization";
/** Display and audit only. Keep receipt codes as text and never infer them from a sale ID. */
export function approvalTicketReference(
  billNo?: string | null,
  payload?: Readonly<Record<string, unknown>> | null,
  approved?: Readonly<Record<string, unknown>> | null,
): string | null {
  for (const value of [
    billNo, approved?.bill_no, payload?.bill_no, payload?.receipt_no, payload?.transaction,
  ]) {
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

export function approvalHistorySummary(row: Record<string, unknown>) {
  const detail = auditDetails(row.detail);
  const context = auditDetails(detail.context);
  const name = String(detail.approved_by_name || row.authorized_by || "Unknown approver");
  const method =
    detail.credential_method === "totp"
      ? "soft token"
      : row.mode_used === "request"
        ? "approval request"
        : row.mode_used === "admin_auto"
          ? "administrator authority"
          : "approval PIN";
  // Request decisions carry a reviewed set of display fields. Never forward the audit payload.
  const unit = detail.value_unit;
  const amount = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  const decision = row.mode_used === "request" ? {
    requester: typeof detail.requested_by_name === "string" ? detail.requested_by_name.trim() : "",
    requested: amount(detail.requested_amount),
    granted: amount(detail.approved_amount),
    limit: amount(detail.requester_direct_limit),
    unit: unit === "currency" || unit === "percent" || unit === "quantity" ? unit : "",
    note: typeof detail.note === "string" ? detail.note.slice(0, 400) : "",
  } : null;
  return {
    ...(decision ? { decision } : {}),
    name,
    method,
    reference: String(
      detail.ticket_reference ||
        detail.bill_no ||
        detail.receipt_no ||
        detail.reference ||
        detail.transaction ||
        context.bill_no ||
        context.receipt_no ||
        context.transaction ||
        "—",
    ),
    label: `Approved by ${name} using ${method}`,
    offline: detail.offline === true || row.mode_used === "offline_pin",
  };
}
