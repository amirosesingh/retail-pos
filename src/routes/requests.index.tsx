import { formatDateTime } from "@/lib/time-zone";
import { matchesInventorySearch } from "@/lib/inventory-page-search";
import { InventoryHeader } from "@/platforms/web/components/pos/InventoryWorkspace";
import { sameBranchId } from "@/lib/branch-id";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { StockRegister } from "@/platforms/web/components/pos/StockRegister";
import { requestedItems } from "@/lib/stock-register";
/**
 * Stock requests register.
 *
 * The list every branch needs before it can use the request workspace: what we
 * asked other branches for, what they asked us for, and where each ask stands.
 */
import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Eye, ListPlus, Send } from "lucide-react";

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
import { TRANSFER_STATUS_LABELS } from "@/core/types/pos-types";

export const Route = createFileRoute("/requests/")({
  head: () => ({
    meta: [
      { title: "Stock Requests — Retail" },
      {
        name: "description",
        content:
          "Every stock request raised by or sent to this branch, with its approval, dispatch and receiving status.",
      },
      { property: "og:title", content: "Stock Requests — Retail" },
      {
        property: "og:description",
        content: "Track branch-to-branch stock requests from one register.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: RequestsIndex,
});

type Scope = "all" | "ours" | "theirs" | "open";

function RequestsIndex() {
  const { state, stores, currentStore } = usePos();
  const { can } = useAuth();
  const { visibleRoute } = useVisibility();
  const canRequest = can("can_create_transfer") && visibleRoute("/requests");
  const [scope, setScope] = useState<Scope>("all");

  const storeName = (id: string) => {
    const store = stores.find(s => sameBranchId(s.id, id));
    return store ? [store.code, store.name].filter(Boolean).join(" · ") : "—";
  };

  const [query, setQuery] = useState("");
  const mine = useMemo(() => state.transfers.filter(
      (t) =>
        t.kind === "request" &&
        (sameBranchId(t.fromStoreId, currentStore.id) || sameBranchId(t.toStoreId, currentStore.id)),
  ), [state.transfers, currentStore.id]);
  const ours = mine.filter(t => sameBranchId(t.toStoreId, currentStore.id));
  const theirs = mine.filter(t => sameBranchId(t.fromStoreId, currentStore.id));
  const open = mine.filter(t => t.status === "awaiting_approval" || t.status === "approved");
  const scoped = { all: mine, ours, theirs, open }[scope];
  const rows = !query ? scoped : scoped.filter(t => matchesInventorySearch(query, t.ref, t.note,
    storeName(t.fromStoreId), storeName(t.toStoreId), TRANSFER_STATUS_LABELS[t.status]));

  const tabs: Array<{ id: Scope; label: string }> = [
    { id: "all", label: "All" },
    { id: "ours", label: "We asked for" },
    { id: "theirs", label: "Asked of us" },
    { id: "open", label: "Awaiting action" },
  ];

  return (
    <AppShell>
      <div className="pos-page-container stock-workspace">
        <InventoryHeader path="/requests" title="Stock requests"
          description={<>Requests for <strong>{currentStore.name}</strong>. Stock moves when the supplying branch approves and dispatches it.</>}>
          {canRequest && <Button asChild>
            <Link to="/requests/new" search={{ items: undefined, draft: undefined }}>
              <ListPlus className="size-4" />
              New request
            </Link>
          </Button>}
        </InventoryHeader>

        <StockRegister kind="requests" query={query} setQuery={setQuery} filters={tabs.map((t) => (
                <Button
                  key={t.id}
                  size="sm"
                  variant={scope === t.id ? "default" : "outline"}
                  aria-pressed={scope === t.id}
                  onClick={() => setScope(t.id)}
                >
                  {t.label}
                </Button>
              ))}>
            <TableHeader>
              <TableRow>
                <TableHead>Reference</TableHead>
                <TableHead>From</TableHead>
                <TableHead>To</TableHead>
                <TableHead className="text-right">Items</TableHead>
                <TableHead className="text-right">Requested units</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="py-10 text-center text-sm text-muted-foreground"
                  >
                    {query || scope !== "all" ? "No requests match these filters." : "No stock requests yet. Raise one with “New request”."}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((t) => {
                const totals = requestedItems(t.items);
                return (
                <TableRow key={t.id} summaryValues={{ ...totals, open: Number(t.status === "awaiting_approval" || t.status === "approved") }}>
                  <TableCell className="stock-reference">
                    <strong>{t.ref}</strong>
                    <time dateTime={t.createdAt}>Created · {formatDateTime(t.createdAt)}</time>
                    {t.note && <span title={t.note}>{t.note}</span>}
                  </TableCell>
                  <TableCell>{storeName(t.fromStoreId)}</TableCell>
                  <TableCell>{storeName(t.toStoreId)}</TableCell>
                  <TableCell className="numeric text-right">{totals.items}</TableCell>
                  <TableCell className="numeric text-right">{totals.units}</TableCell>
                  <TableCell>
                    <Badge status={t.status} variant="outline">{TRANSFER_STATUS_LABELS[t.status]}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="stock-actions">
                      <Button asChild size="sm" variant="outline">
                        {t.status === "draft" ? (
                          <Link to="/requests/new" search={{ items: undefined, draft: t.id }}>
                            <Eye className="size-4" />
                            Resume
                          </Link>
                        ) : (
                          <Link to="/requests/$id" params={{ id: t.id }}>
                            <Eye className="size-4" />
                            Open
                          </Link>
                        )}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
                );
              })}
            </TableBody>
        </StockRegister>

        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Send className="size-3.5" />
          Approved requests appear as transfers on the stock movements page.
        </p>
      </div>
    </AppShell>
  );
}
