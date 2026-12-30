/** Presentation only. Queue counts describe their own transport; they do not
 * prove that historical Change Tracking rows reached the central database. */
import { sameBranchId } from "./branch-id";

export type NativeSyncSnapshot = {
  heldStatusRecovery?: {reviewRequired?:number; deferred?:boolean; code?:string|null};
  mirrorRecovery?: unknown;
  recoveryRun?: {branchId:string;running:boolean;phase:string;holds:{code:string}[]};
  activeWork?: unknown;
  pendingUnavailable?: boolean;
  uploadPending?: boolean;
  downloadPending?: boolean;
  pending?: unknown;
  failed?: unknown;
  conflicts?: unknown;
  lastError?: unknown;
  lastPushAt?: unknown;
  lastPullAt?: unknown;
  phase?: unknown;
  running?: boolean;
  paused?: boolean;
  historyRecovery?: unknown;
  groupedSettingsPilot?: { branchId: string; status: string } | null;
  storeSettingsEditUpload?: { branchId: string; status: string } | null;
};

export type NativeDatabaseSnapshot = {
  enabled?: boolean;
  connected?: boolean;
  tradingReady?: boolean;
  state?: string;
  detail?: { phase?: unknown; syncReady?: unknown; historyPending?: unknown; branchId?: unknown } | null;
};

export type SyncStatusSummary = {
  state: "ok" | "degraded" | "checking";
  label: string;
  detail: string;
  pending: number | null;
};

export type BrowserQueueSnapshot = import("./browser-sync-outbox").BrowserOutboxStatus;

const groupedDownloadStatuses: Readonly<Partial<Record<string, Omit<SyncStatusSummary, "pending">>>> = {
  REVIEW_REQUIRED: { state: "degraded", label: "Sync needs review",
    detail: "Grouped downloads are held for review at the last verified checkpoint." },
  REFUSED: { state: "degraded", label: "Sync scope could not be verified",
    detail: "Grouped downloads are paused until the till and its database scope can be verified." },
  UNAVAILABLE: { state: "degraded", label: "Grouped downloads unavailable",
    detail: "The till could not confirm access to the grouped download feed." },
  RETRY: { state: "degraded", label: "Grouped downloads will retry",
    detail: "The last grouped download could not be confirmed." },
  DEFERRED: { state: "degraded", label: "Grouped downloads waiting",
    detail: "Grouped downloads are waiting for required local work or related records." },
  MORE: { state: "checking", label: "Catching up on downloads",
    detail: "The grouped feed has more changes to receive." },
};

export function isNativeDatabaseSnapshot(value: unknown): value is NativeDatabaseSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as NativeDatabaseSnapshot;
  return typeof snapshot.enabled === "boolean" || typeof snapshot.connected === "boolean" || snapshot.state === "disabled";
}

function count(value: unknown): number | null {
  if ((typeof value !== "string" && typeof value !== "number") || String(value).trim() === "") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function heldTicketIssue(held:NativeSyncSnapshot["heldStatusRecovery"]) {
  if (!held?.deferred) return null;
  if (held.code==="EHELD_STATUS_SCHEMA") return "Held bills are protected. Verify the local database schema before comparing tickets.";
  if (held.code==="EHELD_STATUS_CT_REVIEW") return "Held bills are waiting for verified local change history. No tickets were replaced.";
  if (held.code==="EHELD_STATUS_CHANGED") return "A held bill changed while syncing. The next check will use the updated ticket.";
  if (Number(held.reviewRequired)>0) return "A held bill could not be matched to a confirmed closing. Compare the bill before continuing.";
  return null;
}

export function nativeSyncSummary(
  snapshot: NativeSyncSnapshot | null | undefined,
  database: NativeDatabaseSnapshot = {},
  readFailed = false,
): SyncStatusSummary {
  const disabled = database.enabled === false || database.state === "disabled";
  if (readFailed || !snapshot) return {
    state: disabled ? "ok" : "degraded", label: disabled ? "Local sync disabled" : "Status unavailable",
    detail: disabled ? "Local SQL synchronization is disabled; saved local work has not been checked."
      : "Native synchronization status could not be read. Upload completion is not confirmed.", pending: null,
  };
  const pending = snapshot.pendingUnavailable ? null : count(snapshot.pending);
  const failed = count(snapshot.failed);
  const conflicts = count(snapshot.conflicts);
  const error = typeof snapshot.lastError === "string" ? snapshot.lastError.trim() : "";
  const recovery=snapshot.recoveryRun;
  if(!disabled && database.connected && !readFailed && !failed && !conflicts && !error && !snapshot.pendingUnavailable &&
      recovery && (!database.detail?.branchId || sameBranchId(recovery.branchId,database.detail.branchId))){
    if(snapshot.paused)return {state:"degraded",label:"Paused",detail:"Synchronization and recovery are paused. Saved progress is retained.",pending};
    if(recovery.running)return {state:"checking",label:"Recovering records",detail:"Verifying the records on this till against the registered branch.",pending};
    if(recovery.phase==="blocked")return {state:"degraded",label:"Recovery blocked",detail:"Check Database errors for the affected table.",pending};
    if(recovery.phase==="held" && recovery.holds.some(h=>h.code!=="ELOCAL_UPLOAD_PENDING"))
      return {state:"degraded",label:"Recovery needs review",detail:"Unverified records are protected. See Database errors.",pending};
    if(["waiting","paused"].includes(recovery.phase))
      return {state:"checking",label:"Recovery pending",detail:"Waiting to continue from saved progress.",pending};
  }
  const mirror = snapshot.mirrorRecovery as { state?: string; message?: string; code?: string; uploads?: {failed?: boolean;review?:boolean;count?:number} } | undefined;
  if (!disabled && database.connected === true && !snapshot.paused && !snapshot.pendingUnavailable &&
      !failed && !conflicts && mirror?.message && (!error || error === mirror.message)) {
    if (mirror.state==="review") return {state:"degraded",label:"Sync needs review",detail:mirror.message,pending};
    if (mirror.uploads?.review) return {state:"degraded",label:"Upload needs verification",detail:mirror.message,pending};
    if (mirror.uploads?.failed) return {state:"degraded",label:"Upload failed",detail:mirror.message,pending};
    if (mirror.state==="waiting" && mirror.code==="ELOCAL_UPLOAD_PENDING" && mirror.uploads?.count===0)
      return {state:"checking",label:"Verification pending",detail:mirror.message,pending};
    if (mirror.state==="waiting" && mirror.code==="ELOCAL_UPLOAD_PENDING")
      return {state:"checking",label:"Waiting for upload confirmation",detail:mirror.message,pending};
  }
  if (error || failed || conflicts) return {
    state: "degraded", label: "Needs attention", pending,
    detail: [error, snapshot.running ? "Retrying synchronization; the previous failure is not yet resolved." : "", failed ? `${failed} failed journal upload${failed === 1 ? "" : "s"}.` : "",
      conflicts ? `${conflicts} unresolved conflict${conflicts === 1 ? "" : "s"}.` : "",
      "A zero queue count does not confirm that every local record uploaded."].filter(Boolean).join(" "),
  };
  if (disabled) return {
    state: pending ? "degraded" : "ok", label: "Local sync disabled", pending,
    detail: pending ? `${pending} journal change${pending === 1 ? " is" : "s are"} reported pending while local SQL synchronization is disabled.`
      : "Local SQL synchronization is disabled. Browser uploads use a separate queue.",
  };
  if (database.connected === false) return {
    state: "degraded", label: "Local SQL unavailable", pending,
    detail: "The local SQL connection is unavailable; native upload status is not confirmed.",
  };
  if (database.connected === true && database.tradingReady === false) return {
    state: "checking", label: "Preparing local database", pending,
    detail: "Local SQL is connected but preparation has not completed. Upload completion is not confirmed.",
  };
  if (snapshot.paused) return {
    state: "degraded", label: "Paused", pending, detail: "Native synchronization is paused; queued work is retained.",
  };
  const moving = "activeWork" in snapshot ? snapshot.running && snapshot.activeWork
    : snapshot.running || ["pushing", "pulling"].includes(String(snapshot.phase));
  if (moving) return {
    state: "checking", label: snapshot.phase === "pulling" ? "Receiving updates" : snapshot.phase === "pushing" ? "Sending updates" : "Synchronizing",
    detail: "Native synchronization is running. Its final result is not yet confirmed.", pending,
  };
  const heldIssue = heldTicketIssue(snapshot.heldStatusRecovery);
  if (heldIssue) return {
    state: "degraded", label: "Held bills pending", detail: heldIssue, pending,
  };
  const groupedDownload = snapshot.groupedSettingsPilot;
  if (groupedDownload && typeof groupedDownload.branchId === "string" && groupedDownload.branchId &&
      (!database.detail?.branchId || sameBranchId(groupedDownload.branchId, database.detail.branchId)) &&
      Object.hasOwn(groupedDownloadStatuses, groupedDownload.status)) {
    return { ...groupedDownloadStatuses[groupedDownload.status]!, pending };
  }
  const history=snapshot.historyRecovery&&typeof snapshot.historyRecovery==='object'&&!Array.isArray(snapshot.historyRecovery)
    ?snapshot.historyRecovery as Record<string,unknown>:null;
  const policyHistoryPending = history?.pending === true && history.status === "retrying" &&
    history.code === "EHISTORY_POLICY_UNAVAILABLE";
  if (policyHistoryPending && (pending === null || pending === 0)) {
    const detail = database.detail;
    const checkoutReady = database.enabled === true && database.state === "enabled_ready" &&
      database.connected === true && database.tradingReady === true &&
      detail?.phase === "history_recovery" && detail.syncReady === false && detail.historyPending === true &&
      typeof detail.branchId === "string" && detail.branchId.length > 0 && detail.branchId === history.branchId;
    return {
      state: "degraded", label: checkoutReady ? "Checkout ready · History pending" : "History recovery waiting", pending,
      detail: [
        checkoutReady ? "The local checkout data is ready." : "",
        "The scoped history reader is temporarily unavailable. History remains pending and will retry automatically.",
        pending === null || failed === null || conflicts === null ? "Some local journal counts still need verification." : "",
        "Full synchronization still needs verification.",
      ].filter(Boolean).join(" "),
    };
  }
  if(history?.pending===true&&history.membershipOnly===true&&pending===0&&failed===0&&conflicts===0){
    const saved=count(history.completedRows),warning=typeof history.error==='string'?history.error.trim():'';
    return{state:warning?'degraded':'checking',label:warning?'History recovery waiting':'Recovering history',pending,
      detail:[warning,saved?`${saved} missing history record${saved===1?' has':'s have'} been saved locally.`:'Checking retained history for missing records.',
        'Recovery continues from saved progress. This does not acknowledge retained local uploads.'].filter(Boolean).join(' ')};
  }
  if(snapshot.uploadPending || snapshot.downloadPending) return {
    state:"degraded", label:"Changes pending", pending,
    detail:snapshot.downloadPending ? "Waiting for local changes before applying the next download." : "Some uploads still need confirmation.",
  };
  if (pending === null || failed === null || conflicts === null) return {
    state: "checking", label: "Checking synchronization", pending,
    detail: "The native journal queue and error counts have not all been confirmed.",
  };
  if (pending > 0) return {
    state: "degraded", label: "Waiting to upload", pending,
    detail: [`${pending} journal change${pending === 1 ? " is" : "s are"} waiting for central acknowledgement.`,
      policyHistoryPending ? "History also remains pending and will retry automatically." : ""].filter(Boolean).join(" "),
  };
  const settingsUpload = snapshot.storeSettingsEditUpload;
  if (settingsUpload && typeof settingsUpload.branchId === "string" && settingsUpload.branchId &&
      (!database.detail?.branchId || sameBranchId(settingsUpload.branchId, database.detail.branchId))) {
    if (["PENDING", "RETRY", "REVIEW_REQUIRED", "AWAITING_OPERATOR", "UNAVAILABLE"].includes(settingsUpload.status))
      return { state: "degraded", label: "Store settings upload needs attention", pending,
        detail: "Check the store settings upload status. Journal totals are tracked separately." };
    if (["APPLIED", "AWAITING_DOWNLOAD"].includes(settingsUpload.status))
      return { state: "checking", label: "Waiting for store settings download", pending,
        detail: "The central database accepted the edit. The till is waiting for the confirmed revision." };
  }
  if (typeof snapshot.lastPushAt !== "string" || !Number.isFinite(Date.parse(snapshot.lastPushAt))) return {
    state: "checking", label: "Upload not confirmed", pending,
    detail: "No pending journal uploads reported. A successful native upload pass has not been reported.",
  };
  if (!isNativeDatabaseSnapshot(database)) return {
    state: "checking", label: "Database status not confirmed", pending,
    detail: "The local database status has not been confirmed. Queue counts alone do not confirm upload completion.",
  };
  return {
    state: "ok", label: "Journal queue clear", pending,
    detail: "No pending journal uploads reported. The queue count alone does not verify historical data completeness.",
  };
}

export function browserSyncSummary(snapshot: BrowserQueueSnapshot, online: boolean): SyncStatusSummary {
  if (snapshot.state === "unavailable" || count(snapshot.pending) === null) return {
    state: "degraded", label: "Browser queue unavailable", pending: null,
    detail: "Saved browser uploads could not be checked. Upload completion is not confirmed.",
  };
  const pending = snapshot.pending;
  if (!online) return {
    state: "degraded", label: "Offline", pending,
    detail: `${pending} saved browser upload batch${pending === 1 ? "" : "es"} pending. Cloud upload is unavailable while offline.`,
  };
  if (pending > 0) return {
    state: "degraded", label: "Waiting to upload", pending,
    detail: `${pending} saved browser upload batch${pending === 1 ? " is" : "es are"} waiting to upload.`,
  };
  return {
    state: "ok", label: "Browser queue clear", pending,
    detail: snapshot.state === "uninitialized" ? "No persisted browser upload queue exists on this device."
      : "No pending browser upload batches are stored.",
  };
}
