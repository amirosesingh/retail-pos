import { ArrowDownToLine, ArrowUpFromLine, RefreshCw, ShieldCheck, AlertCircle, History, ChevronUp } from "lucide-react";
import {closingHold, comparisonList, recoveryProblems} from "./recovery-problems";
import { RecoveryProgress, type RecoveryRun } from "./RecoveryProgress";
import { RecordComparison, type CompareReader } from "./RecordComparison";
import { DailySyncProgress, type DailyReport } from "./DailySyncProgress";
import { subject } from "@/lib/sync-subject";
import { Table } from "@/components/ui/table";
import { formatDate, formatTime, formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DatabaseHealthCard } from "./DatabaseHealthCard";
import { DatabaseJobProgress, type DatabaseJob } from "./DatabaseJobProgress";
import { mirrorTerminalConfigToDesktop } from "@/core/activation/terminal-tokens";
import { OPEN_LOCAL_DATABASE_SETTINGS_EVENT } from "./LocalDatabaseWizard";
import { heldTicketIssue, isNativeDatabaseSnapshot, nativeSyncSummary, type NativeSyncSnapshot } from "@/lib/sync-status-summary";
import { LegacyShiftRecoveryReview } from "./LegacyShiftRecoveryReview";
import { HeldBillRecoveryReview } from "./HeldBillRecoveryReview";
import { sameBranchId } from "@/lib/branch-id";
import type { RecoveryEvidenceKind, SavedRecoveryEvidence, StoreSettingsEditUpload } from "@/core/local-db/local-db";

type DatabaseState = { state?: string; enabled?: boolean; connected?: boolean; tradingReady?: boolean; localRecoveryPending?: boolean; startupLatencyMs?: number; lastCheckedAt?: string | null; profile?: { database?: string; id?: string; host?: string; instanceName?: string; port?: number } | null };
type TableStatus = { table: string; local: string; cloud: string; status: "SYNCED" | "VERIFIED" | "DIFFERENT"; verified?: boolean; comparedAt?: string | null };
const groupedSettingsLabels = {
  PAUSED: "Paused",
  CAUGHT_UP: "Caught up",
  HANDED_BACK: "Using the existing settings download",
  MORE: "More changes waiting",
  DEFERRED: "Waiting for a local edit to upload",
  REVIEW_REQUIRED: "Review required",
  UNAVAILABLE: "Feed unavailable",
  REFUSED: "Pilot connection could not be verified",
  RETRY: "Waiting to retry",
};
type GroupedSettingsPilot = { status: keyof typeof groupedSettingsLabels; branchId: string; position?: { seq: string } | null };
const uploadLabels: Record<StoreSettingsEditUpload["status"], string> = {
  EMPTY: "No edits waiting",
  PENDING: "Edit queued",
  APPLIED: "Accepted centrally, waiting for download",
  AWAITING_DOWNLOAD: "Accepted centrally, waiting for download",
  RETRY: "Waiting to retry",
  REVIEW_REQUIRED: "Edit needs review",
  AWAITING_OPERATOR: "Authorized staff sign-in required",
  PAUSED: "Paused",
  UNAVAILABLE: "Pilot connection unavailable",
};
type SyncState = { recoveryRun?:RecoveryRun; workRevision?:number; datedWork?:boolean; management?: boolean; heldStatusRecovery?:NativeSyncSnapshot["heldStatusRecovery"]; legacyRecovery?: { held?:boolean; code?:string }; mirrorRecovery?: {
  message?:string; code?:string; uploads?: { count:number; more:boolean; review:boolean; failed:boolean } | null;
  branchId:string; table:string; missing:number; state:"recovering"|"restored"|"review"|"waiting"|"paused";
} | null; activeWork?:{direction:"push"|"pull";tables:string[];count:number;branchId:string}|null; historyRecovery?: {branchId?: string; pending?: boolean; nextRetryAt?:string|null; completedRows?:number}; pendingUnavailable?: boolean; downloadPending?:boolean; uploadPending?:boolean; phase?: string; running?: boolean; paused?: boolean; pending?: number; failed?: number; conflicts?: number; membershipDeferred?: boolean; membershipMirrored?: number; lastPushAt?: string | null; lastPullAt?: string | null; lastComparedAt?: string | null; lastVerifiedAt?: string | null; tables?: TableStatus[]; pushed?: number; merged?: number; currentTable?: string | null; lastError?: string | null; queuedTables?: { table: string; pending: number; failed: number; error?: string | null }[]; recentTables?: { table: string; direction: "push" | "pull"; rows: number; at: string }[]; groupedSettingsPilot?: GroupedSettingsPilot | null; storeSettingsEditUpload?: StoreSettingsEditUpload | null };
type FailureRow = { job_id?: string; job_type?: string; status?: string; phase?: string; current_table?: string | null; error_code?: string | null; error_message?: string | null; updated_at?: string | null };
type ConflictRow = { local_version?: string | number | null; remote_version?: string | number | null; conflict_id?: string; entity_type?: string; entity_id?: string; reason?: string; created_at?: string | null };
type DatabaseErrorRow = { id?: string; occurred_at?: string; event?: string; category?: string; stage?: string | null; state?: string | null; code?: string | null; message?: string | null; occurrences?: number };
type BusinessBatchRow = { aggregate_id?: string; entity_type?: string; attempts?: number; error?: string; created_at?: string | null; last_attempt_at?: string | null; rows?: number };
type Failures = { unavailable?: string[]; databaseErrors?: DatabaseErrorRow[]; failures?: FailureRow[]; businessBatches?: BusinessBatchRow[]; conflictRows?: ConflictRow[]; conflicts?: number;
  waiting?: { branchId:string; table:string; entries:{reference:string;created_at:string;kind:"queued"|"unassigned"|"failed"}[] } };
type Result = Record<string, unknown>;
type DatabaseApi = {
  getState(): Promise<DatabaseState>; health(): Promise<Result>; schemaStatus(): Promise<Result>;
  retryStartup?(): Promise<DatabaseState>; authorizeSettings?(): Promise<Result>;
  backup(file: string): Promise<Result>; restore(file: string): Promise<Result>;
  subscribe(cb: (state: DatabaseState) => void): () => void;
};
type JobsApi = { getActive(): Promise<DatabaseJob | null>; subscribe(cb: (job: DatabaseJob | null) => void): () => void };
type SyncApi = {
  legacyRecovery?:{records?:CompareReader};
  getDailyProgress?(before:string|null,zone?:string): Promise<DailyReport>;
  getStatus(): Promise<SyncState>; getFailures(): Promise<Failures>; runNow(options: Result): Promise<Result>;
  getRecoveryEvidence?(input: { batchId: string; kind: RecoveryEvidenceKind }): Promise<SavedRecoveryEvidence | { ok: false; error: string }>;
  pause(): Promise<Result>; resume(): Promise<Result>; reconcile(options: Result): Promise<Result>;
  subscribe(cb: (state: SyncState) => void): () => void;
};
const shell = () => window.pos as unknown as { database?: DatabaseApi; jobs?: JobsApi; sync?: SyncApi };
const when = (value?: string | null) => value ? posDisplayDateTime(new Date(value)) : "Never";
const label = (value?: string) => (value ?? "idle").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const isDatabaseConnectivityFailure = (failure: FailureRow) => /(?:E?CONN(?:ECT|REFUSED|RESET)|ETIMEOUT|ESOCKET|ELOGIN|ENOTOPEN|network|failed to fetch|sql server|database (?:connection|offline|unreachable)|could not (?:connect|reach)|unable to (?:connect|reach))/i.test(
  `${failure.error_code ?? ""} ${failure.error_message ?? ""}`,
);
const financialReview = {
  FIN62_OPEN_BIRTH_NOT_EMPTY: {
    title: "Saved shift opening needs review",
    message: "The central database found a sale linked to the shift when verifying its opening.",
    kind: "shift",
  },
  FIN62_OPEN_ORIGIN_NOT_NEW: {
    title: "Existing shift opening needs review",
    message: "The central database already has this shift or its opening record. Verify the saved opening before retrying.",
    kind: "shift",
  },
  FIN62_SALE_BIRTH_ALREADY_EXISTS: {
    title: "Saved sale needs review",
    message: "The central database already has a sale with this ID.",
    kind: "sale",
  },
} as const;

function financialReviewReason(message?: string | null): keyof typeof financialReview | null {
  const code = message?.trim().replace(/ \(table: (?:transaction batch|shifts|sales)\)$/, "");
  return code && Object.hasOwn(financialReview, code) ? code as keyof typeof financialReview : null;
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const evidenceLabels = {
  shift: { label: "Shift opening", reason: "The central database already has a sale linked to this shift." },
  sale: { label: "Sale", reason: "The central database already has a sale with this ID." },
  stock: { label: "Stock movement", reason: "The original author proof or matching stock receipt has not been confirmed." },
};
const receiptLabels = {
  opening: "Shift-opening acceptance receipt saved",
  "financial-metadata": "Financial history receipt saved. Complete sale acceptance remains unconfirmed.",
  stock: "Stock movement acceptance saved",
};
const proofLabels = { saved: "Saved on this till", missing: "Missing on this till", partial: "Missing for some rows" };
type VerificationCase = { batchId: string; kind: RecoveryEvidenceKind };
type EvidenceRow = VerificationCase & { savedAt?:string|null; reviewReason?:keyof typeof financialReview|null };
type EvidenceCheck = { scope:string; entry:EvidenceRow } & (
  {state:"checking"|"unavailable"} | {state:"checked";data:SavedRecoveryEvidence}
);
const evidenceKey = (row:VerificationCase) => row.kind + "/" + row.batchId;
function evidenceAdvice(data: SavedRecoveryEvidence) {
  if (data.kind==="stock" && data.receipt==="stock")
    return { title:"Matching stock receipt found", detail:"The saved receipt matches this movement and no rows are queued. Do not enter the movement again.", confirmed:true };
  if (data.kind==="sale")
    return { title:"Sale needs a receipt check", detail:"Compare the original bill, items and payments in Bills & History. A financial history receipt alone cannot confirm the complete sale." };
  if (data.kind==="shift")
    return { title:"Review the shift opening", detail:"Check the original opening and its linked sales. Keep the shift pending until the opening and sales agree." };
  if (data.originalProof!=="saved")
    return { title:"Original proof incomplete", detail:"Leave pending. Ask an administrator to check the stock document on the original till. Do not post it again." };
  if (data.queuedRows>0)
    return { title:"Waiting for a receipt", detail:"Keep this till online. If the automatic retry stalls, use Sync now and check again." };
  return { title:"Acceptance unconfirmed", detail:"The queue is empty but the matching receipt is missing. Keep the movement for administrator review. Do not post it again." };
}
function verificationCase(row: BusinessBatchRow): VerificationCase | null {
  if (!row.aggregate_id || !uuid.test(row.aggregate_id)) return null;
  const batchId = row.aggregate_id.toLowerCase();
  const financial = financialReviewReason(row.error);
  if (financial && financialReview[financial].kind === "shift" && row.entity_type === "shifts") return { batchId, kind: "shift" };
  if (financial && financialReview[financial].kind === "sale") return { batchId, kind: "sale" };
  if (row.entity_type === "stock_history_movements" &&
      /^(?:Stock history needs source\/author review \()?E?STOCK_HISTORY_AUTHOR_REQUIRED(?:\)\. Existing business data and pending evidence are retained\.)?$/.test(row.error?.trim() ?? ""))
    return { batchId, kind: "stock" };
  return null;
}

function validEvidence(result: SavedRecoveryEvidence | { ok: false }, entry: VerificationCase, branchId: string): result is SavedRecoveryEvidence {
  if (result?.ok !== true || result.kind !== entry.kind || result.batchId !== entry.batchId || !sameBranchId(result.branchId, branchId) ||
      !uuid.test(result.reference) || typeof result.savedAt !== "string" || !Number.isFinite(Date.parse(result.savedAt)) ||
      !Number.isInteger(result.savedRows) || result.savedRows < 1 || result.savedRows > 100 ||
      !Number.isInteger(result.queuedRows) || result.queuedRows < 0 || result.queuedRows > result.savedRows ||
      !Object.hasOwn(proofLabels, result.originalProof)) return false;
  const expected = entry.kind === "sale" ? "financial-metadata" : entry.kind === "shift" ? "opening" : "stock";
  return result.receipt === null || (result.receipt === expected && (expected !== "stock" || result.queuedRows === 0));
}

function errorGuide(message:string,code?:string|null,holds:RecoveryRun["holds"]=[]){
  const expired=/Change Tracking history for ([a-z0-9_]+) has expired/i.exec(message);
  if(expired){
    const parent=holds.find(hold=>hold.waiting?.includes(expired[1]));
    return {title:subject(expired[1])+" · History check required",
      hint:parent?"Waiting for "+subject(parent.table)+". Check that table first.":
        "The saved sync position expired. Recovery must compare the records for this branch."};
  }
  if(/Local SQL Server shift commit failed/i.test(message))
    return {title:"Shift save failed on this PC",hint:"Check the shift and its saved totals in Shifts before trying again."};
  if(code==="ELOCAL_UPLOAD_PENDING")return {title:"Waiting for the cloud to confirm saved changes",hint:"No approval is needed for an upload."};
  if(code==="ESYNC_GAP_REVIEW")return {title:"Copies differed during recovery",hint:"Compare the affected records after pending uploads finish."};
  if(code==="ESYNC_PAUSED")return {title:"Synchronization paused",hint:"Saved changes are retained. Check the current sync status before resuming."};
}
function DatabaseErrorDetail({ failure }: { failure: DatabaseErrorRow }) {
  const guide=errorGuide(failure.message??"",failure.code);
  return <details className="rounded-lg border px-3 py-2 text-xs">
    <summary className="cursor-pointer">
      <span className="font-medium">{guide?.title ?? failure.message ?? "Database event"}</span>
      <span className="mt-1 block text-muted-foreground">{[
        label(failure.category ?? "Database"),label(failure.stage ?? failure.event),
        Number(failure.occurrences ?? 1)>1?"×"+failure.occurrences:null,failure.occurred_at?when(failure.occurred_at):null,
      ].filter(Boolean).join(" · ")}</span>
    </summary>
    {guide && <p className="mt-2">{guide.hint}</p>}
    {guide && failure.message && <p className="mt-1">{failure.message}</p>}
    <p className="mt-1 text-muted-foreground">{[failure.code,failure.state?label(failure.state):null].filter(Boolean).join(" · ") || "No further details recorded."}</p>
  </details>;
}

export function LocalDatabaseOperations({ branchId, reviewOperator, connectionErrors }: { branchId?: string; reviewOperator?: string; connectionErrors?: string[] } = {}) {
  const [state, setState] = useState<DatabaseState>({});
  const [health, setHealth] = useState<Result>({});
  const [schema, setSchema] = useState<Result>({});
  const [job, setJob] = useState<DatabaseJob | null>(null);
  const [sync, setSync] = useState<SyncState & { lastProgressAt?: string; startedAt?: string }>({});
  const [syncReadFailed, setSyncReadFailed] = useState(false);
  const [databaseReadFailed, setDatabaseReadFailed] = useState(false);
  const [dailyRevision,setDailyRevision]=useState(0);
  const syncReadSequence = useRef(0);
  const databaseReadSequence = useRef(0);
  const diagnosticsSequence = useRef(0);
  const diagnosticsContext = useRef<string | null>(null);
  const failureReadSequence = useRef(0);
  const reviewReadSequence = useRef(0);
  const invalidateStatusReads = useCallback(() => {
    syncReadSequence.current++; databaseReadSequence.current++; failureReadSequence.current++; reviewReadSequence.current++;
    diagnosticsSequence.current++;
    diagnosticsContext.current = null;
  }, []);
  const applyDatabase = useCallback(async (next: DatabaseState, refreshChecks = false) => {
    databaseReadSequence.current++;
    const valid = isNativeDatabaseSnapshot(next);
    setState(valid ? next : {});
    setDatabaseReadFailed(!valid);
    // Background sync and repeated status broadcasts do not invalidate a SQL inspection.
    const profile = next?.profile;
    const context = valid && next.connected && next.enabled !== false
      ? JSON.stringify([profile?.id, profile?.host, profile?.instanceName, profile?.port, profile?.database, next.lastCheckedAt])
      : null;
    if (context !== diagnosticsContext.current) {
      diagnosticsContext.current = context;
      diagnosticsSequence.current++;
      setHealth({});
      setSchema({});
    } else if (!refreshChecks) return;
    if (!context) return;
    const request = ++diagnosticsSequence.current;
    const database = shell().database;
    const recent = !refreshChecks && next.state === "enabled_ready" && next.tradingReady === true &&
      next.startupLatencyMs != null && Number.isFinite(next.startupLatencyMs) && next.startupLatencyMs >= 0;
    if (recent) {
      setHealth({ ok: true, latencyMs: next.startupLatencyMs });
      setSchema({ ok: true, ready: true });
    }
    // Publish each probe separately. The schema probe opens a temporary pool
    // and can take much longer than a live ping on the existing connection.
    const inspect = async (read: () => Promise<Result> | undefined, apply: (result: Result) => void) => {
      const result = await Promise.resolve().then(read).catch(() => undefined);
      if (request === diagnosticsSequence.current) apply(result ?? { ok: false });
    };
    await Promise.all([
      inspect(() => database?.health(), setHealth),
      recent ? undefined : inspect(() => database?.schemaStatus(), setSchema),
    ]);
  }, []);
  const applySync = useCallback((next: SyncState) => {
    syncReadSequence.current++;
    setSync(next);
    setSyncReadFailed(false);
  }, []);
  const [failures, setFailures] = useState<Failures>({});
  const [file, setFile] = useState("");
  const [message, setMessage] = useState<{ text: string; pending: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toggling,setToggling]=useState(false);
  const [failureDetailsOpen, setFailureDetailsOpen] = useState(false);
  const [savingShift,setSavingShift]=useState(false);
  const [openComparison,setOpenComparison]=useState(false);
  useEffect(() => { if (connectionErrors?.length) setFailureDetailsOpen(true); }, [connectionErrors]);
  const [checkOpen, setCheckOpen] = useState(false);
  const [deep, setDeep] = useState(false);
  const [dailyFailure, setDailyFailure] = useState<string | null>(null);
  const [failureReadFailed, setFailureReadFailed] = useState(false);
  const [checks,setChecks]=useState<Record<string,EvidenceCheck>>({});
  const reviewInFlight=useRef(0);
  const scope = JSON.stringify([branchId, reviewOperator, state.profile?.id, state.profile?.host,
    state.profile?.instanceName, state.profile?.port, state.profile?.database, state.connected]);
  const clearEvidence=useCallback(()=>{
    reviewReadSequence.current++;
    reviewInFlight.current=0;
    setChecks({});
  },[]);
  useEffect(()=>{clearEvidence();},[scope,clearEvidence]);
  const refreshFailures = useCallback(async () => {
    setDailyRevision(value=>value+1);
    const request = ++failureReadSequence.current;
    const read = shell().sync?.getFailures;
    if (!read) return;
    try {
      const current = await read();
      if (request === failureReadSequence.current) { setFailures(current ?? {}); setFailureReadFailed(!current); }
    } catch {
      if (request === failureReadSequence.current) setFailureReadFailed(true);
    }
  }, []);

  const refresh = useCallback(async (forceChecks = true) => {
    const api = shell();
    const syncRequest = ++syncReadSequence.current;
    const databaseRequest = ++databaseReadSequence.current;
    const inspect = async () => {
      let next: DatabaseState | undefined;
      try { next = await api.database?.getState(); } catch { /* an unreadable state is not a disconnect */ }
      if (databaseRequest === databaseReadSequence.current) await applyDatabase(next ?? {}, forceChecks);
    };
    // Request the native snapshot first. Queue counts and diagnostics can
    // each paint independently of a slower error-history or schema query.
    const readStatus = async () => {
      const [jobResult, syncResult] = await Promise.allSettled([api.jobs?.getActive(), api.sync?.getStatus()]);
      if (jobResult.status === "fulfilled") setJob((jobResult.value as DatabaseJob | null | undefined) ?? null);
      if (syncRequest === syncReadSequence.current) {
        if (syncResult.status === "fulfilled" && syncResult.value) applySync(syncResult.value);
        else setSyncReadFailed(true);
      }
    };
    await Promise.allSettled([inspect(), readStatus(), refreshFailures()]);
  }, [applySync, applyDatabase, refreshFailures]);

  useEffect(() => {
    void refresh(false);
    const api = shell();
    let wasRunning = false;
    const updateSync = (next: SyncState) => {
      applySync(next);
      const running=!!(next.running || next.recoveryRun?.running);
      if (wasRunning && !running) void refreshFailures();
      wasRunning = running;
    };
    const unsubscribe = [api.database?.subscribe?.(next => { void applyDatabase(next); }), api.jobs?.subscribe?.(setJob), api.sync?.subscribe?.(updateSync)].filter(Boolean) as Array<() => void>;
    return () => { invalidateStatusReads(); unsubscribe.forEach((stop) => stop()); };
  }, [refresh, applySync, applyDatabase, invalidateStatusReads, refreshFailures]);

  const verifySavedRecords = async (entries:EvidenceRow[]) => {
    const read = shell().sync?.getRecoveryEvidence;
    if (!read || !state.connected || !branchId || !reviewOperator || reviewInFlight.current) return;
    const request = ++reviewReadSequence.current;
    reviewInFlight.current = request;
    try {
      // Main permits one bounded read at a time. Each result belongs only to
      // the selected operation, regardless of which row is currently visible.
      for (const entry of entries) {
        if (request !== reviewReadSequence.current) break;
        const key = evidenceKey(entry);
        setChecks(old=>({...old,[key]:{scope,entry,state:"checking"}}));
        const result = await Promise.resolve().then(()=>read({batchId:entry.batchId,kind:entry.kind})).catch(()=>({ok:false as const}));
        if (request !== reviewReadSequence.current) break;
        const checked:EvidenceCheck = validEvidence(result,entry,branchId)
          ? {scope,entry,state:"checked",data:result}
          : {scope,entry,state:"unavailable"};
        setChecks(old=>({...old,[key]:checked}));
      }
    } finally {
      if (reviewInFlight.current===request) reviewInFlight.current=0;
    }
  };
  // A manual check can be awaiting a whole recovery pass. Pause must
  // remain available while that IPC call is pending.
  const togglePause=async()=>{
    if(toggling)return;
    setToggling(true);
    setMessage(null);
    try{
      const api=shell().sync!;
      const result=await (sync.paused?api.resume():api.pause());
      if(result.ok===false)throw Error(String(result.error ?? "Unable to change synchronization state."));
      await refresh();
    }catch(cause){
      setError(cause instanceof Error?cause.message:"Unable to change synchronization state.");
      setFailureDetailsOpen(true);
    }finally{setToggling(false);}
  };
  const run = async (success: string, work: () => Promise<Result>) => {
    if (busy) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      const result = await work();
      if(result.recoveryPending===true){
        await refresh();
        return;
      }
      if (result.ok === false) throw new Error(String(result.error ?? "The operation did not complete."));
      const differences = Array.isArray(result.differences) ? result.differences.length : 0;
      const historyPending = result.historyPending === true || result.historyHoldOnly === true;
      const stockHistoryPending = typeof result.heldStockHistoryAggregates === "number" &&
        Number.isSafeInteger(result.heldStockHistoryAggregates) && result.heldStockHistoryAggregates > 0;
      const synced = result as SyncState;
      const upload = synced.storeSettingsEditUpload;
      const download = synced.groupedSettingsPilot;
      const settingsPending = Boolean(branchId && ((upload && sameBranchId(branchId, upload.branchId) && upload.status !== "EMPTY") ||
        (download && sameBranchId(branchId, download.branchId) && !["CAUGHT_UP", "HANDED_BACK"].includes(download.status))));
      const outstanding = synced.pendingUnavailable || synced.downloadPending || synced.uploadPending ||
        synced.failed || synced.conflicts || synced.pending || synced.lastError || synced.membershipDeferred ||
        synced.historyRecovery?.pending || result.allUploaded === false;
      const pending = Boolean(historyPending || stockHistoryPending || settingsPending || outstanding || differences);
      const status = historyPending ? "Protected history is still pending."
        : stockHistoryPending ? "Stock history still needs verification."
        : settingsPending ? "Store settings synchronization is still pending."
        : outstanding ? "Some changes are still waiting for confirmation." : success;
      if (!Array.isArray(result.differences)) setMessage({ text: differences ? `${status} ${differences} difference${differences === 1 ? " remains" : "s remain"}.` : status, pending });
      await refresh();
    } catch (cause) {
      const failure = cause instanceof Error ? cause.message : String(cause);
      const reason = financialReviewReason(failure);
      setError(reason ? `${financialReview[reason].title}. ${financialReview[reason].message}` : failure);
      setCheckOpen(false);
      setFailureDetailsOpen(true);
      await refresh();
    } finally { setBusy(false); }
  };

  const jobFailureCount = failures.failures?.length ?? 0;
  const failureCount = jobFailureCount + (failures.databaseErrors?.length ?? 0) + (failures.businessBatches?.length ?? 0) + (failures.conflictRows?.length ?? 0);
  const hasDatabaseConnectivityError = state.connected === false || (Boolean(sync.lastError) && isDatabaseConnectivityFailure({ error_message: sync.lastError }));
  const review = financialReviewReason(sync.lastError);
  const canReviewEvidence = Boolean(branchId && reviewOperator && shell().sync?.getRecoveryEvidence);
  const {cases,listedKeys} = useMemo(()=>{
    const cases:EvidenceRow[] = [];
    const listedKeys = new Set<string>();
    if (canReviewEvidence) for (const row of failures.businessBatches ?? []) {
      const entry=verificationCase(row);
      if (!entry || listedKeys.has(evidenceKey(entry))) continue;
      listedKeys.add(evidenceKey(entry));
      cases.push({...entry, reviewReason:financialReviewReason(row.error), savedAt:row.created_at});
    }
    return {cases,listedKeys};
  },[canReviewEvidence,failures.businessBatches]);
  const scopedChecks = Object.values(checks).filter(check=>check.scope===scope);
  const checking = scopedChecks.some(check=>check.state==="checking");
  const evidenceRows = [...cases,...scopedChecks.filter(check=>!listedKeys.has(evidenceKey(check.entry))).map(check=>check.entry)];

  const conflictCount = Math.max(Number(failures.conflicts ?? 0),failures.conflictRows?.length ?? 0,Number(sync.conflicts ?? 0));
  const tableDifferences = (sync.management ? [] : sync.tables ?? []).filter((table) => table.status === "DIFFERENT");
  const work = (sync.management || branchId && sameBranchId(branchId,sync.activeWork?.branchId)) && sync.running ? sync.activeWork : null;
  const activeTable = work?.tables.join(", ") ?? null;
  const groupedSettings = branchId && sameBranchId(sync.groupedSettingsPilot?.branchId, branchId)
    ? sync.groupedSettingsPilot : null;
  const settingsUpload = branchId && sameBranchId(sync.storeSettingsEditUpload?.branchId, branchId)
    ? sync.storeSettingsEditUpload : null;
  const mirror = !sync.management && branchId && sameBranchId(branchId,sync.mirrorRecovery?.branchId) ? sync.mirrorRecovery : null;
  const recovery = !sync.management && state.connected && branchId && sameBranchId(branchId,sync.recoveryRun?.branchId) &&
    sync.recoveryRun?.phase!=="complete" ? sync.recoveryRun : undefined;
  const syncSummary = nativeSyncSummary({ ...sync, recoveryRun:recovery, mirrorRecovery:mirror, groupedSettingsPilot: groupedSettings,
    storeSettingsEditUpload: settingsUpload }, state, syncReadFailed || databaseReadFailed);
  const queuedTables = (sync.queuedTables ?? []).filter((row) =>
    (row.pending > 0 || row.failed > 0) && row.table !== activeTable);
  const dailyRead = shell().sync?.getDailyProgress;
  const history = branchId && sameBranchId(sync.historyRecovery?.branchId,branchId) ? sync.historyRecovery : null;
  const waiting = mirror?.code==="ELOCAL_UPLOAD_PENDING" && mirror.uploads?.count!==0 && failures.waiting?.table===mirror.table &&
    sameBranchId(mirror.branchId,failures.waiting.branchId) ? failures.waiting.entries : [];
  const uploadIssue=mirror?.uploads?.failed || mirror?.uploads?.review || waiting.some(row=>row.kind!=="queued");
  const retrying = mirror?.state==="waiting" && mirror.code==="ELOCAL_UPLOAD_PENDING" &&
    syncSummary.state==="checking" && !!mirror.message;
  const databaseErrors = (failures.databaseErrors ?? []).filter(row=>!retrying || row.message!==mirror?.message);
  const amountTables = (["authorization_requests","activity_events"] as const).filter(table=>!sync.management &&
    (recovery?.holds?.some(hold=>hold.table===table && hold.code==="ESYNC_GAP_REVIEW") ||
      mirror?.table===table && mirror.state==="review" || tableDifferences.some(row=>row.table===table)));
  const showClosings = !sync.management && Boolean(closingHold(recovery?.holds) || sync.legacyRecovery?.held || cases.some(item => item.kind === "shift") ||
    review && financialReview[review].kind === "shift" || tableDifferences.some(row=>row.table==="shifts") ||
    failures.conflictRows?.some(row=>row.entity_type==="shifts") || /shift|closing/i.test(sync.lastError ?? ""));
  const holdIssue = !sync.management && heldTicketIssue(sync.heldStatusRecovery);
  const showHolds = !sync.management && Boolean(holdIssue && Number(sync.heldStatusRecovery?.reviewRequired)>0 ||
    tableDifferences.some(row=>row.table==="held_orders") ||
    failures.conflictRows?.some(row=>row.entity_type==="held_orders") || /held.bill|held_order|hold recovery/i.test(sync.lastError ?? ""));
  const currentErrors = Array.from(new Set([
    holdIssue,
    ...(recoveryProblems(recovery?.holds.filter(hold=>hold.table!==mirror?.table || !mirror?.message))),
    error,
    sync.legacyRecovery?.held && !sync.lastError ? "A shift closing needs review. Compare the saved values before continuing." : null,
    ...(connectionErrors ?? []),
    mirror?.state === "review" ? mirror.message ?? `${subject(mirror.table)} still differs after checking both copies. Saved versions have been preserved.` : null,
    sync.lastError && !retrying && !(review && cases.some(entry => entry.reviewReason === review)) ? review
      ? `${financialReview[review].title}. ${financialReview[review].message}` : sync.lastError : null,
    databaseReadFailed ? "Local database status could not be read. Refresh to check again." : null,
    syncReadFailed || sync.pendingUnavailable ? "Synchronization status could not be read. Refresh to check again." : null,
    state.connected === false ? "Local SQL Server is disconnected. Check the connection settings on this till." : null,
    state.connected && health.ok === false ? "The SQL Server health check failed. Check the connection settings." : null,
    state.connected && (schema.ok === false || schema.ready === false) ? "Database preparation is incomplete. Check the schema before using this till." : null,
    !sync.management && (sync.pending || sync.failed || sync.pendingUnavailable) && state.connected && dailyFailure ? "Could not load pending dates. Refresh to retry." : null,
    failureReadFailed ? "Could not refresh the error history. Previously loaded entries may be out of date." : null,
    ...(failures.unavailable ?? []).map(name => `Could not read ${name}. Refresh to retry.`),
    job?.error_message ?? job?.errorMessage,
    sync.membershipDeferred ? "Membership synchronization is waiting for the membership service." : null,
    history?.pending && history.nextRetryAt ? `Missing history is waiting for recovery. Next retry ${when(history.nextRetryAt)}.` : null,
    ...(sync.queuedTables ?? []).filter(row => row.failed && row.error && !financialReviewReason(row.error) &&
      !failures.businessBatches?.some(batch => batch.error === row.error)).map(row => `${subject(row.table)} · ${row.error}`),
    sync.failed && !failures.businessBatches?.length && !sync.queuedTables?.some(row => row.failed && row.error)
      ? `${sync.failed} failed upload(s). Check the connection and use Sync now to retry.` : null,
    conflictCount && !failures.conflictRows?.length ? `${conflictCount} unresolved conflict(s) need review.` : null,
  ].filter((item): item is string => Boolean(item))));
  const settingsIssue = Boolean(groupedSettings && ["REVIEW_REQUIRED","UNAVAILABLE","REFUSED","RETRY"].includes(groupedSettings.status) || settingsUpload && ["REVIEW_REQUIRED","AWAITING_OPERATOR","UNAVAILABLE","RETRY"].includes(settingsUpload.status));
  const hasIssues = Boolean(sync.legacyRecovery?.held || settingsIssue || currentErrors.length || sync.failed || conflictCount || failures.businessBatches?.length ||
    failures.conflictRows?.length || tableDifferences.length);
  const direction = work?.direction === "pull" ? "Download" : "Upload";
  const dailyAvailable = Boolean(!sync.management && branchId && reviewOperator && state.connected && dailyRead);
  const readRecords = !sync.management && branchId && reviewOperator && state.connected
    ? shell().sync?.legacyRecovery?.records : undefined;
  const comparisonEntries = comparisonList(tableDifferences,readRecords?recovery?.holds:undefined,
    readRecords?[
      ...(mirror?.state==="review"?[mirror.table]:[]),
      ...(failures.conflictRows??[]).flatMap(row=>row.entity_type?[row.entity_type]:[]),
    ]:[]);
  const pendingTotal = sync.pendingUnavailable || syncSummary.pending===null ? null : syncSummary.pending+Number(sync.failed??0);
  // The authenticated Database view is the review surface. Ordinary
  // retries and table counts never open a financial decision window.
  const prompted=useRef(new Set<string>());
  useEffect(()=>{
    if(!branchId || !reviewOperator || !state.enabled || !state.connected || state.localRecoveryPending || sync.management || sync.running ||
      busy || checkOpen || failureReadFailed || syncReadFailed || databaseReadFailed)return;
    const reviewKeys = [
      ...(sync.legacyRecovery?.held && ["ELEGACY_RECOVERY_REVIEW_REQUIRED","ELEGACY_RECOVERY_REVIEW_CHANGED"].includes(sync.legacyRecovery.code??"")
        ? ["closing/"+sync.legacyRecovery.code] : []),
      ...(failures.conflictRows??[]).filter(row=>row.entity_type==="shifts" || row.local_version!=null && row.remote_version!=null)
        .map(row=>[row.entity_type,row.conflict_id??row.entity_id,row.local_version,row.remote_version].join("/")),
      ...cases.filter(entry=>entry.reviewReason).map(evidenceKey),
      ...(review ? [review] : []),
    ];
    const fresh=reviewKeys.filter(key=>!prompted.current.has(scope+"/"+key));
    if(fresh.length){
      for(const key of fresh)prompted.current.add(scope+"/"+key);
      if(!failureDetailsOpen)setOpenComparison(fresh.some(key=>key.startsWith("shifts/")));
      setFailureDetailsOpen(true);
    }
  },[branchId,reviewOperator,state.enabled,state.connected,state.localRecoveryPending,sync.management,sync.running,
    sync.legacyRecovery?.held,sync.legacyRecovery?.code,busy,checkOpen,failureReadFailed,syncReadFailed,databaseReadFailed,
    failures.conflictRows,cases,review,scope,failureDetailsOpen]);
  useEffect(()=>{
    if(mirror?.code && state.connected && branchId && reviewOperator)void refreshFailures();
  },[mirror?.code,mirror?.table,mirror?.uploads?.count,mirror?.uploads?.review,mirror?.uploads?.failed,state.connected,branchId,reviewOperator,refreshFailures]);
  if (state.localRecoveryPending) return <Card><CardHeader><CardTitle className="text-base">Previous local work needs recovery</CardTitle></CardHeader><CardContent><p role="status" className="text-sm text-muted-foreground">This terminal is using the saved online database. Previous local records and setup are preserved for recovery. Local SQL is held apart from the current registration; those records have not been marked synchronized.</p></CardContent></Card>;
  if (state.state === "disabled" || state.enabled === false) return connectionErrors?.length ?
    <Dialog open={failureDetailsOpen} onOpenChange={setFailureDetailsOpen}>
      <Button size="sm" variant="outline" onClick={()=>setFailureDetailsOpen(true)}>Database errors</Button>
      <DialogContent><DialogHeader><DialogTitle>Database errors</DialogTitle>
        <DialogDescription>Central connection check</DialogDescription></DialogHeader>
        {connectionErrors.map(text=><p className="text-sm" key={text}>{text}</p>)}
      </DialogContent>
    </Dialog> : null;
  return (
    <div className="space-y-3">
      <DatabaseHealthCard state={state} health={health} schema={schema} unavailable={databaseReadFailed}>
        <section className="space-y-3 border-t border-border pt-4" aria-label="Database jobs and synchronization">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <h3 className="flex items-center gap-2 font-semibold"><RefreshCw className={work?"size-4 animate-spin text-primary motion-reduce:animate-none":"size-4 text-primary"}/>Synchronization</h3>
              <span role="status" className={syncSummary.state === "degraded" ? "text-xs font-medium text-amber-700 dark:text-amber-300" : "text-xs text-muted-foreground"}>{hasIssues && !recovery?.running && syncSummary.state !== "degraded" ? "Needs attention" : sync.running && !work && !recovery ? "Checking for changes" : syncSummary.label}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {!recovery?.running && !sync.paused && <Button size="sm" disabled={busy || !state.connected || sync.running || toggling}
                onClick={() => run("Synchronization completed.", async () => { await mirrorTerminalConfigToDesktop(); return shell().sync!.runNow({ batchSize: 500 }); })}>
                {recovery?"Retry recovery":"Sync now"}
              </Button>}
              <Button size="sm" variant="outline" disabled={toggling || (busy && !recovery?.running && !sync.paused)}
                onClick={togglePause}>{sync.paused?"Resume":recovery?"Pause sync":"Pause"}</Button>
            </div>
          </header>
          {recovery && <RecoveryProgress key={scope} run={recovery} paused={!!sync.paused}/>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button size="sm" type="button" variant="outline"
              className={hasIssues ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300" : ""}
              onClick={()=>{setFailureDetailsOpen(true);void refreshFailures();}}>
              {hasIssues ? <AlertCircle/> : <History/>}Database errors
              {hasIssues ? <span className="border-l border-current/20 pl-2 text-xs">Review</span> : null}
            </Button>
            {sync.management ? <span className="text-xs text-muted-foreground">All authorized locations · Download only</span> :
              <Button type="button" size="sm" variant="ghost" onClick={()=>setCheckOpen(true)}><ShieldCheck/>Check data</Button>}
          </div>
          {job && !job.error_message && !job.errorMessage && !["completed","failed","cancelled"].includes(job.status ?? "") ?
            <DatabaseJobProgress job={job}/> : null}
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-xl bg-muted/45 p-3">
              <div className="text-xs text-muted-foreground">Pending</div>
              <p className="mt-1 text-xl font-semibold tabular-nums">{pendingTotal?.toLocaleString()??"—"}</p>
            </div>
            <div className="rounded-xl bg-primary/5 p-3">
              <div className="text-xs text-muted-foreground">{recovery?.running && !work ? "Recovery" : "Syncing now"}</div>
              {recovery?.running && !work ? <p className="mt-1 text-sm font-semibold text-primary [overflow-wrap:anywhere]">{sync.paused?"Pausing":recovery.table?subject(recovery.table):"Checking"}</p>
                : <p className="mt-1 text-xl font-semibold tabular-nums text-primary">{work ? work.count.toLocaleString() : "0"}</p>}
            </div>
          </div>
          {work && !(sync.datedWork && dailyAvailable) ? <div className="flex items-start gap-2 rounded-lg border border-primary/20 p-3 text-sm [overflow-wrap:anywhere]">
            {work.direction==="push"?<ArrowUpFromLine className="size-4 shrink-0 text-primary"/>:<ArrowDownToLine className="size-4 shrink-0 text-primary"/>}
            <span>{work.direction==="push"?"Sending":"Receiving"} {work.tables.map(subject).join(", ")}</span>
          </div>:null}
          {history?.pending ? <div role="status" className="rounded-lg bg-primary/5 p-3 text-xs leading-relaxed">
            <strong>Checking missing history</strong>
            {history.nextRetryAt ? <p>Next retry {when(history.nextRetryAt)}</p> : null}
          </div> : null}
          {!hasIssues && (sync.downloadPending || sync.uploadPending) ? <p className="text-xs text-muted-foreground">{syncSummary.detail}</p> : null}
          {!recovery && mirror && mirror.state !== "review" ? <p role="status" className="text-xs text-muted-foreground">
            {subject(mirror.table)} · {mirror.state === "restored" ? "Recovery verified" : mirror.state === "waiting" || mirror.state==="paused" ? sync.paused ? "Recovery paused" : "Recovery will retry" : "Recovering missing records"}
            {mirror.uploads ? ` · ${mirror.uploads.count}${mirror.uploads.more?"+":""} saved change${mirror.uploads.count===1?"":"s"}` : ""}
            {mirror.missing > 0 ? ` · ${mirror.missing} restored this pass` : ""}
          </p> : null}
          {!sync.management && (pendingTotal !== 0 || sync.datedWork) && branchId && reviewOperator && state.connected && dailyRead ?
            <DailySyncProgress key={scope} branchId={branchId} read={dailyRead} revision={dailyRevision}
              pending={pendingTotal} active={!!sync.datedWork} workRevision={sync.workRevision} onFailure={setDailyFailure}/> : null}
          {!sync.management && !dailyAvailable && (activeTable || queuedTables.length || syncSummary.pending===null || syncSummary.pending) ? <details className="rounded-xl border" open={!!activeTable}>
            <summary className="cursor-pointer p-3 text-xs font-medium">{syncSummary.pending===null ? "Upload count unconfirmed" : `${syncSummary.pending.toLocaleString()} queued · ${Number(sync.failed??0).toLocaleString()} failed`}{activeTable ? " · "+direction+" in progress" : ""}</summary>
          <div className="overflow-x-auto border-t"><Table tableId="platforms/windows/components/LocalDatabaseOperations.native#1" clientDataControls={false} className="w-full text-left text-xs"><thead className="bg-muted/40"><tr><th className="px-3 py-2">Table</th><th className="px-3 py-2">Activity</th><th className="px-3 py-2">Rows</th><th className="px-3 py-2">Updated</th></tr></thead><tbody>
            {activeTable ? <tr className="border-t"><td className="px-3 py-2 font-medium">{activeTable}</td><td className="px-3 py-2">{direction} now</td><td className="px-3 py-2">—</td><td className="px-3 py-2">{when(sync.lastProgressAt ?? sync.startedAt)}</td></tr> : null}
            {queuedTables.map((row) => <tr key={row.table} className="border-t"><td className="px-3 py-2">{row.table}</td><td className="px-3 py-2">{row.failed ? "Needs attention" : "Queued to upload"}</td><td className="px-3 py-2">{row.pending}</td><td className="px-3 py-2">—</td></tr>)}
          </tbody></Table>
            {!activeTable && !queuedTables.length ? <p className="px-3 py-2 text-xs text-muted-foreground">{syncReadFailed || databaseReadFailed ? "Table upload status could not be confirmed." : "No journaled table uploads are listed."}</p> : null}

          </div>
          </details> : null}
          <Dialog open={checkOpen} onOpenChange={setCheckOpen}>
            <DialogContent className="max-h-[85dvh] max-w-xl gap-4 overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Check data</DialogTitle>
                <DialogDescription>Compare this till with the central database. Running a check does not change records.</DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
                {["Row counts","Record contents"].map((title,index) =>
                  <Button key={title} type="button" size="sm" variant="ghost" disabled={busy}
                    aria-pressed={deep === !!index} className="h-auto whitespace-normal rounded-lg py-2 aria-pressed:bg-card aria-pressed:shadow-sm"
                    onClick={()=>setDeep(!!index)}>{title}</Button>)}
              </div>
              <p className="text-sm text-muted-foreground">{deep ?
                "Compare the saved values too. This can take longer on a large database." :
                "Find tables with missing or extra rows. Equal counts can still hide different values."}</p>
              <Button disabled={busy || !state.connected || sync.running} onClick={() => run("Check completed.", async () => {
                await mirrorTerminalConfigToDesktop();
                return shell().sync!.reconcile(deep ? { deep: true } : {});
              })}>{busy ? "Checking…" : "Run check"}</Button>
              {sync.tables?.length ? <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <h4 className="text-sm font-semibold">Last results</h4>
                  <span className="text-xs text-muted-foreground">{when(sync.lastComparedAt)}</span>
                </div>
                <p className="text-sm">{tableDifferences.length ?
                  `${tableDifferences.length} of ${sync.tables.length} tables need review` :
                  sync.tables.every(row => row.verified && row.status === "VERIFIED")
                    ? `Contents verified for ${sync.tables.length} tables` : `Counts match for ${sync.tables.length} tables`}</p>
                <div className="max-h-60 overflow-y-auto rounded-lg border">
                  {[...sync.tables].sort((a,b)=>Number(b.status==="DIFFERENT")-Number(a.status==="DIFFERENT")).map(table =>
                    <div key={table.table} className="flex flex-wrap justify-between gap-2 border-b p-3 text-xs last:border-b-0 [overflow-wrap:anywhere]">
                      <div className="min-w-0"><p className="font-medium">{subject(table.table)}</p>
                        <span className="text-muted-foreground">Local {table.local} · Cloud {table.cloud}</span>
                      </div>
                      <span className={table.status === "DIFFERENT" ? "text-destructive" : table.status === "VERIFIED" && table.verified ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>
                        {table.status === "DIFFERENT" ? "Differences found" : table.status === "VERIFIED" && table.verified ? "Data verified" : "Counts match · data not verified"}
                      </span>
                    </div>)}
                </div>
                {tableDifferences.length ? <Button type="button" variant="outline" onClick={() => {setCheckOpen(false); setFailureDetailsOpen(true);}}>Review differences</Button> : null}
              </section> : null}
              <div className="space-y-1 text-xs text-muted-foreground">
                <p>Last upload {when(sync.lastPushAt)}</p><p>Last download {when(sync.lastPullAt)}</p>
              </div>
            </DialogContent>
          </Dialog>
      <Dialog open={failureDetailsOpen} onOpenChange={open=>{if(!open && savingShift)return;setFailureDetailsOpen(open);if(!open){setOpenComparison(false);clearEvidence();}}}>
        <DialogContent className="flex max-h-[92dvh] w-[calc(100%-1rem)] max-w-3xl flex-col gap-3 overflow-hidden p-3 sm:p-5">
          <DialogHeader>
            <div className="flex items-center justify-between gap-2 pr-2">
              <DialogTitle>Database errors</DialogTitle>
              <Button type="button" variant="ghost" size="icon" aria-label="Refresh errors" title="Refresh errors" disabled={checking}
                onClick={()=>void refresh()}><RefreshCw aria-hidden="true" className="size-4"/></Button>
            </div>
            <DialogDescription className="sr-only">Check what happened and what you can do next on this till.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 min-w-0 space-y-3 overflow-y-auto overscroll-contain pr-1 [overflow-wrap:anywhere]">
            {mirror?.code==="ELOCAL_UPLOAD_PENDING" && mirror.uploads?.count!==0 && <section className={"space-y-1.5 rounded-xl border p-3 text-sm "+(uploadIssue?"border-amber-500/40 bg-amber-500/5":"border-primary/20 bg-primary/5")}>
              <h4 className="font-semibold">{subject(mirror.table)} · {uploadIssue?"Check saved uploads":"Cloud upload pending"}</h4>
              <p role="status" className="text-xs">{uploadIssue?"Check the flagged entries below. Keep the saved changes on this PC.":
                sync.paused?"Sync is paused. Resume sync to send saved changes. No approval is required.":
                "The cloud confirms uploads automatically. You don’t need to approve these changes."}</p>
              {mirror.table==="authorization_log" && <p className="text-xs text-muted-foreground">Approval logs are evidence. A pending upload does not mean two versions conflict. Neither copy can be replaced here.</p>}
              <details className="text-xs">
              <summary className="cursor-pointer font-medium">Saved uploads{mirror.uploads?.count!=null?" · "+mirror.uploads.count:""}</summary>
              {mirror.message && <p className="my-1 text-muted-foreground">{mirror.message}</p>}
              {!!waiting.length && <div>{waiting.map(row=><div key={row.reference} className="flex flex-wrap justify-between gap-1 border-t py-2 text-xs">
                <span>Change #{row.reference} · {when(row.created_at)}</span>
                <span>{row.kind==="unassigned"?"Missing operation ID":row.kind==="failed"?"Upload failed":"Cloud upload pending"}</span>
              </div>)}{mirror.uploads?.more && <p>Showing up to 100 saved changes, with problems first.</p>}</div>}
              </details>
            </section>}
            {(showClosings || amountTables.length>0) && reviewOperator && failureDetailsOpen && <div className="min-w-0 rounded-xl border p-2 text-sm sm:p-3">
              <LegacyShiftRecoveryReview key={scope} inline onSavingChange={setSavingShift} amountTables={amountTables} includeShifts={showClosings} openRequested={openComparison && failureDetailsOpen}
                formatStamp={value=>({day:formatDate(value),time:formatTime(value,{hour:"2-digit",minute:"2-digit"})})}
                conflicts={(failures.conflictRows ?? []).filter(row => row.entity_type === "shifts")} />
            </div>}
            {comparisonEntries.length ? <details className="space-y-2 rounded-xl border p-3 text-sm">
              <summary className="cursor-pointer font-semibold">Compare saved records · {comparisonEntries.length} {comparisonEntries.length===1?"table":"tables"}</summary>
              <p className="text-xs text-muted-foreground">{sync.lastComparedAt?"Last comparison · "+when(sync.lastComparedAt):"Previous counts · Check time unavailable"}. Counts may change during recovery. A dash means no comparison count was reported.</p>
              {failureDetailsOpen && <RecordComparison key={scope} entries={comparisonEntries} read={readRecords}
                recovering={recovery?.running?recovery.table:undefined}/>}
              {tableDifferences.length>0 && <>
                <p className="text-xs text-muted-foreground">Retry synchronization before any repair. Review protected sales, shifts and held bills separately.</p>
                <Button size="sm" variant="outline" disabled={savingShift || busy || !state.connected || !!sync.running || !!sync.paused}
                  onClick={() => run("Targeted repair completed.", async () => { await mirrorTerminalConfigToDesktop(); return shell().sync!.reconcile({ repair: true, tables: tableDifferences.map(row => row.table) }); })}>Recover missing records</Button>
              </>}
            </details> : null}
            {settingsIssue && groupedSettings ? <p className="text-sm"><span>Store settings download</span> · {groupedSettingsLabels[groupedSettings.status]}</p> : null}
            {settingsIssue && settingsUpload ? <p className="text-sm"><span>Store settings upload</span> · {uploadLabels[settingsUpload.status]}</p> : null}
            {currentErrors.map(item=>{
              const diagnostic=databaseErrors.find(row=>row.message===item);
              const guide=errorGuide(item,diagnostic?.code,recovery?.holds);
              if(guide)return <details key={item} className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
                <summary className="cursor-pointer font-semibold">{guide.title}
                  <span className="mt-1 block font-normal">{guide.hint}</span></summary>
                <p className="mt-2">{item}</p>
                <p>{[diagnostic?.stage,diagnostic?.code,diagnostic?.occurred_at && when(diagnostic.occurred_at)].filter(Boolean).join(" · ")}</p>
              </details>;
              return <div key={item} role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm">
                <p className="font-medium text-destructive">{item}</p>
                {diagnostic ? <p className="mt-1 text-xs text-muted-foreground">{[diagnostic.stage,diagnostic.code,diagnostic.occurred_at && when(diagnostic.occurred_at)].filter(Boolean).join(" · ")}</p> : null}
                {isDatabaseConnectivityFailure({error_message:item}) && !sync.paused ? <p className="mt-1 text-xs">Reconnect and use Sync now to retry. Saved work stays on this till.</p> : null}
              </div>;
            })}
          {canReviewEvidence && evidenceRows.length ? <section className="space-y-2 text-sm" aria-label="Needs verification">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold">Needs verification</h4>
              {cases.length>1 && <Button type="button" size="sm" variant="outline" disabled={!state.connected || checking}
                onClick={()=>verifySavedRecords(cases)}>Verify all</Button>}
            </div>
            <p className="text-xs text-muted-foreground">Checks the records and receipts saved on this till. No stock or money moves.</p>
            {evidenceRows.map(entry => {
              const key=evidenceKey(entry), check=checks[key]?.scope===scope ? checks[key] : undefined;
              const data=check?.state==="checked"?check.data:null;
              const advice=data?evidenceAdvice(data):null;
              const listed=listedKeys.has(key);
              const saved=entry.savedAt ?? data?.savedAt;
              return <article key={key} className="space-y-2 rounded-xl border p-3 [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h5 className="font-medium">{evidenceLabels[entry.kind].label} · {entry.batchId.slice(0,8)}</h5>
                    {saved && <p className="text-xs text-muted-foreground">{when(saved)}</p>}
                  </div>
                  <div className="flex items-center">
                    <Button type="button" size="sm" className="px-2 text-xs" variant="outline" disabled={!state.connected || checking}
                      onClick={()=>verifySavedRecords([entry])}>{check?.state==="checking"?"Checking…":check?"Check again":"Verify saved record"}</Button>
                    {check && <Button type="button" size="icon" variant="ghost" aria-label="Hide" title="Hide this result" disabled={checking} onClick={()=>setChecks(old=>{
                      const next={...old};delete next[key];return next;
                    })}><ChevronUp aria-hidden="true" className="size-4"/></Button>}
                  </div>
                </div>
                {!listed && <p className="text-xs text-muted-foreground">Last check · This record is no longer in the current error list.</p>}
                {!check && <p className="text-xs text-muted-foreground">{entry.reviewReason ? financialReview[entry.reviewReason].message : evidenceLabels[entry.kind].reason}</p>}
                {check?.state==="checking" && <p role="status" className="text-xs">Checking saved evidence…</p>}
                {check?.state==="unavailable" && <div role="status" className="space-y-1 rounded-lg bg-muted/60 p-2 text-xs">
                  <p className="font-medium">Evidence could not be confirmed for this saved batch.</p>
                  <p>Check the SQL connection on the original till and try again. If it stays unavailable, give the batch reference to an administrator. Keep the original record.</p>
                  <p className="font-mono">{entry.batchId}</p>
                </div>}
                {data && advice && <div className="space-y-2 text-xs">
                  <div role="status" className={advice.confirmed?"rounded-lg bg-emerald-500/10 p-2":"rounded-lg bg-amber-500/10 p-2"}>
                    <p className="font-semibold">{advice.title}</p><p className="mt-1">{advice.detail}</p>
                  </div>
                  <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1.5">
                    <dt className="text-muted-foreground">Original proof</dt><dd>{proofLabels[data.originalProof]}</dd>
                    <dt className="text-muted-foreground">Still queued</dt><dd>{data.queuedRows} of {data.savedRows} {data.savedRows===1?"row":"rows"}</dd>
                    <dt className="text-muted-foreground">Saved receipt</dt><dd>{data.receipt ? receiptLabels[data.receipt] : "No matching acceptance receipt saved on this till"}</dd>
                  </dl>
                  <details>
                    <summary className="cursor-pointer font-medium text-primary">Record references</summary>
                    <dl className="mt-1 grid gap-1 text-muted-foreground">
                      <dt>{evidenceLabels[data.kind].label} reference</dt><dd className="font-mono">{data.reference}</dd>
                      <dt>Saved batch</dt><dd className="font-mono">{entry.batchId}</dd>
                      <dt>Saved in local SQL Server</dt><dd>{when(data.savedAt)}</dd>
                    </dl>
                  </details>
                </div>}
              </article>;
            })}
          </section> : null}
            <div className="flex flex-wrap gap-2">
              {showHolds && state.connected && state.tradingReady ? <HeldBillRecoveryReview /> : null}
            </div>
            {hasDatabaseConnectivityError ? <Button type="button" variant="outline" disabled={savingShift} onClick={() => { clearEvidence(); setFailureDetailsOpen(false); window.dispatchEvent(new CustomEvent(OPEN_LOCAL_DATABASE_SETTINGS_EVENT)); }}>Open Database Settings</Button> : null}
            {databaseErrors.some(row=>!currentErrors.includes(row.message??"")) || failures.failures?.length ?
              <h4 className="border-t pt-3 text-sm font-semibold">Recorded errors<span className="mt-1 block text-xs font-normal text-muted-foreground">Past events may already be resolved. Expand a row for its original message and code.</span></h4> : null}
            {(Object.keys(financialReview) as (keyof typeof financialReview)[]).map(reason => {
              const stages = databaseErrors.filter(failure => financialReviewReason(failure.message) === reason);
              if (!stages.length) return null;
              return <details key={reason} className="rounded-md border p-3 text-sm">
                <summary className="cursor-pointer font-medium">{financialReview[reason].title}</summary>
                <p className="mt-1 text-muted-foreground">{financialReview[reason].message}</p>
                <div className="mt-2 space-y-2">{stages.map((failure, index) =>
                  <DatabaseErrorDetail key={failure.id ?? index} failure={failure} />)}</div>
              </details>;
            })}
            {databaseErrors.map((failure, index) => financialReviewReason(failure.message) || currentErrors.includes(failure.message ?? "") ? null :
              <DatabaseErrorDetail key={failure.id ?? index} failure={failure} />)}
            {(failures.failures ?? []).map((failure, index) => <div key={failure.job_id ?? index} className="rounded-md border p-3 text-sm"><div className="font-medium">{label(failure.job_type ?? "Database job")} · {label(failure.status)}</div><div className="mt-1 text-destructive">{failure.error_message || "No error message was recorded."}</div><div className="mt-1 text-xs text-muted-foreground">{[failure.error_code, failure.current_table, failure.updated_at ? when(failure.updated_at) : null].filter(Boolean).join(" · ")}</div></div>)}
            {(failures.businessBatches ?? []).map((failure, index) => cases.some(entry => entry.batchId===failure.aggregate_id?.toLowerCase()) ? null : <div key={failure.aggregate_id ?? index} className="rounded-md border p-3 text-sm"><div className="font-medium">Synchronization batch · {failure.entity_type ?? "transaction"}</div><div className="mt-1 text-destructive">{failure.error || "The local transaction has not synchronized."}</div><div className="mt-1 text-xs text-muted-foreground">{[`Attempts ${Number(failure.attempts ?? 0)}`, failure.rows ? `${failure.rows} row(s)` : null, failure.last_attempt_at ? when(failure.last_attempt_at) : null].filter(Boolean).join(" · ")}</div></div>)}
            {!!failures.conflictRows?.length && <details className="space-y-2 rounded-xl border p-3 text-sm">
              <summary className="cursor-pointer font-medium">Recorded conflict details · {failures.conflictRows.length}</summary>
              <p className="text-xs text-muted-foreground">These are the recorded versions. Use the comparisons above to check the current copies.</p>
            {failures.conflictRows.map((conflict,index)=>showClosings && reviewOperator && conflict.entity_type==="shifts" && conflict.entity_id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(conflict.entity_id) ?
              <details key={conflict.conflict_id ?? index} className="rounded-lg border px-3 py-2 text-xs">
                <summary className="cursor-pointer">Shift {conflict.entity_id.slice(0,8)} · {when(conflict.created_at)}</summary>
                <p className="mt-2">{conflict.reason || "The two copies do not agree."}</p>
                <p>This PC {conflict.local_version ?? "—"} · Cloud {conflict.remote_version ?? "—"}</p>
              </details> : <section key={conflict.conflict_id ?? index} className="space-y-2 rounded-xl border p-3 text-sm">
              <h4 className="font-semibold">{subject(conflict.entity_type ?? "record")} · Conflicting records</h4>
              <p>{conflict.reason || "The two copies do not agree."}</p>
              <p className="text-xs text-muted-foreground">{conflict.entity_id} · {when(conflict.created_at)}</p>
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg bg-muted p-2"><dt>Local version</dt><dd>{conflict.local_version ?? "Unavailable"}</dd></div>
                <div className="rounded-lg bg-muted p-2"><dt>Cloud version</dt><dd>{conflict.remote_version ?? "Unavailable"}</dd></div>
              </dl>
              <p className="text-xs text-muted-foreground">Both copies are retained. Check the original record before making a correction. A later version alone does not settle a conflict.</p>
            </section>)}
            </details>}
            {!failureCount && !hasIssues ? <p className="text-sm text-muted-foreground">No database errors recorded.</p> : null}
          </div>
        </DialogContent>
      </Dialog>
        </section>
      </DatabaseHealthCard>
      {message ? <p className={message.pending ? "rounded-md bg-muted p-3 text-xs text-muted-foreground" : "rounded-md bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-400"} role="status">{message.text}</p> : null}
      <details className="rounded-xl border bg-card">
        <summary className="cursor-pointer px-5 py-4 text-sm font-medium">Backup and recovery</summary>
        <CardContent className="space-y-3">
          <Input aria-label="SQL Server backup file" placeholder="C:\\Backups\\POS_LOCAL.bak" value={file} onChange={(event) => setFile(event.target.value)} />
          <p className="text-xs text-muted-foreground">Enter a path that the SQL Server service account can read and write.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || !file.trim() || !state.connected} onClick={() => run("Backup created.", () => shell().database!.backup(file.trim()))}>Create backup</Button>
            <Button variant="destructive" disabled={busy || !file.trim()} onClick={() => run("Backup restored and database revalidated.", () => shell().database!.restore(file.trim()))}>Restore backup</Button>
          </div>
        </CardContent>
      </details>
    </div>
  );
}
