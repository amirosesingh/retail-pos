import { formatDateTime } from "@/lib/time-zone";
import { stockMovementRow } from "@/lib/stock-register";
import { matchesInventorySearch } from "@/lib/inventory-page-search";
import { InventoryHeader, InventorySearch, StockMetrics } from "@/platforms/web/components/pos/InventoryWorkspace";
import { sameBranchId } from "@/lib/branch-id";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
/**
 * Goods receiving register.
 *
 * Everything on its way to this branch, plus what has already been counted in.
 * Opening a line goes to the blind-count receiving workspace.
 */
import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ClipboardCheck, PackageCheck, Truck, ClipboardList } from "lucide-react";

import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { usePos } from "@/lib/pos-store";
import { TRANSFER_STATUS_LABELS } from "@/core/types/pos-types";

export const Route = createFileRoute("/receiving/")({
  head: () => ({
    meta: [
      { title: "Goods Receiving — Retail" },
      {
        name: "description",
        content:
          "Deliveries on their way to this branch and stock already counted in, with the blind-count receiving workspace one click away.",
      },
      { property: "og:title", content: "Goods Receiving — Retail" },
      {
        property: "og:description",
        content: "Count arriving stock in and post it to the shelf.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ReceivingIndex,
});

type Tab = "todo" | "done";

function ReceivingIndex() {
  const { state, stores, currentStore } = usePos();
  const [columnTools, setColumnTools] = useState<HTMLDivElement | null>(null);
  const [tab, setTab] = useState<Tab>("todo");

  const storeName = (id: string) => {
    const store = stores.find(s => sameBranchId(s.id, id));
    return store ? [store.code, store.name].filter(Boolean).join(" · ") : "—";
  };

  const [query, setQuery] = useState("");
  const inbound = useMemo(() => state.transfers.filter(t => sameBranchId(t.toStoreId, currentStore.id)),
    [state.transfers, currentStore.id]);
  const deliveries = useMemo(() => {
    return tab === "todo"
      ? inbound.filter((t) => t.status === "dispatched" || t.status === "received")
      : inbound.filter(
          (t) => t.status === "completed" || t.status === "completed_with_discrepancy",
        );
  }, [inbound, tab]);
  const rows = !query ? deliveries : deliveries.filter(t => matchesInventorySearch(query,
    t.ref, t.note, storeName(t.fromStoreId), TRANSFER_STATUS_LABELS[t.status]));

  const pager = usePagination(rows);

  return (
    <AppShell>
      <div className="pos-page-container stock-workspace">
        <InventoryHeader path="/receiving" title="Goods receiving"
          description={<>Deliveries to <strong>{currentStore.name}</strong>. Enter the quantity you physically count in each box.</>} />
        <StockMetrics values={[
          ["In transit", inbound.filter(t => t.status === "dispatched").length, Truck],
          ["Awaiting count", inbound.filter(t => t.status === "received").length, ClipboardList],
          ["Counted", inbound.filter(t => t.status === "completed" || t.status === "completed_with_discrepancy").length, PackageCheck],
        ]} />
        <div className="stock-panel">
          <div className="stock-toolbar">
            <InventorySearch label="Reference, sender, description or status" value={query} onChange={setQuery} />
            <div className="stock-tabs">
              <Button size="sm" variant={tab === "todo" ? "default" : "outline"} aria-pressed={tab === "todo"} onClick={() => setTab("todo")}>
                To count
              </Button>
              <Button size="sm" variant={tab === "done" ? "default" : "outline"} aria-pressed={tab === "done"} onClick={() => setTab("done")}>
                Counted
              </Button>
            </div>
            <div className="stock-column-tools" ref={setColumnTools} />
          </div>
          <Table tableId="routes/receiving.index#1" toolbarFilters controlsTarget={columnTools}>
            <TableHeader>
              <TableRow>
                <TableHead>Reference</TableHead>
                <TableHead>From</TableHead>
                <TableHead className="text-right">Lines</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">
                    {query ? "No deliveries match your search." : tab === "todo"
                      ? "Nothing is waiting to be counted in."
                      : "No deliveries have been counted in yet."}
                  </TableCell>
                </TableRow>
              )}
              {pager.pageItems.map((t) => {
                const row = stockMovementRow(t, currentStore.id);
                return (
                <TableRow key={t.id}>
                  <TableCell className="stock-reference">
                    <strong>{t.ref}</strong>
                    <time dateTime={row.time}>{row.event} · {formatDateTime(row.time)}</time>
                    {t.note && <span title={t.note}>{t.note}</span>}
                  </TableCell>
                  <TableCell>{storeName(t.fromStoreId)}</TableCell>
                  <TableCell className="numeric text-right">{t.items.length}</TableCell>
                  <TableCell>
                    <Badge status={t.status} variant="outline">{TRANSFER_STATUS_LABELS[t.status]}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="stock-actions">
                      <Button asChild size="sm" variant={tab === "todo" ? "default" : "outline"}>
                        <Link to="/receiving/$id" params={{ id: t.id }}>
                          <ClipboardCheck className="size-4" />
                          {tab === "todo" ? "Count in" : "View"}
                        </Link>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );})}
            </TableBody>
          </Table>
          <TablePagination {...pager} onPage={pager.setPage} onPageSize={pager.setPageSize} label="receivings" />
        </div>

        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <PackageCheck className="size-3.5" />
          Posting a count is what puts the stock on this branch's shelf.
        </p>
      </div>
    </AppShell>
  );
}
