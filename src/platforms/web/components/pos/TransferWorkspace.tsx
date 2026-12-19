import { formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { useStockTableCosts } from "@/lib/use-stock-table-costs";
import { transferTableTotals } from "@/lib/stock-table-totals";
/**
 * Shared furniture for the full-page stock request, transfer and receiving
 * workspaces.
 *
 * These screens all describe the same underlying note from a different angle,
 * so the header, the fact grid, the line table and the record lookup live
 * here once. Nothing in this file writes: it reads the record out of the till
 * state, falls back to a direct database read for a deep link the till has
 * not cached, and lays it out.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableFooter,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { money, usePos, stockAt } from "@/lib/pos-store";
import { loadTransfer } from "@/lib/stock-transfers";
import { Button } from "@/components/ui/button";
import { subscribeBackgroundRefresh } from "@/lib/background-refresh";
import { TRANSFER_STATUS_LABELS, type Transfer } from "@/core/types/pos-types";

export const statusStyle: Record<string, string> = {
  draft: "border-muted-foreground/40 text-muted-foreground",
  awaiting_approval: "border-warning/50 text-warning",
  approved: "border-sky-500/50 text-sky-600 dark:text-sky-400",
  dispatched: "border-primary/50 text-primary",
  received: "border-sky-500/50 text-sky-600 dark:text-sky-400",
  completed: "border-success/50 text-success",
  completed_with_discrepancy: "border-warning/50 text-warning",
  rejected: "border-destructive/50 text-destructive",
  cancelled: "border-destructive/50 text-destructive",
};

export const fulfilmentLabel: Record<string, string> = {
  full: "sent in full",
  partial: "part sent",
  none: "nothing sent",
};

export const when = (iso?: string) => (iso ? posDisplayDateTime(new Date(iso)) : "—");

/**
 * The note for this page: from till state when it is there — so actions and
 * live updates work — otherwise fetched once so a refresh or a shared link
 * still shows the real record.
 */
export function useTransferRecord(id: string) {
  const { state } = usePos();
  const inState = state.transfers.find((t) => t.id === id) ?? null;
  const [fetched, setFetched] = useState<{ id: string; transfer: Transfer | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (inState) return;
    let live = true;
    setLoading(true);
    setError(null);
    void loadTransfer(id, { throwOnError: true, branch: state.currentStoreId }).then((t) => {
      if (!live) return;
      setFetched({ id, transfer: t });
    }).catch((cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : "The transfer could not be loaded.");
    }).finally(() => {
      if (!live) return;
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [id, inState, attempt, state.currentStoreId]);
  useEffect(() => {
    if (!error || inState) return;
    return subscribeBackgroundRefresh(() => setAttempt(value => value + 1));
  }, [error, inState]);

  return {
    transfer: inState ?? (fetched?.id === id ? fetched.transfer : null),
    /** Actions only run against a note the till is holding. */
    live: Boolean(inState),
    loading: !inState && !error && (loading || fetched?.id !== id),
    error: inState ? null : error,
    retry: () => setAttempt(value => value + 1),
  };
}

export function TransferLoadError({ error, onRetry }: { error: string; onRetry: () => void }) {
  return <div role="alert" className="space-y-3 rounded-lg border border-border bg-card p-6 text-center">
    <p className="font-medium">This stock movement could not be loaded</p>
    <p className="break-words text-sm text-muted-foreground">{error}</p>
    <Button variant="outline" onClick={onRetry}>Retry</Button>
  </div>;
}

export function WorkspaceHeader({
  back,
  backLabel,
  title,
  subtitle,
  status,
  fulfilment,
  actions,
}: {
  back: string;
  backLabel: string;
  title: string;
  subtitle?: React.ReactNode;
  status?: Transfer["status"];
  fulfilment?: Transfer["fulfilment"];
  actions?: React.ReactNode;
}) {
  return (
    <header className="stock-detail-heading flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-3">
          <Link to={back as "/transfers"} aria-label={backLabel} title={backLabel}
            className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card text-primary transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronLeft className="size-5" aria-hidden="true" />
          </Link>
          <h1 className="numeric text-2xl font-semibold">{title}</h1>
          {status && (
            <Badge status={status} variant="outline" className={statusStyle[status]}>
              {TRANSFER_STATUS_LABELS[status]}
            </Badge>
          )}
          {fulfilment && fulfilment !== "full" && (
            <span className="text-xs text-warning">{fulfilmentLabel[fulfilment]}</span>
          )}
        </div>
        {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="stock-fact rounded-xl border border-border bg-card px-4 py-3">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="mt-0.5 text-sm font-medium">{value || "—"}</div>
    </div>
  );
}

export function Panel({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-lg border border-border bg-card ${className ?? ""}`}>
      <div className="px-5 py-3.5">
        <h2 className="font-semibold tracking-tight">{title}</h2>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
      <Separator />
      <div className="p-5">{children}</div>
    </section>
  );
}

/** Every quantity a line has picked up, side by side. */
export function LineLedger({ transfer }: { transfer: Transfer }) {
  const { state, currentStore } = usePos();
  const showCosts = useStockTableCosts();
  const productsById = useMemo(() => new Map(state.products.map(product => [product.id, product])), [state.products]);
  const totals = useMemo(
    () =>
      transfer.items.reduce(
        (a, i) => ({
          asked: a.asked + i.qty,
          approved: a.approved + (i.approvedQty ?? 0),
          sent: a.sent + (i.dispatchedQty ?? 0),
          counted: a.counted + (i.verifiedQty ?? 0),
        }),
        { asked: 0, approved: 0, sent: 0, counted: 0 },
      ),
    [transfer],
  );

  return (
    <Table tableId="platforms/web/components/pos/TransferWorkspace#1" managed
      renderManagedSummary={(count, matching) => (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-3 text-sm text-muted-foreground">
          <span>Matching items · {count}</span>
          {showCosts && count > 0 && (matching["Unpriced lines"]
            ? <span>Cost estimate unavailable for this selection</span>
            : <>
              <span>Requested estimate · <strong>{money(matching["Requested estimate"])}</strong></span>
              {transfer.kind === "transfer" && transfer.dispatchedAt &&
                <span>Sent estimate · <strong>{money(matching["Sent estimate"])}</strong></span>}
            </>)}
        </div>
      )}>
      <TableHeader>
        <TableRow>
          <TableHead>Product</TableHead>
          <TableHead className="text-right">Requested</TableHead>
          <TableHead className="text-right">Approved</TableHead>
          <TableHead className="text-right">Sent</TableHead>
          <TableHead className="text-right">Added to stock</TableHead>
          <TableHead className="text-right">Shortfall</TableHead>
          <TableHead className="text-right">On hand here</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {transfer.items.map((i) => {
          const p = productsById.get(i.productId);
          const settled = i.verifiedQty ?? i.dispatchedQty;
          const shortfall = settled === undefined ? undefined : Math.max(0, i.qty - settled);
          return (
            <TableRow key={i.productId} summaryValues={transferTableTotals([i], productsById, showCosts)}>
              <TableCell>
                <div className="text-sm">{p?.name ?? "Unknown item"}</div>
                <div className="numeric text-[11px] text-muted-foreground">
                  {p?.barcode || p?.sku || "no code"}
                </div>
              </TableCell>
              <TableCell className="numeric text-right">{i.qty}</TableCell>
              <TableCell className="numeric text-right">{i.approvedQty ?? "—"}</TableCell>
              <TableCell className="numeric text-right">{i.dispatchedQty ?? "—"}</TableCell>
              <TableCell className="numeric text-right">{i.verifiedQty ?? "—"}</TableCell>
              <TableCell
                className={`numeric text-right ${shortfall ? "text-warning" : "text-muted-foreground"}`}
              >
                {shortfall === undefined ? "—" : shortfall}
              </TableCell>
              <TableCell className="numeric text-right text-muted-foreground">
                {p ? stockAt(p, currentStore.id) : "—"}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
      <TableFooter>
        <TableRow>
          <TableCell className="text-xs uppercase tracking-wide text-muted-foreground">
            Entire document total
          </TableCell>
          <TableCell className="numeric text-right font-semibold">{totals.asked}</TableCell>
          <TableCell className="numeric text-right font-semibold">
            {totals.approved || "—"}
          </TableCell>
          <TableCell className="numeric text-right font-semibold">{totals.sent || "—"}</TableCell>
          <TableCell className="numeric text-right font-semibold">
            {transfer.items.some(i => i.verifiedQty != null) ? totals.counted : "—"}
          </TableCell>
          <TableCell />
          <TableCell />
        </TableRow>
      </TableFooter>
    </Table>
  );
}

export function NotFoundNote({ back, backLabel }: { back: string; backLabel: string }) {
  return (
    <div className="space-y-3 p-10 text-center">
      <p className="text-sm text-muted-foreground">
        That record could not be found. It may belong to another branch, or the till has not synced
        it yet.
      </p>
      <Link to={back as "/transfers"} className="text-sm text-primary underline">
        {backLabel}
      </Link>
    </div>
  );
}
