"use strict";
const guard = require("../ipc-guard.cjs");
const CHANNELS = Object.freeze({ list: "sync:legacy-recovery-list", preview: "sync:legacy-recovery-preview", approve: "sync:legacy-recovery-approve", acceptCloud: "sync:legacy-recovery-accept-cloud", saveReviews: "sync:legacy-recovery-save-reviews" });

function installLegacyShiftRecoveryIpc({ ipcMain, service, session, isPosSender, onAdoptCommitted = () => {}, canCompareRecords = () => false }) {
  const compare = require("./record-comparison.cjs").createComparisonReader(service);
  const register = (channel, work) => ipcMain.handle(channel, async (event, value) => {
    if (!isPosSender(event) || session.identity()?.source !== "pos" || session.identity()?.level !== "admin")
      return { ok: false, code: "PERMISSION_DENIED", error: "Sign in as Administrator in the POS window to review saved closings." };
    session.touch();
    try { return await guard.guarded(async () => ({ ok: true, ...await work(value) })); }
    catch (error) {
      if(channel===CHANNELS.list && value && Object.hasOwn(value,"recordTable"))
        return {ok:false,code:"ESYNC_COMPARE_UNAVAILABLE",error:"Cannot verify this comparison. Check the connection and branch."};
      const holds = {
        ELEGACY_RECOVERY_AMOUNT: "The amount comparison is incomplete. Retry after the connection is verified.",
        ELEGACY_RECOVERY_EXACT_GRAPH_REQUIRED: "Waiting for the complete cloud record. There is no choice to make yet.",
        SYNC_BRANCH_FORBIDDEN: "This shift or one of its records could not be verified for this till.",
        ELEGACY_RECOVERY_SCHEMA: "Check local recovery storage in connection setup.",
        ELEGACY_RECOVERY_UPGRADE_REQUIRED: "Upgrade the local recovery schema before comparing these records.",
        ELEGACY_RECOVERY_LOCAL_CHANGED: "A saved shift changed on this PC. Compare it again before saving.",
        ELEGACY_RECOVERY_REVIEW_REQUIRED: "A closing no longer supports this choice. Compare the records again.",
        ELEGACY_RECOVERY_ALREADY_QUEUED: "A closing is already queued. Check its synchronization before another review.",
        ELOCAL_UPLOAD_PENDING: "This shift still has saved work waiting to upload. Keep it pending and retry the comparison after synchronization.",
        ELOCAL_CT_PENDING: "This shift has local changes whose upload has not been confirmed. Its saved records remain intact.",
        EREVIEWED_SOURCE_CHANGED: "The saved local shift changed after this comparison. Open a fresh comparison before making a decision.",
        ELEGACY_RECOVERY_REVIEW_CHANGED: "The cloud shift changed after this comparison. Open a fresh comparison before making a decision.",
        ELEGACY_RECOVERY_CONVERGENCE_PENDING: "An accepted recovery for this shift is still being applied locally. Let its normal recovery finish before making another decision.",
        EREVIEWED_FINANCIAL_PROTECTED: "This shift uses protected financial history. Its existing synchronization path must complete before recovery can proceed.",
      };
      if (Object.hasOwn(holds, error?.code)) return { ok: false, code: error.code, error: holds[error.code],
        ...(channel === CHANNELS.saveReviews && Number.isInteger(error.reviewIndex) ? { reviewIndex: error.reviewIndex } : {}) };
      const code = typeof error?.code === "string" && /^(?:ELEGACY_RECOVERY_|ESYNC_SHIFT_AUTHOR_|SYNC_BRANCH_FORBIDDEN)/.test(error.code) ? error.code : "ELEGACY_RECOVERY_PENDING";
      return { ok: false, code, error: "Saved closing recovery could not complete. Existing records remain intact; review the connection or required upgrade." };
    }
  });
  const object = (value, keys) => {
    const input = guard.options(value, { name: "saved closing review", max: keys.length });
    if (Object.keys(input).some(key => !keys.includes(key))) throw new guard.BadArg("Unexpected saved closing review field.");
    return input;
  };
  register(CHANNELS.list, value => {
    if (value && Object.hasOwn(value,"recordTable")) {
      const input=object(value,["recordTable","cursor"]);
      if(!canCompareRecords())throw new guard.BadArg("Unavailable scope.");
      return compare(input.recordTable,input.cursor);
    }
    if (value && Object.hasOwn(value,"amountTable")) {
      const input=object(value,["amountTable","cursor"]);
      return require("./amount-review.cjs").compareAmounts(service,input.amountTable,input.cursor);
    }
    const input = object(value, ["afterId", "limit", "shiftIds"]);
    if (input.shiftIds !== undefined && (!Array.isArray(input.shiftIds) || !input.shiftIds.length || input.shiftIds.length > 100))
      throw new guard.BadArg("Invalid saved shift selection.");
    return service.list({ afterId: input.afterId == null ? null : guard.uuid(input.afterId, { name: "shift cursor" }), limit: input.limit ?? 25,
      ...(input.shiftIds ? { shiftIds: input.shiftIds.map(value => guard.uuid(value, { name: "shift id" })) } : {}) });
  });
  register(CHANNELS.preview, value => service.preview(guard.uuid(value, { name: "shift id" }), {differencesOnly:true}));
  register(CHANNELS.saveReviews, async value => {
    const input = guard.plainObject(value, { name: "closing decisions" });
    if (Object.keys(input).some(key => key !== "decisions" && key !== "reason")) throw new guard.BadArg("Unexpected decision field.");
    const reason = guard.text(input.reason, { name: "review reason", max: 400 }).trim();
    if (reason.length < 3 || !Array.isArray(input.decisions) || !input.decisions.length || input.decisions.length > 10)
      throw new guard.BadArg("Choose between one and ten shifts and provide a review reason.");
    const decisions = Array.from(input.decisions, entry => {
      const row = object(entry, ["shiftId", "captureKey", "decisionId", "choice"]);
      if (row.choice !== "pc" && row.choice !== "cloud") throw new guard.BadArg("Choose a closing for each shift.");
      return {
        shiftId: guard.uuid(row.shiftId, { name: "shift id" }).toLowerCase(),
        captureKey: guard.text(row.captureKey, { name: "review reference", max: 64, pattern: /^[a-f0-9]{64}$/ }),
        decisionId: guard.uuid(row.decisionId, { name: "decision reference" }).toLowerCase(),
        choice: row.choice,
      };
    });
    for (const field of ["shiftId", "captureKey", "decisionId"])
      if (new Set(decisions.map(row => row[field])).size !== decisions.length) throw new guard.BadArg("Duplicate shift decision.");
    const result = await service.saveReviews({ decisions, reason });
    try { onAdoptCommitted(); } catch { /* Normal recovery will retry after the local commit. */ }
    return result;
  });
  register(CHANNELS.approve, value => {
    const input = object(value, ["captureKey", "recoveryId", "reason"]);
    return service.approve({ captureKey: guard.text(input.captureKey, { name: "review reference", max: 64, pattern: /^[a-f0-9]{64}$/ }),
      recoveryId: guard.uuid(input.recoveryId, { name: "recovery reference" }), reason: guard.text(input.reason, { name: "review reason", max: 400 }) });
  });
  register(CHANNELS.acceptCloud, async value => {
    const input = object(value, ["captureKey", "decisionId", "reason"]);
    const result = await service.acceptCloud({ captureKey: guard.text(input.captureKey, { name: "review reference", max: 64, pattern: /^[a-f0-9]{64}$/ }),
      decisionId: guard.uuid(input.decisionId, { name: "decision reference" }), reason: guard.text(input.reason, { name: "review reason", max: 400 }) });
    try { onAdoptCommitted(); } catch { /* The decision already committed; normal automatic sync will retry. */ }
    return result;
  });
}
module.exports = { CHANNELS, installLegacyShiftRecoveryIpc };
