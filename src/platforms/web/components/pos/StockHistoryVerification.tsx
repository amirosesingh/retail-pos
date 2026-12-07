import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "@tanstack/react-router";
import { ClipboardCheck, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { effectiveDatabaseMode, preferredDatabaseMode, subscribeDatabaseMode } from "@/core/local-db/db-mode";
import { stockDisplayLocations } from "@/lib/all-shops-stock";
import { canonicalBranchId, sameBranchId } from "@/lib/branch-id";
import { isManagementDevice } from "@/lib/management-device";
import { useManagementInventory } from "@/lib/management-inventory-client";
import { useAuth } from "@/lib/pos-auth";
import { usePos } from "@/lib/pos-store";
import { sessionEpoch } from "@/lib/session-epoch";
import { canonicalStockInstant, stockInstantFromTicks } from "@/lib/stock-as-of";
import { enrollExistingStockShop, loadStockHistoryPage, readStockRolloutReadiness, recordStockRolloutOpening } from "@/lib/stock-history-client";
import { stockHistoryExplanation, stockHistoryVerificationCandidates, type StockHistoryPage, type StockHistoryRequest, type StockRolloutEnrollment, type StockRolloutOpening, type StockRolloutReadiness } from "@/lib/stock-history-report";
import { stockDateTimeInput, stockEndOfDay } from "@/lib/stock-history-selection";
import { stockHistoryDesktopReader, usesLocalStockHistory } from "@/lib/stock-report-desktop-reader";
import { subscribeSyncState, syncState } from "@/lib/sync-status";
import { posTimeZone } from "@/lib/time-zone";
import { currentPlatform, isWindowsShell } from "@/platform-config/features";
import { RELEASE_CHANNEL } from "@/lib/release-channel";
import { ThemedSelect } from "./ThemedSelect";
import { RetiredTillOpening } from "./RetiredTillOpening";

type Inspection = { running: boolean; report?: StockHistoryPage; verifiedCutoff?: string; error?: string };
const WEB_VERIFICATION_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 240_000];

function verificationCutoff(date: string, timeZone: string, now = new Date()): string {
  const currentDay = stockDateTimeInput(now, timeZone).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > currentDay) throw new Error("Choose today or an earlier date.");
  return date === currentDay ? canonicalStockInstant(now.toISOString()) : stockEndOfDay(date, timeZone).cutoff;
}

function desktopHistoryAvailable() {
  return !isWindowsShell() || (typeof window !== "undefined" && usesLocalStockHistory() &&
    Boolean(stockHistoryDesktopReader()?.stockHistory));
}

function CoverageReadout({ report, verifiedCutoff }: { report: StockHistoryPage; verifiedCutoff?: string }) {
  const level = report.status === "complete" ? "Verified" : report.status === "incomplete" ? "Waiting for verification" : "Unavailable";
  const dateTime = new Intl.DateTimeFormat(undefined, { timeZone: report.timeZone, dateStyle: "medium", timeStyle: "long" });
  const time = (instant: string) => <time dateTime={instant} title={instant}>{dateTime.format(new Date(instant))}</time>;
  const coverage = report.coverage;
  return <div className="space-y-3 rounded-xl border border-border bg-muted/25 p-4" aria-live="polite">
    <div className="flex flex-wrap items-center gap-2"><strong className="text-sm">Coverage at selected cutoff</strong><Badge variant="outline">{level}</Badge></div>
    <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
      <div><dt className="text-xs text-muted-foreground">Selected cutoff</dt><dd>{time(report.cutoff)}</dd></div>
      {verifiedCutoff && <div><dt className="text-xs text-muted-foreground">Earlier verified cutoff</dt><dd>{time(verifiedCutoff)}</dd></div>}
      {report.baselineAt && <div><dt className="text-xs text-muted-foreground">Opening balance recorded at</dt><dd>{time(report.baselineAt)}</dd></div>}
      {report.readAt && <div><dt className="text-xs text-muted-foreground">Last verification read</dt><dd>{time(report.readAt)}</dd></div>}
      {report.recordedThrough && <div><dt className="text-xs text-muted-foreground">Accepted records available through</dt><dd>{time(report.recordedThrough)}</dd></div>}
      {report.pendingCount && <div><dt className="text-xs text-muted-foreground">Pending stock events reported by the reader</dt><dd>{report.pendingCount}</dd></div>}
      {coverage && <>
        <div><dt className="text-xs text-muted-foreground">Accepted movement records</dt><dd>{coverage.acceptedLedger === "complete" ? "Complete" : "Incomplete"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Location writer coverage</dt><dd>{coverage.writers === "confirmed" ? "Confirmed" : coverage.writers === "pending" ? "Pending uploads" : "Unknown"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Movement timestamps</dt><dd>{coverage.timeGrade === "recorded" ? "Ledger recording time" : coverage.timeGrade === "author_entered" ? "Original transaction time" : "Mixed sources"}</dd></div>
      </>}
    </dl>
    {report.reasons.length > 0 && <ul className="list-inside list-disc space-y-1 text-sm text-muted-foreground">
      {report.reasons.map(reason => <li key={reason}>{reason === "NO_VERIFIED_OPENING" ? "A verified opening balance is unavailable for this location." : stockHistoryExplanation(reason)}</li>)}
    </ul>}
    {report.sourceRevision && <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">Source revision</summary><p className="mt-1 break-all font-mono">{report.sourceRevision}</p>
    </details>}
  </div>;
}

function VerificationForm({ branchId, branchName, timeZone, mayRecordOpening, mayReadStocktake, windowsTill }: {
  branchId: string; branchName: string; timeZone: string; mayRecordOpening: boolean; mayReadStocktake: boolean; windowsTill: boolean;
}) {
  const inputId = useId();
  const now = new Date();
  const today = stockDateTimeInput(now, timeZone).slice(0, 10);
  const [selection, setSelection] = useState(() => ({ date: today, cutoff: verificationCutoff(today, timeZone, now), sampleCurrent: true }));
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [dateError, setDateError] = useState("");
  const [recording, setRecording] = useState(false);
  const [opening, setOpening] = useState<StockRolloutOpening | null>(null);
  const [openingError, setOpeningError] = useState("");
  const [enrolling, setEnrolling] = useState(false);
  const [enrollment, setEnrollment] = useState<StockRolloutEnrollment | null>(null);
  const [enrollmentError, setEnrollmentError] = useState("");
  const [rolloutReadiness, setRolloutReadiness] = useState<StockRolloutReadiness | null>(null);
  const [rolloutReadinessError, setRolloutReadinessError] = useState("");
  const [auditedStocktake, setAuditedStocktake] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const web = currentPlatform() === "web";
  const lastSyncAt = useSyncExternalStore(subscribeSyncState, () => syncState().lastSyncAt, () => null);
  const sequence = useRef(0);
  const recordSequence = useRef(0);
  const hostedCutoff = useRef<string | null>(null);
  const automaticRetries = useRef(0);
  useEffect(() => () => { recordSequence.current++; }, []);

  const restartVerification = useCallback(() => {
    automaticRetries.current = 0;
    setRefresh(attempt => attempt + 1);
  }, []);

  async function enrollTill() {
    if (!mayRecordOpening || enrolling || recording) return;
    const attempt = ++recordSequence.current, epoch = sessionEpoch();
    const current = () => recordSequence.current === attempt && sessionEpoch() === epoch;
    setEnrolling(true); setEnrollment(null); setEnrollmentError("");
    try {
      const result = await enrollExistingStockShop(branchId);
      if (current()) {
        setEnrollment(result);
        if (result.status === "enrolled") restartVerification();
      }
    } catch (failure) {
      if (current()) setEnrollmentError(failure instanceof Error ? failure.message : "The till could not be enrolled.");
    } finally {
      if (current()) setEnrolling(false);
    }
  }

  async function recordOpening() {
    if (!mayRecordOpening || enrolling || recording) return;
    const attempt = ++recordSequence.current, epoch = sessionEpoch();
    const current = () => recordSequence.current === attempt && sessionEpoch() === epoch;
    setRecording(true); setOpening(null); setOpeningError("");
    try {
      const result = await recordStockRolloutOpening(branchId);
      if (current()) {
        setOpening(result);
        if (result.status !== "waiting") restartVerification();
      }
    } catch (failure) {
      if (current()) setOpeningError(failure instanceof Error ? failure.message : "The rollout opening could not be recorded.");
    } finally {
      if (current()) setRecording(false);
    }
  }

  const read = useCallback(async (request: StockHistoryRequest, signal: AbortSignal) => {
    if (!desktopHistoryAvailable()) return;
    const attempt = ++sequence.current, epoch = sessionEpoch();
    const stillCurrent = () => !signal.aborted && sequence.current === attempt && sessionEpoch() === epoch && desktopHistoryAvailable();
    setInspection(previous => previous?.report?.cutoff === request.cutoff
      ? { ...previous, running: true } : { running: true });
    setRolloutReadiness(null);
    setRolloutReadinessError("");
    if (mayRecordOpening) void readStockRolloutReadiness(branchId).then(result => {
      if (stillCurrent()) setRolloutReadiness(result);
    }, failure => {
      if (stillCurrent()) setRolloutReadinessError(failure instanceof Error ? failure.message : "The rollout writer evidence could not be checked.");
    });
    const { verificationDate, ...fixedRequest } = request;
    async function readCutoff(cutoff: string, businessDate?: string) {
      const report = await loadStockHistoryPage({ ...fixedRequest, cutoff, ...(businessDate ? { verificationDate: businessDate } : {}) });
      const requestedTimeMatches = businessDate
        ? stockDateTimeInput(new Date(report.cutoff), timeZone).slice(0, 10) === businessDate
        : report.cutoff === cutoff;
      if (!sameBranchId(report.branchId, branchId) || report.timeZone !== timeZone || !requestedTimeMatches)
        throw new Error("The history view returned a different location or cutoff.");
      return report;
    }
    try {
      const report = await readCutoff(request.cutoff, verificationDate);
      if (!stillCurrent()) return;
      if (verificationDate && !report.reasons.includes("SCHEMA_NOT_INSTALLED") && !report.reasons.includes("FUTURE_CUTOFF")) {
        hostedCutoff.current = report.cutoff;
      }
      let verifiedCutoff: string | undefined;
      for (const cutoff of stockHistoryVerificationCandidates(report)) {
        const earlier = await readCutoff(cutoff).catch(() => null);
        if (!stillCurrent()) return;
        if (earlier?.status === "complete" && earlier.baselineAt === report.baselineAt) {
          verifiedCutoff = earlier.cutoff;
          break;
        }
      }
      setInspection({ running: false, report, verifiedCutoff });
    } catch {
      if (stillCurrent()) setInspection({ running: false, error: "Stock history could not be read for this location and cutoff. Check again." });
    }
  }, [branchId, mayRecordOpening, timeZone]);

  function selectDate(date: string) {
    sequence.current++;
    hostedCutoff.current = null;
    automaticRetries.current = 0;
    setInspection(null); setRolloutReadiness(null); setRolloutReadinessError(""); setDateError("");
    try {
      const selectedAt = new Date();
      setSelection({ date, cutoff: date ? verificationCutoff(date, timeZone, selectedAt) : "",
        sampleCurrent: date === stockDateTimeInput(selectedAt, timeZone).slice(0, 10) });
    } catch {
      setSelection({ date, cutoff: "", sampleCurrent: false });
      setDateError("Choose today or an earlier date.");
    }
  }

  const { date, cutoff, sampleCurrent } = selection;
  const rolloutOpening = rolloutReadiness?.opening;
  const automation = rolloutReadiness?.automation;
  const localInstant = (value: string) => new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: "medium", timeStyle: "long" }).format(new Date(value));
  const retiredHandoverPending = rolloutReadiness?.reasons.includes("ROLLOUT_RETIRED_WRITERS_UNCONFIRMED") ||
    (enrollment?.status === "waiting" && enrollment.reasons.includes("ROLLOUT_RETIRED_WRITERS_UNCONFIRMED"));
  const checksCurrentTime = !web && date === today;
  const localOpeningAbsent = checksCurrentTime && !inspection?.running && !inspection?.report?.baselineAt &&
    inspection?.report?.reasons.includes("NO_VERIFIED_OPENING") === true;
  const useDatabaseClock = RELEASE_CHANNEL === "beta" && web;
  const samplesHostedTime = useDatabaseClock && sampleCurrent;
  useEffect(() => {
    if (!cutoff) return;
    // Batch reconnect and sync notifications and defer until the date input settles.
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const requestedCutoff = checksCurrentTime ? canonicalStockInstant(new Date().toISOString()) : hostedCutoff.current ?? cutoff;
      const verificationDate = samplesHostedTime && !hostedCutoff.current ? date : undefined;
      void read({ branchId, timeZone, cutoff: requestedCutoff, limit: 1, verifiedOnly: true, verificationDate }, controller.signal);
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [branchId, checksCurrentTime, cutoff, date, lastSyncAt, read, refresh, samplesHostedTime, timeZone]);

  useEffect(() => {
    const onOnline = () => {
      if (!web || document.visibilityState === "visible") restartVerification();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [restartVerification, web]);

  useEffect(() => {
    if (!web || inspection?.running || inspection?.report?.status !== "incomplete") return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      const delay = WEB_VERIFICATION_RETRY_DELAYS_MS[automaticRetries.current];
      if (delay !== undefined && document.visibilityState === "visible" && navigator.onLine) {
        timer = window.setTimeout(() => {
          automaticRetries.current++;
          setRefresh(attempt => attempt + 1);
        }, delay);
      }
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("offline", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("offline", schedule);
    };
  }, [inspection, web]);

  return <div className="space-y-4">
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      if (cutoff && !inspection?.running) {
        selectDate(date);
        restartVerification();
      }
    }}>
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Verification date · {timeZone}</Label>
        <Input id={inputId} type="date" value={date} max={today} onChange={event => selectDate(event.target.value)} />
      </div>
      <Button type="submit" disabled={!cutoff || inspection?.running}><ClipboardCheck aria-hidden="true" /> Check again</Button>
    </form>
    <p className="text-xs text-muted-foreground">{branchName} · Earlier dates use the end of the selected day. Today uses {useDatabaseClock ? "the database time when" : "the time"} the check starts.</p>
    {dateError && <p role="alert" className="text-sm text-destructive">{dateError}</p>}
    {(!inspection && date && !dateError || inspection?.running) && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Checking coverage…</p>}
    {inspection?.error && <p role="alert" className="text-sm text-destructive">{inspection.error}</p>}
    {inspection?.report && <CoverageReadout report={inspection.report} verifiedCutoff={inspection.verifiedCutoff} />}
    {rolloutReadiness?.automationUnavailable && <p role="status" className="text-sm text-muted-foreground">The last background check is temporarily unavailable.</p>}
    {automation && <div className="space-y-1 text-sm text-muted-foreground" role="status">
      <p>Last background check <time dateTime={automation.checkedAt}>{localInstant(automation.checkedAt)}</time></p>
      {automation.openingAt && automation.openingGrade === "recorded" &&
        <p>Database opening recorded at <time dateTime={automation.openingAt}>{localInstant(automation.openingAt)}</time></p>}
      {automation.lastVerifiedThroughTicks && <p>Last verified through {localInstant(stockInstantFromTicks(BigInt(automation.lastVerifiedThroughTicks)))}</p>}
      {automation.verifiedAcceptedThroughTicks ? <p>Verified by database acceptance time through {localInstant(stockInstantFromTicks(BigInt(automation.verifiedAcceptedThroughTicks)))}</p>
        : automation.acceptedThroughTicks && <p>Accepted records through {localInstant(stockInstantFromTicks(BigInt(automation.acceptedThroughTicks)))}</p>}
      {automation.reasons.filter(reason => reason !== "NO_VERIFIED_OPENING" || !automation.openingAt)
        .map(reason => <p key={reason}>{stockHistoryExplanation(reason)}</p>)}
    </div>}
    {mayRecordOpening && !auditedStocktake && rolloutReadinessError && <p role="status" className="text-sm text-muted-foreground">{rolloutReadinessError}</p>}
    {mayRecordOpening && !auditedStocktake && rolloutReadiness && <div className="space-y-1 text-sm text-muted-foreground" role="status">
      {rolloutOpening?.state === "verified" ? <p>
        {rolloutOpening.kind === "database_reconciled" ? "Verified database-reconciled opening" : "Verified opening"} at{" "}
        <time dateTime={rolloutOpening.cutoff}>{new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: "medium", timeStyle: "long" })
          .format(new Date(rolloutOpening.cutoff))}</time>.
      </p> : <>
        {!rolloutOpening && rolloutReadiness.writers > 0 && <p>{rolloutReadiness.confirmed} of {rolloutReadiness.writers} enrolled tills have a current accepted upload check.</p>}
        {rolloutOpening?.state === "draining" ? <p>The tills are confirming their final uploads for the one-time opening.</p>
          : rolloutOpening?.state === "needs_reconciliation" ? <p>The Windows till and online inventory had different quantities at the opening cutoff. Let the till sync, then review the quantities before scheduling another opening attempt.</p>
          : rolloutReadiness.reasons.length ? rolloutReadiness.reasons.map(reason => <p key={reason}>{stockHistoryExplanation(reason)}</p>)
            : <p>The current writer checks passed. The registered till can publish the opening automatically during an approved rollout window.</p>}
      </>}
    </div>}
    {mayReadStocktake && <RetiredTillOpening branchId={branchId} timeZone={timeZone} windowsTill={windowsTill}
      showMissingEvidence={Boolean(retiredHandoverPending)} localOpeningAbsent={localOpeningAbsent}
      onAccepted={restartVerification} onAuditedStatus={setAuditedStocktake} />}
    {mayRecordOpening && !auditedStocktake && !rolloutOpening && !retiredHandoverPending && <div className="space-y-2 border-t pt-4">
      {(enrolling || rolloutReadiness?.reasons.includes("ROLLOUT_SCOPE_UNCONFIRMED")) && enrollment?.status !== "enrolled" &&
        <Button type="button" variant="outline" disabled={enrolling || recording} onClick={() => void enrollTill()}>
          {enrolling ? "Enrolling till…" : "Enroll existing till"}
        </Button>}
      {enrollmentError && <p role="alert" className="text-sm text-destructive">{enrollmentError}</p>}
      {enrollment && <p role="status" className="text-sm text-muted-foreground">
        {enrollment.status === "enrolled" ? "Till enrolled. Verification can finish during the approved rollout window after the till confirms its uploads."
          : enrollment.reasons.map(stockHistoryExplanation).join(" ")}
      </p>}
      <p className="text-sm text-muted-foreground">The approved rollout saves the location’s existing quantities once at the verified cutoff. Later stock movements build on that opening.</p>
      <Button type="button" variant="outline" disabled={!rolloutReadiness || enrolling || recording || Boolean(automation?.openingAt) || opening?.status === "recorded" || opening?.status === "already_verified"}
        onClick={() => void recordOpening()}>{recording ? "Recording opening…" : "Record rollout opening"}</Button>
      {openingError && <p role="alert" className="text-sm text-destructive">{openingError}</p>}
      {opening && <p role="status" className="text-sm text-muted-foreground">
        {opening.status === "waiting" ? opening.reasons.map(stockHistoryExplanation).join(" ")
          : opening.status === "already_verified" ? "This location already has a verified opening."
            : <>Recorded {opening.productCount.toLocaleString()} products at <time dateTime={opening.cutoff}>
              {new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: "medium", timeStyle: "long" }).format(new Date(opening.cutoff))}
            </time>. Writer coverage is still unconfirmed.</>}
      </p>}
    </div>}
  </div>;
}

export function StockHistoryVerification() {
  const { can, canSwitchStores, isAdmin, authUserId, appUser, terminalUser, user, terminalStoreId } = useAuth();
  const { currentStore, stores } = usePos();
  const mode = useSyncExternalStore(subscribeDatabaseMode, effectiveDatabaseMode, preferredDatabaseMode);
  const timeZone = posTimeZone() || "Asia/Brunei";
  const heading = useId();
  const [selection, setSelection] = useState<{ scope: string; branchId: string } | null>(null);
  const [directoryAttempt, setDirectoryAttempt] = useState(0);
  const bound = canonicalBranchId(terminalStoreId || user?.storeId);
  const allowed = can("can_manage_sync_backup") && can("can_view_inventory");
  const management = isWindowsShell() && isManagementDevice();
  const readerReady = desktopHistoryAvailable();
  const identity = JSON.stringify([currentStore.id, bound, canSwitchStores, isAdmin, timeZone, mode, allowed, management, sessionEpoch(),
    authUserId, appUser?.id, terminalUser?.cashierId, user?.staffId]);
  const directory = useManagementInventory(allowed && management && readerReady ? { kind: "locations" } : null,
    JSON.stringify([identity, directoryAttempt]));
  if (!allowed) return null;

  const locations = management ? (directory?.ok ? directory.locations.filter(store => !bound || sameBranchId(store.id, bound)) : [])
    : stockDisplayLocations(stores.length ? stores : [currentStore], {
      terminalStoreId, userStoreId: user?.storeId, currentStoreId: currentStore.id, canSwitchStores,
    });
  const location = (selection?.scope === identity && locations.find(store => sameBranchId(store.id, selection.branchId))) ||
    locations.find(store => sameBranchId(store.id, currentStore.id)) || locations[0];
  const branchId = canonicalBranchId(location?.id);
  const mayRecordOpening = RELEASE_CHANNEL === "beta" && currentPlatform() === "web" && isAdmin && Boolean(authUserId);
  const windowsTill = RELEASE_CHANNEL === "beta" && isAdmin && isWindowsShell() && !management && readerReady && Boolean(bound) &&
    sameBranchId(bound, branchId) && Boolean(authUserId || terminalUser?.cashierId || user?.staffId);
  const scopeKey = JSON.stringify([identity, branchId]);
  return <section id="stock-history-verification" className="mt-4 space-y-4 rounded-2xl border border-border/70 bg-card p-4 sm:p-5" aria-labelledby={heading}>
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 id={heading} className="text-lg font-semibold">Stock History Verification</h2>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">Check the recorded inventory coverage for a location and date. Physical stock counts are assessed separately.</p></div>
      <Button asChild variant="outline" size="sm"><Link to="/reports/inventory">Open Stock Report</Link></Button>
    </header>
    {!readerReady ? <p role="status" className="text-sm text-muted-foreground">Verification on Electron requires the authorized local SQL Server stock-history reader.</p>
      : management && !directory ? <p role="status" className="text-sm text-muted-foreground">Checking authorized local inventory locations…</p>
        : directory?.ok === false ? <p role="status" className="text-sm text-muted-foreground">{directory.error}{" "}
          <Button type="button" size="sm" variant="link" onClick={() => setDirectoryAttempt(attempt => attempt + 1)}>Retry locations</Button>
        </p> : branchId && location ? <>
          {locations.length > 1 && <Label className="block max-w-sm space-y-1.5"><span>Verification location</span>
            <ThemedSelect ariaLabel="Verification location" value={location.id}
              options={locations.map(store => ({ value: store.id, label: store.name }))}
              onChange={id => setSelection({ scope: identity, branchId: id })} />
          </Label>}
          <VerificationForm key={scopeKey} branchId={branchId} branchName={location.name} timeZone={timeZone} mayRecordOpening={mayRecordOpening}
            mayReadStocktake={mayRecordOpening || windowsTill} windowsTill={windowsTill} />
        </> : <p role="status" className="text-sm text-muted-foreground">No authorized location is available to verify.</p>}
  </section>;
}
