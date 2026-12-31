import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { CountReview } from "@/platforms/web/components/pos/TransferCountReview";
import { hideDispatch, physicalQuantity } from "@/lib/stock-register";
import "@/platforms/web/components/pos/inventory-operations.css";
import { TransferLoadError } from "@/platforms/web/components/pos/TransferWorkspace";
import { sameBranchId } from "@/lib/branch-id";
/**
 * Receiving workspace — the physical count that puts stock on the shelf.
 *
 * Nothing here is pre-filled from the sender's figures: the counter types
 * what is actually in the box. The server records differences for review.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { reconcileReceivingCounts } from "@/lib/receiving-counts";
import { recordId } from "@/lib/sale-identity";
import { readCount, type CountReceipt, type DeliveryLabel } from "@/lib/transfer-count";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Fact,
  NotFoundNote,
  Panel,
  WorkspaceHeader,
  useTransferRecord,
  when,
} from "@/platforms/web/components/pos/TransferWorkspace";
import { StatusHistoryList } from "@/platforms/web/components/pos/StatusHistoryDialog";
import { usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { TRANSFER_STATUS_LABELS } from "@/core/types/pos-types";
import { branchDisplayName } from "@/lib/human-readable";
import { exactCodeMatch } from "@/lib/product-search";

export const Route = createFileRoute("/receiving/$id")({
  head: () => ({
    meta: [
      { title: "Receive stock — Retail" },
      {
        name: "description",
        content:
          "Count an arrived transfer in line by line, record any discrepancy and post the stock to this branch.",
      },
      { property: "og:title", content: "Receive stock — Retail" },
      {
        property: "og:description",
        content: "Physically verify an arrived stock transfer before it hits the shelf.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ReceivingWorkspace,
});

function ReceivingWorkspace() {
  const { id } = Route.useParams();
  const { state, stores, currentStore, receiveTransfer, verifyTransfer } = usePos();
  const { can, user, terminalStoreId } = useAuth();
  const context = JSON.stringify([id, user?.staffId, terminalStoreId, currentStore.id]);
  const [confirmation, setConfirmation] = useState<{ context:string; proof:CountReceipt }>();
  const submitted = confirmation?.context === context ? confirmation.proof : undefined;
  const { transfer, live, loading, error: loadError, retry } = useTransferRecord(id);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const countDelivery = useRef<string | null>(null);
  const [reason, setReason] = useState("");
  const [scan, setScan] = useState("");
  const [busy, setBusy] = useState(false);

  const [labels, setLabels] = useState<{ context:string; rows:DeliveryLabel[] }>();
  const [attempt, retryLabels] = useState(0);
  const [labelFailure, setLabelFailure] = useState("");
  const known = useMemo(() => new Map(state.products.map(p => [p.id,p])), [state.products]);
  const missingLabels = !!transfer && (transfer.status === "received" || transfer.status === "dispatched") &&
    sameBranchId(transfer.toStoreId,currentStore.id) && can("can_receive_transfer") &&
    transfer.items.some(item => !known.get(item.productId)?.name);
  const deliveryLabels = useMemo(() => new Map((labels?.context === context ? labels.rows : []).map(label => [label.id,label])), [labels,context]);
  useEffect(() => {
    if (!missingLabels || submitted) return;
    let active = true;
    setLabelFailure("");
    readCount({action:"labels",id:recordId(id)}).then(rows => {
      if (active) setLabels({context,rows});
    }).catch(() => { if (active) setLabelFailure(context); });
    return () => { active=false; };
  },[id,context,missingLabels,submitted,attempt]);

  /** Scanner wedge: an exact code on the note bumps that line's count by one. */
  function countByScan(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const code = scan.trim();
    if (!code) return;
    const hits = transfer?.items.filter(item => {
      const product = known.get(item.productId);
      if (product && exactCodeMatch([product], code)) return true;
      const label = deliveryLabels.get(recordId(item.productId));
      return [label?.barcode, label?.sku].some(value => value?.toLowerCase() === code.toLowerCase());
    }) ?? [];
    if (hits.length > 1) return toast.error("Several items share this code. Enter their counts separately.");
    const listed = hits[0] && {id:hits[0].productId};
    if (!listed) {
      toast.error("That code is not on this delivery note");
      return;
    }
    const previous = physicalQuantity(counts[listed.id] || "0");
    if (previous === null || previous >= 2147483647) return toast.error("Check the count on this line.");
    setCounts((prev) => ({
      ...prev,
      [listed.id]: String(Math.max(0, Math.floor(Number(prev[listed.id] ?? 0) || 0)) + 1),
    }));
    setScan("");
  }

  // Start a new delivery blank, but preserve unfinished counts on live refresh.
  useEffect(() => {
    if (!transfer) return;
    const sameDelivery = countDelivery.current === context;
    countDelivery.current = context;
    if (!sameDelivery) { setScan(""); setReason(""); setConfirmation(undefined); }
    setCounts(previous => reconcileReceivingCounts(previous, sameDelivery, transfer.items.map(item => item.productId)));
  }, [transfer, context]);

  const lines = useMemo(() => {
    if (!transfer) return [];
    return transfer.items.map((i) => {
      const expected = i.dispatchedQty ?? i.approvedQty ?? i.qty;
      const raw = counts[i.productId] ?? "";
      const entered = transfer.postedAt || transfer.verifiedAt ? i.verifiedQty ?? null : physicalQuantity(raw);
      const product = known.get(i.productId);
      const label = deliveryLabels.get(recordId(i.productId));
      return {
        productId: i.productId,
        name: product?.name || label?.name || "",
        code: product?.barcode || label?.barcode || product?.sku || label?.sku || "",
        expected,
        entered,
        diff: entered === null ? null : entered - expected,
      };
    });
  }, [transfer, counts, known, deliveryLabels]);

  if (loading)
    return (
      <AppShell>
        <LoadingSkeleton label="Loading delivery…" layout="form" className="p-5" />
      </AppShell>
    );

  if (loadError) return <AppShell><TransferLoadError error={loadError} onRetry={retry} /></AppShell>;

  if (!transfer)
    return (
      <AppShell>
        <NotFoundNote back="/transfers" backLabel="Back to stock movements" />
      </AppShell>
    );

  const blind = hideDispatch(transfer, currentStore.id);
  const mine = sameBranchId(transfer.toStoreId, currentStore.id);
  const allowed = live && mine && can("can_receive_transfer");
  const arrived = transfer.status === "received";
  const inTransit = transfer.status === "dispatched";
  const done = !arrived && !inTransit;

  const untouched = !lines.length || lines.some((l) => l.entered === null || !l.name);
  const shortOrOver = lines.some((l) => l.diff !== null && l.diff !== 0);
  const expectedTotal = lines.reduce((a, l) => a + l.expected, 0);
  const countedTotal = lines.reduce((a, l) => a + (l.entered ?? 0), 0);

  async function post() {
    if (!transfer) return;
    if (untouched) {
      toast.error("Enter a counted quantity on every line — a blank line is not a count");
      return;
    }

    setBusy(true);
    const res = await verifyTransfer(
      transfer.id,
      lines.map((l) => ({ productId: l.productId, qty: l.entered ?? 0 })),
      reason.trim() || undefined,
    );
    setBusy(false);
    if (!res.success || !res.count) {
      toast.error(res.error ?? "Count unconfirmed. Check the transfer before retrying.");
      return;
    }
    setConfirmation({proof:res.count, context});
    toast.success(res.count.short || res.count.extra
      ? "Count saved. Differences sent for review."
      : "Count saved. All quantities matched.");
  }

  return (
    <AppShell>
      <div className="pos-page-container stock-workspace">
        <WorkspaceHeader
          back="/transfers"
          backLabel="Back to stock movements"
          title={`Receive ${transfer.ref}`}
          status={transfer.status}
          fulfilment={blind ? undefined : transfer.fulfilment}
          subtitle={
            <>
              Sent from{" "}
              <span className="text-primary">
                {branchDisplayName(stores, transfer.fromStoreId)}
              </span>{" "}
              · dispatched {when(transfer.dispatchedAt)}
              {transfer.note && <span className="mt-1 block whitespace-pre-wrap break-words">{transfer.note}</span>}
            </>
          }
          actions={
            inTransit && allowed ? (
              <Button
                onClick={async () => {
                  const result = await receiveTransfer(transfer.id);
                  if (result.success) toast.success("Marked as arrived — now count it in");
                  else toast.error(result.error ?? "Receipt was not saved");
                }}
              >
                Mark arrived
              </Button>
            ) : null
          }
        />

        {submitted && allowed ? <CountReview id={transfer.id} saved={submitted} /> : <>
        {done && transfer.verifiedAt && <CountReview id={transfer.id} />}
        <div className="grid gap-4 md:grid-cols-4">
          <Fact label="Status" value={TRANSFER_STATUS_LABELS[transfer.status]} />
          {!blind && <Fact label="On the note" value={<span className="numeric">{expectedTotal}</span>} />}
          <Fact label={done ? "Added to stock" : "Counted"} value={<span className="numeric">{countedTotal}</span>} />
          {!blind && <Fact
            label="Added minus sent"
            value={
              <span className={`numeric ${shortOrOver ? "text-destructive" : ""}`}>
                {untouched ? "—" : countedTotal - expectedTotal}
              </span>
            }
          />}
        </div>

        {!mine && (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
            This delivery belongs to another branch — you can read it, but only{" "}
            {stores.find((s) => sameBranchId(s.id, transfer.toStoreId))?.name ?? "the destination"} can count
            it in.
          </p>
        )}

        {inTransit && (
          <p className="rounded-md border border-border px-3 py-2 text-sm text-muted-foreground">
            The box has not been marked as arrived yet. Confirm arrival first, then count.
          </p>
        )}

        <Panel
          title={done ? "Stock posting" : "Physical count"}
          description={done ? "Only posted quantities are included in stock. Any excess is recorded separately on the count."
            : "Type what is actually in the box, or scan each item to count it up. Enter zero for missing items. After submission you can compare the quantities. Extras stay off the shelf pending review."}
        >
          {arrived && allowed && (
            <div className="mb-4 max-w-sm">
              <Label htmlFor="scan-count" className="text-xs text-muted-foreground">
                Scan to count
              </Label>
              <Input
                id="scan-count"
                value={scan}
                onChange={(e) => setScan(e.target.value)}
                onKeyDown={countByScan}
                placeholder="Scan a barcode…"
                className="numeric mt-1 h-9"
                disabled={busy}
              />
            </div>
          )}
          {missingLabels && lines.some(l => !l.name) && (labelFailure === context || labels?.context === context) &&
            <p role="alert">Some delivery items could not be identified. <Button variant="outline"
              onClick={() => {setLabels(undefined); retryLabels(n => n+1);}}>Retry labels</Button></p>}
          <Table tableId="routes/receiving.$id#1">
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                {!blind && <TableHead className="text-right">Sent</TableHead>}
                <TableHead className="text-right">{done ? "Added to stock" : "Counted"}</TableHead>
                {!blind && <TableHead className="text-right">Added minus sent</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.productId}>
                  <TableCell>
                    <div className="text-sm">{l.name || "Waiting for item details"}</div>
                    <div className="numeric text-[11px] text-muted-foreground">{l.code}</div>
                  </TableCell>
                  {!blind && <TableCell className="numeric text-right">{l.expected}</TableCell>}
                  <TableCell className="text-right">
                    <Input
                      className="numeric ml-auto h-9 w-24 text-right"
                      inputMode="numeric"
                      value={done ? l.entered ?? "" : counts[l.productId] ?? ""}
                      disabled={!allowed || !arrived || !l.name || busy}
                      placeholder="—"
                      aria-label={`${done ? "Posted" : "Counted"} quantity for ${l.name}`}
                      onChange={(e) =>
                        setCounts((prev) => ({ ...prev, [l.productId]: e.target.value }))
                      }
                    />
                  </TableCell>
                  {!blind && <TableCell
                    className={`numeric text-right ${
                      l.diff !== null && l.diff !== 0 ? "text-destructive" : "text-muted-foreground"
                    }`}
                  >
                    {l.diff === null ? "—" : l.diff > 0 ? `+${l.diff}` : l.diff}
                  </TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>

          {arrived && allowed && (
            <div className="mt-5 space-y-3">
              <div className="space-y-1">
                <Label htmlFor="discrepancy">
                  Count note (optional)
                </Label>
                <Textarea
                  id="discrepancy"
                  rows={3}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Two boxes damaged in transit"
                />
              </div>
              <div className="flex justify-end">
                <Button onClick={() => void post()} disabled={busy || untouched}>
                  {busy ? "Posting…" : "Post count & add to stock"}
                </Button>
              </div>
            </div>
          )}

          {done && (
            <p className="mt-4 text-sm text-muted-foreground">
              This delivery is closed — counted {when(transfer.verifiedAt)}
              {transfer.verifiedBy ? ` by ${transfer.verifiedBy}` : ""}.
            </p>
          )}
        </Panel>

        <Panel title="History" description="Every change to this delivery, newest first.">
          {blind ? <p>History available after counting.</p> : <StatusHistoryList entity="stock_transfer" entityId={transfer.id} />}
        </Panel>
        </>}
      </div>
    </AppShell>
  );
}
