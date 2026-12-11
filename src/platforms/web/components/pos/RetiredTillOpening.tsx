import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { sessionEpoch } from "@/lib/session-epoch";
import {
  armRetiredOpening, authorizeRetiredOpening, publishRetiredOpening, readRetiredOpeningScope, releaseRetiredOpening,
  reviewRetiredOpening, sealRetiredOpening,
} from "@/lib/stocktake-retired-client";
import {
  retiredOpeningReasonSchema, stocktakeQuantitySchema, type RetiredOpeningScope, type StocktakeReview,
} from "@/lib/stocktake-retired-contract";

type Counting = Extract<RetiredOpeningScope, { state: "counting" }>;
type Reviewable = Extract<RetiredOpeningScope, { state: "awaiting_review" }>;
type Work = (task: () => Promise<void>) => void;

function StocktakeTime({ instant, timeZone }: { instant: string; timeZone: string }) {
  return <time dateTime={instant} title={instant}>{new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: "medium", timeStyle: "long" })
    .format(new Date(instant))}</time>;
}

function PhysicalCount({ scope, timeZone, disabled, perform }: {
  scope: Counting; timeZone: string; disabled: boolean; perform: Work;
}) {
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  if (!scope.roster || !scope.rosterHash || !scope.cutoff) return null;
  const { cutoff, rosterHash } = scope;
  const complete = scope.roster.every(({ id }) => stocktakeQuantitySchema.safeParse(quantities[id]).success);
  const entered = scope.roster.filter(({ id }) => stocktakeQuantitySchema.safeParse(quantities[id]).success).length;
  const counts = scope.roster.map(({ id }): [string, string] => [id, quantities[id]]);
  return <form className="space-y-3" onSubmit={event => {
    event.preventDefault();
    if (complete && !disabled) perform(() => sealRetiredOpening(scope.branchId, scope.stocktakeId, cutoff, rosterHash, counts));
  }}>
    <p>Count every listed item and enter 0 where you counted zero. The opening uses the frozen cutoff at{" "}
      <StocktakeTime instant={cutoff} timeZone={timeZone} />.</p>
    <div className="max-h-96 space-y-2 overflow-y-auto" aria-label="Frozen product roster">
      {scope.roster.map(product => <Label key={product.id} className="flex items-center justify-between gap-4">
        <span>{product.name}{product.sku ? <small className="block text-muted-foreground">{product.sku}</small> : null}</span>
        <Input className="w-24" inputMode="numeric" maxLength={38} autoComplete="off" disabled={disabled}
          value={quantities[product.id] ?? ""} onChange={event => {
            const value = event.target.value;
            if (/^\d*$/.test(value)) setQuantities(previous => ({ ...previous, [product.id]: value }));
          }} />
      </Label>)}
    </div>
    <p aria-live="polite">{entered.toLocaleString()} of {counts.length.toLocaleString()} quantities entered</p>
    <Button type="submit" size="sm" disabled={!complete || disabled}>Seal count for review</Button>
  </form>;
}

function IndependentReview({ scope, timeZone, disabled, perform, onAccepted, onRelease }: {
  scope: Reviewable; timeZone: string; disabled: boolean; perform: Work; onAccepted: () => void; onRelease: () => void;
}) {
  const [review, setReview] = useState<StocktakeReview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const confirmationId = useId();
  if (!review) return <Button type="button" size="sm" disabled={disabled} onClick={() => perform(async () => {
    setReview(await reviewRetiredOpening(scope.branchId, scope.stocktakeId));
  })}>Read sealed count</Button>;
  return <div className="space-y-3">
    <p>Review the sealed quantities, the cutoff at <StocktakeTime instant={review.cutoff} timeZone={timeZone} /> and the held registrations above. Publishing records these quantities as the opening balance. Stock on hand stays the same.</p>
    <div className="max-h-96 overflow-y-auto">
      <table className="w-full text-left">
        <thead><tr><th scope="col">Product</th><th scope="col" className="text-right">Counted quantity</th></tr></thead>
        <tbody>{review.roster.map((product, index) => <tr key={product.id}>
          <th scope="row" className="py-1 font-normal">{product.name}{product.sku ? <small className="block text-muted-foreground">{product.sku}</small> : null}</th>
          <td className="text-right tabular-nums">{review.physicalCounts[index]?.[1]}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <Label htmlFor={confirmationId} className="flex items-start gap-2">
      <Switch id={confirmationId} checked={confirmed} disabled={disabled} onCheckedChange={setConfirmed} />
      I independently reviewed this count and the hold for the retired registrations.
    </Label>
    <Button type="button" size="sm" disabled={!confirmed || disabled} onClick={() => perform(async () => {
      const result = await publishRetiredOpening(scope.branchId, scope.stocktakeId, review.cutoff, review.evidenceHash, scope.retiredApprovalHash);
      onAccepted();
      if (result.released) onRelease();
    })}>Publish verified opening</Button>
  </div>;
}

export function RetiredTillOpening({ branchId, timeZone, windowsTill, showMissingEvidence, localOpeningAbsent, onAccepted, onAuditedStatus }: {
  branchId: string; timeZone: string; windowsTill: boolean; showMissingEvidence: boolean; localOpeningAbsent: boolean;
  onAccepted: () => void; onAuditedStatus: (active: boolean) => void;
}) {
  const title = useId(), reasonId = useId();
  const [scope, setScope] = useState<RetiredOpeningScope | null>(null);
  const [reason, setReason] = useState("");
  const [statusVerified, setStatusVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [error, setError] = useState("");
  const [clearedFence, setClearedFence] = useState(false);
  const operation = useRef(false);
  const generation = useRef(0);
  const view = useRef<AbortController | null>(null);
  const pendingAttempt = useRef<{ previousId: string | null; id: string } | null>(null);
  const acceptedId = useRef<string | null>(null);
  const read = useCallback(async (signal = view.current?.signal) => {
    const version = ++generation.current, epoch = sessionEpoch();
    const current = () => !signal?.aborted && version === generation.current && epoch === sessionEpoch();
    try {
      const state = await readRetiredOpeningScope(branchId, signal);
      if (!current()) return;
      setScope(state);
      setStatusVerified(true);
      onAuditedStatus(state.state !== "not_available");
      if (state.state === "already_verified" && acceptedId.current !== state.baselineId) {
        acceptedId.current = state.baselineId;
        onAccepted();
      }
    } catch {
      if (current()) setStatusVerified(false);
    }
  }, [branchId, onAccepted, onAuditedStatus]);

  useEffect(() => {
    const request = new AbortController();
    view.current = request;
    const onConnect = () => {
      setOnline(true);
      if (!operation.current) void read(request.signal);
    };
    const onDisconnect = () => { setOnline(false); generation.current++; setStatusVerified(false); };
    if (navigator.onLine) void read(request.signal);
    window.addEventListener("online", onConnect);
    window.addEventListener("offline", onDisconnect);
    return () => {
      request.abort();
      window.removeEventListener("online", onConnect);
      window.removeEventListener("offline", onDisconnect);
    };
  }, [read]);

  function perform(action: () => Promise<void>) {
    if (operation.current || !navigator.onLine) return;
    const epoch = sessionEpoch(), signal = view.current?.signal;
    const current = () => !signal?.aborted && epoch === sessionEpoch();
    operation.current = true;
    setBusy(true);
    setError("");
    void action().catch(failure => {
      if (current()) setError(failure instanceof Error && failure.name !== "ZodError" ? failure.message
        : "The action could not be confirmed. Check the same stocktake status before continuing.");
    }).finally(async () => {
      if (current() && navigator.onLine) await read();
      operation.current = false;
      if (current()) setBusy(false);
    });
  }

  if ((!scope || scope.state === "not_available") && !showMissingEvidence && !error) return null;
  const canAct = windowsTill && online && statusVerified && !busy;
  return <section className="space-y-3 rounded-xl border p-4 text-sm" aria-labelledby={title} aria-busy={busy}>
    <h3 id={title} className="font-semibold">Opening stocktake</h3>
    {!statusVerified && <p role="status">{online
      ? "Opening stocktake status is unconfirmed. Check again before starting or continuing a count."
      : "Reconnect to check the opening stocktake. The till and Web use the same saved opening."}</p>}
    {scope?.state === "not_available" && <p role="status">This location has no approved physical opening workflow on this connection.</p>}
    {scope?.state === "already_verified" && <p role="status">Verified opening at{" "}
      <StocktakeTime instant={scope.cutoff} timeZone={timeZone} />. Stock History uses the evidence available for each date.</p>}
    {scope && scope.retiredTerminalIds.length > 0 && <>
      <p>Final upload proof is missing for these retired till registrations. Their old uploads stay held for separate review.</p>
      <ul className="list-inside list-disc break-all text-muted-foreground">
        {scope.retiredTerminalIds.map(id => <li key={id}>{id}</li>)}
      </ul>
    </>}
    {scope && ["needs_review", "draining", "counting", "awaiting_review"].includes(scope.state) && !windowsTill &&
      <p>On the approved Windows till, an Administrator counts all products including zeros. A different Administrator signs in on that till to review the same sealed count.</p>}
    {(scope?.state === "needs_review" || (scope?.state === "lease_ended" && scope.canRestart)) && windowsTill && <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      if (!canAct || !localOpeningAbsent || !retiredOpeningReasonSchema.safeParse(reason).success) return;
      const previousId = scope.state === "lease_ended" ? scope.stocktakeId : null;
      if (!pendingAttempt.current || pendingAttempt.current.previousId !== previousId)
        pendingAttempt.current = { previousId, id: crypto.randomUUID() };
      const attempt = pendingAttempt.current.id;
      perform(async () => {
        const result = await authorizeRetiredOpening(branchId, attempt, scope.retiredTerminalIds, reason);
        if ("state" in result) onAccepted();
      });
    }}>
      <p>Use the approved pause for this branch. Record why the final upload evidence could not be recovered before starting the physical count.</p>
      {!localOpeningAbsent && <p role="status">Check coverage for today to confirm this till has no recorded opening before starting.</p>}
      <Label htmlFor={reasonId}>Retired till evidence review</Label>
      <Input id={reasonId} value={reason} maxLength={500} onChange={event => setReason(event.target.value)} disabled={!canAct} />
      <Button type="submit" size="sm" disabled={!canAct || !localOpeningAbsent || !retiredOpeningReasonSchema.safeParse(reason).success}>
        {scope.state === "lease_ended" ? "Start a new approved stocktake" : "Start physical stocktake"}
      </Button>
    </form>}
    {scope && "leaseExpiresAt" in scope && <p>Approved pause ends at <StocktakeTime instant={scope.leaseExpiresAt} timeZone={timeZone} />.</p>}
    {scope && "retiredReason" in scope && <p>Retired till review reason · {scope.retiredReason}</p>}
    {scope?.state === "draining" && <>
      <p role="status">Waiting for the approved till to pause writes and confirm its final uploads.</p>
      {windowsTill && scope.canCount && <Button type="button" size="sm" disabled={!canAct}
        onClick={() => perform(() => armRetiredOpening(branchId, scope.stocktakeId))}>Confirm uploads and open the count</Button>}
    </>}
    {scope?.state === "counting" && (windowsTill && scope.canCount
      ? <PhysicalCount key={scope.stocktakeId} scope={scope} timeZone={timeZone} disabled={!canAct} perform={perform} />
      : <p role="status">The original Administrator is completing the physical count.</p>)}
    {scope?.state === "awaiting_review" && (windowsTill && scope.canReview
      ? <IndependentReview key={scope.stocktakeId} scope={scope} timeZone={timeZone} disabled={!canAct} perform={perform} onAccepted={onAccepted} onRelease={() => setClearedFence(true)} />
      : <p role="status">The count is sealed. A different authorized Administrator must sign in on the approved Windows till and review it before the pause ends.</p>)}
    {scope?.state === "window_closed" && <p role="status">A new physical opening requires an active approved pause. The retired uploads remain held.</p>}
    {scope?.state === "lease_ended" && <p role="status">The pause ended before publication. Any saved count and held uploads remain available for review.
      {scope.canRestart ? " A new approved pause is available." : " A new approved pause is required before recounting."}</p>}
    {scope?.state === "already_verified" && windowsTill && scope.stocktakeId && scope.fenceGeneration &&
      !clearedFence && <Button type="button" size="sm" variant="outline" disabled={!canAct} onClick={() => {
        const { stocktakeId, fenceGeneration } = scope;
        if (stocktakeId && fenceGeneration) perform(async () => {
          await releaseRetiredOpening(branchId, stocktakeId, fenceGeneration);
          setClearedFence(true);
        });
      }}>Confirm till pause release</Button>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {scope?.state !== "not_available" && <Button type="button" size="sm" variant="outline" disabled={busy || !online} onClick={() => perform(async () => {})}>
      Check stocktake status
    </Button>}
  </section>;
}
