import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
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
import { canonicalStockInstant } from "@/lib/stock-as-of";
import { loadStockHistoryPage, readStockRolloutReadiness, recordStockRolloutOpening } from "@/lib/stock-history-client";
import { stockHistoryExplanation, stockHistoryOpeningCutoff, type StockHistoryPage, type StockHistoryRequest, type StockRolloutOpening, type StockRolloutReadiness } from "@/lib/stock-history-report";
import { stockDateTimeInput, stockEndOfDay } from "@/lib/stock-history-selection";
import { stockHistoryDesktopReader, usesLocalStockHistory } from "@/lib/stock-report-desktop-reader";
import { posTimeZone } from "@/lib/time-zone";
import { currentPlatform, isWindowsShell } from "@/platform-config/features";
import { RELEASE_CHANNEL } from "@/lib/release-channel";
import { ThemedSelect } from "./ThemedSelect";

type Inspection = { request: StockHistoryRequest; running: boolean; report?: StockHistoryPage; error?: string };

function desktopHistoryAvailable() {
  return !isWindowsShell() || (typeof window !== "undefined" && usesLocalStockHistory() &&
    Boolean(stockHistoryDesktopReader()?.stockHistory));
}

function CoverageReadout({ report }: { report: StockHistoryPage }) {
  const level = report.status === "complete" ? "Verified" : report.status === "incomplete" &&
    (report.baselineAt || report.coverage || report.recordedThrough) ? "Partially Verified" : "Unavailable";
  const dateTime = new Intl.DateTimeFormat(undefined, { timeZone: report.timeZone, dateStyle: "medium", timeStyle: "long" });
  const time = (instant: string) => <time dateTime={instant} title={instant}>{dateTime.format(new Date(instant))}</time>;
  const coverage = report.coverage;
  return <div className="space-y-3 rounded-xl border border-border bg-muted/25 p-4" aria-live="polite">
    <div className="flex flex-wrap items-center gap-2"><strong className="text-sm">Coverage at selected cutoff</strong><Badge variant="outline">{level}</Badge></div>
    <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
      <div><dt className="text-xs text-muted-foreground">Selected cutoff</dt><dd>{time(report.cutoff)}</dd></div>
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

function VerificationForm({ branchId, branchName, timeZone, mayRecordOpening }: {
  branchId: string; branchName: string; timeZone: string; mayRecordOpening: boolean;
}) {
  const inputId = useId();
  const today = stockDateTimeInput(new Date(), timeZone).slice(0, 10);
  const useDatabaseClock = RELEASE_CHANNEL === "beta" && currentPlatform() === "web";
  const [date, setDate] = useState(today);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [dateError, setDateError] = useState("");
  const [recording, setRecording] = useState(false);
  const [opening, setOpening] = useState<StockRolloutOpening | null>(null);
  const [openingError, setOpeningError] = useState("");
  const [rolloutReadiness, setRolloutReadiness] = useState<StockRolloutReadiness | null>(null);
  const [rolloutReadinessError, setRolloutReadinessError] = useState("");
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current++; }, []);
  const recordSequence = useRef(0);
  useEffect(() => () => { recordSequence.current++; }, []);

  async function recordOpening() {
    if (!mayRecordOpening || recording) return;
    const attempt = ++recordSequence.current, epoch = sessionEpoch();
    const current = () => recordSequence.current === attempt && sessionEpoch() === epoch;
    setRecording(true); setOpening(null); setOpeningError("");
    try {
      const result = await recordStockRolloutOpening(branchId);
      if (current()) setOpening(result);
    } catch (failure) {
      if (current()) setOpeningError(failure instanceof Error ? failure.message : "The rollout opening could not be recorded.");
    } finally {
      if (current()) setRecording(false);
    }
  }

  async function read(request: StockHistoryRequest) {
    if (!desktopHistoryAvailable()) return;
    const attempt = ++sequence.current, epoch = sessionEpoch();
    const stillCurrent = () => sequence.current === attempt && sessionEpoch() === epoch && desktopHistoryAvailable();
    setInspection({ request, running: true });
    setRolloutReadiness(null);
    setRolloutReadinessError("");
    if (mayRecordOpening) void readStockRolloutReadiness(branchId).then(result => {
      if (stillCurrent()) setRolloutReadiness(result);
    }, failure => {
      if (stillCurrent()) setRolloutReadinessError(failure instanceof Error ? failure.message : "The rollout writer evidence could not be checked.");
    });
    try {
      const report = await loadStockHistoryPage(request);
      if (!stillCurrent()) return;
      const matchesCutoff = request.verificationDate
        ? stockDateTimeInput(new Date(report.cutoff), timeZone).slice(0, 10) === request.verificationDate
        : report.cutoff === request.cutoff;
      if (!sameBranchId(report.branchId, branchId) || report.timeZone !== timeZone || !matchesCutoff)
        throw new Error("The history view returned a different location or cutoff.");
      setInspection({ request, running: false, report });
    } catch {
      if (stillCurrent()) setInspection({ request, running: false, error: "Stock history could not be read for this location and cutoff. Retry verification." });
    }
  }

  function verify() {
    setDateError("");
    const now = new Date(), currentDay = stockDateTimeInput(now, timeZone).slice(0, 10);
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > currentDay) throw new Error();
      const cutoff = date === currentDay ? canonicalStockInstant(now.toISOString()) : stockEndOfDay(date, timeZone).cutoff;
      // The source reports its accepted-ledger coverage on the first page. Only
      // one bounded row is needed to obtain this result and its metadata.
      void read({ branchId, timeZone, cutoff, limit: 1, ...(useDatabaseClock && date === currentDay ? { verificationDate: date } : {}) });
    } catch {
      setDateError("Choose today or an earlier date.");
    }
  }

  const openingCutoff = stockHistoryOpeningCutoff(inspection?.report);
  return <div className="space-y-4">
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); if (!inspection?.running) verify(); }}>
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Verification date · {timeZone}</Label>
        <Input id={inputId} type="date" value={date} max={today} onChange={event => {
          sequence.current++; setInspection(null); setRolloutReadiness(null); setRolloutReadinessError(""); setDateError(""); setDate(event.target.value);
        }} />
      </div>
      <Button type="submit" disabled={!date || inspection?.running}><ClipboardCheck aria-hidden="true" /> Run Verification</Button>
      {inspection?.error && <Button type="button" variant="outline" onClick={() => void read(inspection.request)}>Retry Verification</Button>}
    </form>
    <p className="text-xs text-muted-foreground">{branchName} · Earlier dates use the end of the selected day. Today uses {useDatabaseClock ? "the database time when" : "the time"} the check starts.</p>
    {dateError && <p role="alert" className="text-sm text-destructive">{dateError}</p>}
    {!inspection && <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <Badge variant="outline">Not checked</Badge><span>Run verification to check the selected location and date.</span>
    </div>}
    {inspection?.running && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Checking coverage…</p>}
    {inspection?.error && <p role="alert" className="text-sm text-destructive">{inspection.error}</p>}
    {inspection?.report && <CoverageReadout report={inspection.report} />}
    {openingCutoff && <Button type="button" variant="outline"
      onClick={() => void read({ branchId, timeZone, cutoff: openingCutoff, limit: 1 })}>Verify saved opening time</Button>}
    {mayRecordOpening && rolloutReadinessError && <p role="status" className="text-sm text-muted-foreground">{rolloutReadinessError}</p>}
    {mayRecordOpening && rolloutReadiness && <div className="space-y-1 text-sm text-muted-foreground" role="status">
      {rolloutReadiness.writers > 0 && <p>{rolloutReadiness.confirmed} of {rolloutReadiness.writers} enrolled tills have a current accepted upload check.</p>}
      {rolloutReadiness.reasons.length ? rolloutReadiness.reasons.map(reason => <p key={reason}>{stockHistoryExplanation(reason)}</p>)
        : <p>The current writer checks passed. Activation still needs an exact opening cutoff.</p>}
    </div>}
    {mayRecordOpening && <div className="space-y-2 border-t pt-4">
      <p className="text-sm text-muted-foreground">Save the location’s database quantities at the time of rollout. This does not count physical stock or establish quantities for earlier dates. Run verification to check whether till uploads and later movements are covered.</p>
      <Button type="button" variant="outline" disabled={recording || opening?.status === "recorded" || opening?.status === "already_verified"}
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
          <VerificationForm key={scopeKey} branchId={branchId} branchName={location.name} timeZone={timeZone} mayRecordOpening={mayRecordOpening} />
        </> : <p role="status" className="text-sm text-muted-foreground">No authorized location is available to verify.</p>}
  </section>;
}
