"use strict";

// Match the request decision fields displayed in approved bill history.
// No context, credentials, routing evidence or arbitrary audit fields cross IPC.
function requestDisplayFields(detail) {
  const amount = value => Number.isFinite(value) ? value : null;
  return {
    requested_by_name: typeof detail?.requested_by_name === "string" ? detail.requested_by_name : "",
    requested_amount: amount(detail?.requested_amount),
    approved_amount: amount(detail?.approved_amount),
    requester_direct_limit: amount(detail?.requester_direct_limit),
    value_unit: ["currency", "percent", "quantity"].includes(detail?.value_unit) ? detail.value_unit : "",
    note: typeof detail?.note === "string" ? detail.note.slice(0, 400) : "",
  };
}

// Only used by the history dialog. Keep authorization_log outside the generic renderer allowlist.
async function readLocalApprovalHistory({ manager, session, branch, options, trusted }) {
  const denied = () => { throw Object.assign(new Error("Approval history is unavailable for this session."), { code: "PERMISSION_DENIED" }); };
  const actor = session.identity();
  const epoch = session.epoch();
  const pool = manager.pool;
  const shop = branch();
  const permissions = actor?.permissions ?? {};
  const reviewer = actor?.canonicalSubject;
  const admin = actor?.level === "admin";
  const requested = options?.match?.store_id;
  const cursor = options?.cursor;
  if (!trusted || !shop || !session.hasPosAuthority() || !reviewer || actor.source !== "pos" ||
      permissions["page:approvals"] === false || (requested && requested !== shop) ||
      (permissions["approval_scope:configured"] === true && permissions["approval_scope:all"] !== true &&
        permissions["approval_scope:branch:" + shop] !== true)) denied();
  if (cursor && (cursor.column !== "created_at" || !Number.isFinite(Date.parse(cursor.value)) ||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(cursor.id))) denied();
  const result = await pool.request().input("shop", shop).input("reviewer", reviewer)
    .input("isAdmin", admin ? 1 : 0).input("stamp", cursor?.value ?? null).input("id", cursor?.id ?? null)
    .query(`SELECT TOP (25) id, action_key, mode_used, authorized_by, store_id,
        CONVERT(varchar(33),CONVERT(datetime2(7),SWITCHOFFSET(created_at,'+00:00')),126)+'Z' AS created_at, detail
      FROM dbo.authorization_log AS history
      WHERE store_id=@shop AND outcome=N'approved'
        AND (@isAdmin=1 OR authorized_by COLLATE Latin1_General_100_BIN2=@reviewer)
        AND (@stamp IS NULL OR created_at<CONVERT(datetimeoffset(7),@stamp,127)
          OR (created_at=CONVERT(datetimeoffset(7),@stamp,127) AND id<CONVERT(uniqueidentifier,@id)))
      ORDER BY history.created_at DESC,history.id DESC;`);
  if (!session.hasPosAuthority() || session.epoch() !== epoch || branch() !== shop || manager.pool !== pool) denied();
  const rows = (result.recordset ?? []).map(row => {
    if (row.store_id !== shop || (!admin && row.authorized_by !== reviewer)) denied();
    let detail = row.detail;
    if (typeof detail === "string") { try { detail = JSON.parse(detail); } catch { detail = {}; } }
    const text = value => typeof value === "string" ? value : undefined;
    return { id: row.id, created_at: row.created_at, store_id: shop,
      authorized_by: row.authorized_by, action_key: row.action_key, mode_used: row.mode_used,
      detail: { ...(row.mode_used === "request" ? requestDisplayFields(detail) : {}),
        approved_by_name: text(detail?.approved_by_name), credential_method: text(detail?.credential_method),
        offline: detail?.offline === true, ticket_reference: text(detail?.ticket_reference) || text(detail?.bill_no) ||
          text(detail?.receipt_no) || text(detail?.reference) || text(detail?.transaction) ||
          text(detail?.context?.bill_no) || text(detail?.context?.receipt_no) || text(detail?.context?.transaction) } };
  });
  return { ok: true, rows };
}
module.exports = { readLocalApprovalHistory };
