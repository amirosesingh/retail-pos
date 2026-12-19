import { PendingCounts } from "@/platforms/web/components/pos/TransferCountReview";
import { matchesInventorySearch } from "@/lib/inventory-page-search";
import { InventoryHeader } from "@/platforms/web/components/pos/InventoryWorkspace";
import { formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { canonicalBranchId, sameBranchId } from "@/lib/branch-id";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { StockRegister } from "@/platforms/web/components/pos/StockRegister";
import { hideDispatch, stockMovementRow } from "@/lib/stock-register";
/**
 * Stock movements log.
 *
 * This page is a register, not a workspace: every action opens the dedicated
 * full-page request, transfer or receiving screen so the counting always has
 * the whole window rather than a cramped dialog.
 */
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ArrowLeftRight, ClipboardCheck, Eye, Printer, Send } from "lucide-react";
import { scopeBetween } from "@/lib/stock-transfers";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { usePos } from "@/lib/pos-store";
import { useStockTableCosts } from "@/lib/use-stock-table-costs";
import { printTransferNote } from "@/lib/pos-print";
import type { Transfer, TransferKind } from "@/core/types/pos-types";
import { TRANSFER_STATUS_LABELS } from "@/core/types/pos-types";
import { fulfilmentLabel, statusStyle } from "@/platforms/web/components/pos/TransferWorkspace";

type TransferSearch = { items?: string; kind?: TransferKind };

export const Route = createFileRoute("/transfers/")({
  head: () => ({
    meta: [
      { title: "Stock Transfers — Retail" },
      {
        name: "description",
        content:
          "Send stock between branches or request products from another store, then approve, receive and print transfer notes.",
      },
      { property: "og:title", content: "Stock Transfers — Retail" },
      {
        property: "og:description",
        content: "Branch-to-branch stock transfers and product requests.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): TransferSearch => ({
    items: typeof search.items === "string" ? search.items : undefined,
    kind:
      search.kind === "request" ? "request" : search.kind === "transfer" ? "transfer" : undefined,
  }),
  // A basket handed over from Inventory belongs on the composer, not here.
  beforeLoad: ({ search }) => {
    if (!search.items) return;
    throw redirect({
      to: search.kind === "request" ? "/requests/new" : "/transfers/new",
      search: { items: search.items, draft: undefined },
    });
  },
  component: Transfers,
});

function Transfers() {
  const { state, stores, currentStore } = usePos();
  const { can } = useAuth();
  const { visibleRoute } = useVisibility();
  const canRequest = can("can_create_transfer") && visibleRoute("/requests");

  const canTransfer = can("can_create_transfer") && visibleRoute("/transfers");
  const canReceive = can("can_receive_transfer") && visibleRoute("/receiving");
  const showCosts = useStockTableCosts();
  const storeOf = useMemo(() => {
    const byId = new Map(stores.map(store => [canonicalBranchId(store.id), store]));
    return (id: string) => byId.get(canonicalBranchId(id));
  }, [stores]);

  const mine = useMemo(
    () =>
      state.transfers.filter(
        (t) => sameBranchId(t.fromStoreId, currentStore.id) || sameBranchId(t.toStoreId, currentStore.id),
      ),
    [state.transfers, currentStore.id],
  );
  const [scopeTab, setScopeTab] = useState<"all" | "INTRA_GROUP" | "INTER_GROUP">("all");
  const [query, setQuery] = useState("");
  const visible = useMemo(() => mine.filter(t => {
    const from = storeOf(t.fromStoreId);
    const to = storeOf(t.toStoreId);
    return (scopeTab === "all" || scopeBetween(from, to) === scopeTab) &&
      matchesInventorySearch(query, t.ref, t.note, TRANSFER_STATUS_LABELS[t.status], from?.name, from?.code, to?.name, to?.code);
  }), [mine, scopeTab, query, storeOf]);
  const refs = useMemo(() => new Map(mine.map(row => [row.id, row.ref])), [mine]);

  function print(t: Transfer) {
    const from = storeOf(t.fromStoreId);
    const to = storeOf(t.toStoreId);
    if (from && to && !hideDispatch(t, currentStore.id)) printTransferNote(t, state.products, from, to, showCosts);
  }

  return (
    <AppShell>
      <div className="pos-page-container stock-workspace">
        <InventoryHeader path="/transfers" title="Stock movements"
          description={<>Requests and transfers for <strong>{currentStore.name}</strong></>}>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
            {canRequest && <Button asChild variant="outline">
              <Link to="/requests/new" search={{ items: undefined, draft: undefined }}>
                <ArrowLeftRight className="size-4" /> Request stock
              </Link>
            </Button>}
            {canTransfer && <Button asChild>
              <Link to="/transfers/new" search={{ items: undefined, draft: undefined }}>
                <Send className="size-4" /> New transfer
              </Link>
            </Button>}
          </div>
        </InventoryHeader>

        <PendingCounts />
        <StockRegister kind="transfers" query={query} setQuery={setQuery} filters={(
                [
                  ["all", "All routes"],
                  ["INTRA_GROUP", "Within my group"],
                  ["INTER_GROUP", "Between groups"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  aria-pressed={scopeTab === key}
                  onClick={() => setScopeTab(key)}
                  className={`rounded-md border px-3 py-1.5 text-xs ${
                    scopeTab === key
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}>
            <TableHeader>
              <TableRow>
                <TableHead>Reference</TableHead>
                <TableHead className="text-center">Qty</TableHead>
                <TableHead>Route</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((t) => {
                const row = stockMovementRow(t, currentStore.id);
                const isRequest = t.kind === "request";
                const sourceRef = t.sourceRequestId ? refs.get(t.sourceRequestId) : undefined;
                const canOpen = isRequest ? visibleRoute("/requests") : visibleRoute("/transfers");
                const needsCount = canReceive &&
                  sameBranchId(t.toStoreId, currentStore.id) &&
                  (t.status === "received" || t.status === "dispatched");
                return (
                  <TableRow key={t.id} summaryValues={row.summary}>
                    <TableCell className="stock-reference">
                      <strong>{t.ref}</strong>
                      <time dateTime={row.time}>{row.event} · {posDisplayDateTime(row.time)}</time>
                      {t.note && <span title={t.note}>{t.note}</span>}
                      {sourceRef && <span>For {sourceRef}</span>}
                    </TableCell>
                    <TableCell className="numeric" data-sort-value={row.units ?? "—"}>
                      {row.units ?? "—"}
                      <div className="text-xs text-muted-foreground">{row.stage}</div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      <div className="stock-route">
                        <span><b>From</b>{[storeOf(t.fromStoreId)?.code, storeOf(t.fromStoreId)?.name].filter(Boolean).join(" · ") || "—"}</span>
                        <span><b>To</b>{[storeOf(t.toStoreId)?.code, storeOf(t.toStoreId)?.name].filter(Boolean).join(" · ") || "—"}</span>
                      </div>
                      {scopeBetween(storeOf(t.fromStoreId), storeOf(t.toStoreId)) ===
                        "INTER_GROUP" && (
                        <div className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                          Inter-cluster
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge status={t.status} variant="outline" className={statusStyle[t.status]}>
                        {TRANSFER_STATUS_LABELS[t.status]}
                      </Badge>
                      {!hideDispatch(t, currentStore.id) && t.fulfilment && t.fulfilment !== "full" && (
                        <div className="text-[10px] text-warning">
                          {fulfilmentLabel[t.fulfilment]}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="stock-actions">
                        {needsCount && !isRequest && (
                          <Button asChild size="sm" variant="default">
                            <Link to="/receiving/$id" params={{ id: t.id }}>
                              <ClipboardCheck className="size-4" /> Receive
                            </Link>
                          </Button>
                        )}
                        {canOpen && <Button asChild size="sm" variant="outline">
                          {t.status === "draft" ? (
                            <Link
                              to={isRequest ? "/requests/new" : "/transfers/new"}
                              search={{ items: undefined, draft: t.id }}
                            >
                              <Eye className="size-4" /> Resume
                            </Link>
                          ) : isRequest ? (
                            <Link to="/requests/$id" params={{ id: t.id }}>
                              <Eye className="size-4" /> Open
                            </Link>
                          ) : (
                            <Link to="/transfers/$id" params={{ id: t.id }}>
                              <Eye className="size-4" /> Open
                            </Link>
                          )}
                        </Button>}
                        {canOpen && !hideDispatch(t, currentStore.id) && <Button
                          size="sm"
                          variant="outline"
                          title="Print note"
                          aria-label="Print note"
                          onClick={() => print(t)}
                        >
                          <Printer className="size-4" /> Print
                        </Button>}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!visible.length && (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                    {query || scopeTab !== "all" ? "No movements match these filters." : "No stock movements for this store yet."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
        </StockRegister>
      </div>
    </AppShell>
  );
}
