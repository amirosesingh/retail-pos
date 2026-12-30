"use strict";
const {recordId} = require("../sync/uuid-fields.cjs");

function refuse(code = "EHELD_NOT_AVAILABLE") {
  const message = code === "EHELD_SHIFT_CLOSED" ? "Verify this ticket's shift before saving again."
    : code === "EHELD_TERMINAL" ? "Check Bill history. This ticket cannot be reopened."
    : "The saved ticket is unavailable here. Refresh Held bills before saving again.";
  throw Object.assign(new Error(message), {code, table: "held_orders"});
}

// Called inside the aggregate transaction after idempotency lookup. Never
// adopt a different branch, reparent a ticket or revive a terminal bill.
async function assertDraft(repository, transaction, op, rows, branch) {
  for (const row of rows) {
    if (!["draft","held","ready","waiting"].includes(row.status)) continue;
    const update = op.kind === "update";
    const id = update ? op.match?.id : row.id;
    if (!id || !branch || (!update && !row.store_id) ||
        [row.store_id,op.match?.store_id].some(value => value != null && recordId(value) !== recordId(branch))) refuse();
    const sql = repository.connectionManager.sql();
    const correction = typeof row.cancelled_from === "string" && row.cancelled_from.trim() ? row.cancelled_from : null;
    const result = await new sql.Request(transaction).input("ticket",id).input("branch",branch)
      .input("correction",sql.NVarChar(sql.MAX),correction)
      .input("bill",sql.NVarChar(sql.MAX),row.bill_no ?? null)
      .input("shift",sql.NVarChar(sql.MAX),row.shift_id ?? null)
      .query(`SELECT
        CASE WHEN saved.id IS NULL THEN 0 ELSE 1 END AS present,
        CASE WHEN saved.id IS NOT NULL AND (saved.store_id IS NULL OR saved.store_id<>@branch) THEN 1 ELSE 0 END AS unavailable,
        CASE WHEN saved.store_id=@branch AND
          ((@shift IS NOT NULL AND saved.shift_id<>@shift) OR (@bill IS NOT NULL AND saved.bill_no<>@bill))
          THEN 1 ELSE 0 END AS changed,
        CASE WHEN (saved.store_id=@branch AND saved.status IN ('completed','cancelled'))
          OR EXISTS (SELECT 1 FROM dbo.sales WITH(UPDLOCK,HOLDLOCK)
            WHERE store_id=@branch AND bill_number=COALESCE(@bill,CASE WHEN saved.store_id=@branch THEN saved.bill_no END))
          THEN 1 ELSE 0 END AS finished,
        CASE WHEN saved.store_id=@branch AND saved.shift_id IS NULL AND saved.bill_no IS NULL
          AND NULLIF(LTRIM(RTRIM(saved.cancelled_from)),N'') IS NOT NULL
          AND (@correction IS NULL OR saved.cancelled_from=@correction)
          THEN 1 ELSE 0 END AS savedCorrection,
        CASE WHEN s.id IS NOT NULL THEN 1 ELSE 0 END AS active
        FROM (VALUES(1)) anchor(n)
        LEFT JOIN dbo.held_orders saved WITH(UPDLOCK,HOLDLOCK) ON saved.id=@ticket
        LEFT JOIN dbo.shifts s WITH(UPDLOCK,HOLDLOCK)
          ON s.store_id=@branch AND CONVERT(nvarchar(36),s.id)=COALESCE(@shift,CASE WHEN saved.store_id=@branch THEN saved.shift_id END)
          AND s.status='OPEN' AND COALESCE(s.state,'ACTIVE')='ACTIVE' AND s.closed_at IS NULL`);
    const proof = result.recordset?.[0];
    if (!proof || proof.unavailable || proof.changed || (update && !proof.present)) refuse();
    if (proof.finished) refuse("EHELD_TERMINAL");
    // Cancelling a receipt parks a correction before a replacement bill
    // exists. Permit only that unbound hold or a status-only reopen of it.
    // Once bound, stale retries may never clear its shift or bill number.
    if (row.shift_id == null && row.bill_no == null) {
      if (!update && row.status === "held" && correction && (!proof.present || proof.savedCorrection)) continue;
      if (update && proof.savedCorrection && Object.keys(row).every(key => key === "status")) continue;
      if (Object.hasOwn(row,"shift_id") || Object.hasOwn(row,"bill_no")) refuse("EHELD_SHIFT_CLOSED");
    }
    if (!proof.active || (!update && !row.shift_id)) refuse("EHELD_SHIFT_CLOSED");
  }
}
module.exports = {assertDraft};
