import { useRecordTools } from "@/platforms/web/components/pos/use-record-tools";
import { useStockField } from "@/lib/use-stock-field";
import { matchesInventorySearch } from "@/lib/inventory-page-search";
import { InventoryHeader, InventorySearch } from "@/platforms/web/components/pos/InventoryWorkspace";
import { reconcileLiveRows } from "@/lib/live-state";
import { createRefreshQueue, subscribeBackgroundRefresh } from "@/lib/background-refresh";
import { formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { notifyError } from "@/lib/notify";
/**
 * Stock Operations — the only place stock quantities change by hand.
 *
 * The page itself is the record book: every count, draft or posted, with its
 * reference number. Counting happens in a dialog, so a session can be opened
 * from the list and closed again without losing the page you were on.
 */
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, ClipboardList, Lock, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/lib/pos-auth";
import { db } from "@/core/api/pos-db";
import { localDb } from "@/core/local-db/local-db";
import { money, usePos } from "@/lib/pos-store";
import { subscribeDataChange, subscribeSettingsChange } from "@/lib/sync-engine";
import { canEditPosted } from "@/lib/stock-ref";
import { useManagerGate } from "@/lib/manager-gate";
import {
  beginPostedEdit,
  continuePostedEdit,
  myServerId,
  withdrawPostedEdit,
  type EditGrant,
} from "@/lib/record-edit-flow";
import {
  StockCountDialog,
  type StockRecordRow,
} from "@/platforms/web/components/pos/StockCountDialog";
import { StockRecordView } from "@/platforms/web/components/pos/StockRecordView";
import { negativeStockCountAllowed, negativeStockProducts } from "@/lib/inventory-negative-stock";
import { createCatalogueVisibility } from "@/lib/branch-policy";

const ALL = "all";

function StockOperationsPage() {
  const { state, currentStore, ready } = usePos();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const { authorize } = useManagerGate();

  const { user, isAdmin, isSupervisor, can, ready: authReady } = useAuth();
  const canAdjustStock = can("can_adjust_stock");
  const multiBranch = state.stores.length > 1;
  const mayPickCountStore = multiBranch && (isAdmin || isSupervisor);

  const [tab, setTab] = useState("records");
  const [countStoreId, setCountStoreId] = useState(currentStore.id);
  const [activeCountStoreId, setActiveCountStoreId] = useState(currentStore.id);
  const [records, setRecords] = useState<StockRecordRow[]>([]);
  const [loading, setLoading] = useState(false);
  const refreshSequence = useRef(0);
  const loadedScope = useRef<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const recordTools = useRecordTools("counts");
  const showEntryTime = useStockField("routes/stock-operations#1", 2);
  const [statusFilter, setStatusFilter] = useState<string>(ALL);
  const [branchFilter, setBranchFilter] = useState<string>("current");
  const [countOpen, setCountOpen] = useState(false);
  const [initialProductIds, setInitialProductIds] = useState<string[]>([]);
  const reviewRequest = useRef<string | null>(null);
  const [resuming, setResuming] = useState<StockRecordRow | null>(null);
  const [viewing, setViewing] = useState<StockRecordRow | null>(null);
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const [editGrant, setEditGrant] = useState<EditGrant | null>(null);
  const [meId, setMeId] = useState("");
  const [busyRow, setBusyRow] = useState("");

  useEffect(() => {
    setCountStoreId(currentStore.id);
  }, [currentStore.id]);

  useEffect(() => {
    if (!ready || !authReady || search.review !== "negative" || !search.branch || reviewRequest.current === search.branch) return;
    if (!negativeStockCountAllowed(search.branch, currentStore.id, canAdjustStock)) {
      toast.error("Select the original branch and use an account with Adjust / recount stock permission before starting this count.");
      return;
    }
    const visible = createCatalogueVisibility(state.settings, state.stores, state.transfers);
    const ids = negativeStockProducts(state.products, currentStore.id, visible).map(product => product.id);
    if (!ids.length) { toast.info("No negative-stock products remain at this branch."); return; }
    // A denial or not-yet-loaded catalogue must remain retryable when its scope
    // or permissions are corrected. Consume only a review actually opened.
    reviewRequest.current = search.branch;
    setInitialProductIds(ids);
    setResuming(null);
    setActiveCountStoreId(currentStore.id);
    setCountOpen(true);
  }, [ready, authReady, search.review, search.branch, currentStore.id, canAdjustStock, state.products, state.settings, state.stores, state.transfers]);

  useEffect(() => {
    void myServerId().then(setMeId).catch(error => notifyError(error, "Reading stock count identity"));
  }, []);

  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    const scope = `${branchFilter}:${currentStore.id}`;
    const initial = loadedScope.current !== scope;
    setLoading(initial);
    if (initial) setRecords([]);
    try {
      const list = (await db.listStockCountRecords({
        storeId: branchFilter === ALL ? null : currentStore.id,
      })) as unknown as StockRecordRow[];
      if (sequence !== refreshSequence.current) return;
      loadedScope.current = scope;
      setRecords(previous => reconcileLiveRows(previous, list));
      setViewing(current => current ? list.find(row => row.id === current.id) ?? current : null);
      setReadError(null);
    } catch (error) {
      if (sequence !== refreshSequence.current) return;
      setReadError(error instanceof Error ? error.message : "Stock count records could not be read.");
    } finally {
      if (sequence === refreshSequence.current) setLoading(false);
    }
  }, [branchFilter, currentStore.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const queue = createRefreshQueue(refresh);
    const wake = () => { void queue.refresh(); };
    const offData = subscribeDataChange((change) => {
      if (change.table === "stock_count_drafts") wake();
    });
    const offSettings = subscribeSettingsChange((change) => {
      if (change.reason === "desktop:pull-complete" || change.reason === "reconnect") wake();
    });
    const offLocal = localDb()?.onBusinessChanged?.((change) => {
      if (change.kind === "stock") wake();
    });
    const offCatchup = subscribeBackgroundRefresh(wake, 300_000, Boolean(localDb()));
    return () => {
      offData();
      offSettings();
      offLocal?.();
      offCatchup();
      queue.stop();
    };
  }, [refresh]);

  const [query, setQuery] = useState("");
  const visible = useMemo(
    () => records.filter(r => (statusFilter === ALL || r.status === statusFilter) &&
      matchesInventorySearch(query, r.reference ?? "", r.note ?? "", r.store_code || r.store_id || "", r.staff_name ?? "", r.posted_by ?? "")),
    [records, statusFilter, query],
  );
  const activeStores = useMemo(
    () => state.stores.filter((store) => store.active !== false),
    [state.stores],
  );
  const openDrafts = records.filter((r) => r.status === "draft").length;

  const startNew = () => {
    const targetId = mayPickCountStore ? countStoreId : currentStore.id;
    const target = activeStores.find((store) => store.id === targetId);
    if (!target) {
      setCountStoreId(currentStore.id);
      toast.error("That branch is archived. Choose an active branch before starting the count.");
      return;
    }
    setResuming(null);
    setInitialProductIds([]);
    setActiveCountStoreId(target.id);
    setCountOpen(true);
    toast.info(`New stock count will write to ${target.name}`, {
      description: `Branch ${target.code || target.id}. This destination is locked for the count.`,
    });
  };

  const resume = (row: StockRecordRow) => {
    setInitialProductIds([]);
    setActiveCountStoreId(row.store_id ?? currentStore.id);
    setResuming(row);
    setCountOpen(true);
  };

  /** Reopening a posted count always goes through the configured authorisation. */
  const editPosted = async (row: StockRecordRow) => {
    setBusyRow(row.id);
    try {
      const outcome = await beginPostedEdit(authorize, {
        action: "edit_posted_stock",
        recordKind: "stock_count",
        recordId: row.id,
        reference: row.reference ?? row.id,
        title: "Edit a posted stock record",
        storeId: row.store_id ?? currentStore.id,
        detail: `${row.reference ?? row.id} · ${row.line_count ?? 0} lines`,
      });
      if (outcome.kind === "open") {
        setEditGrant(outcome.grant);
        resume(row);
      } else if (outcome.kind === "queued") {
        await refresh();
      }
    } finally {
      setBusyRow("");
    }
  };

  /** Come back to a record whose edit was sent for approval. */
  const continueEdit = async (row: StockRecordRow) => {
    setBusyRow(row.id);
    try {
      const res = await continuePostedEdit("stock_count", row.id);
      if (res.open) {
        setEditGrant(res.grant ?? null);
        resume(row);
      }
      await refresh();
    } finally {
      setBusyRow("");
    }
  };

  const withdrawEdit = async (row: StockRecordRow) => {
    setBusyRow(row.id);
    try {
      if (await withdrawPostedEdit("stock_count", row.id)) await refresh();
    } finally {
      setBusyRow("");
    }
  };

  const discardDraft = async (id: string) => {
    try {
      await db.setStockCountDraftStatus(id, "discarded", user?.name ?? null);
      setDiscardTarget(null);
      setCountOpen(false);
      toast.success("Draft discarded — no stock was changed.");
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Draft could not be discarded.");
    }
  };

  const recordActions = (r: StockRecordRow) => <>
                          <Button size="sm" variant="outline" onClick={() => setViewing(r)}>
                            View
                          </Button>
                          {r.status === "draft" ? (
                            <>
                              <Button size="sm" onClick={() => resume(r)}>
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setDiscardTarget(r.id)}
                              >
                                Discard
                              </Button>
                            </>
                          ) : r.status === "posted" && isAdmin ? (
                            r.pending_edit_request_id ? (
                              (r.pending_edit_by ?? "").toLowerCase() === meId.toLowerCase() &&
                              !!meId ? (
                                <>
                                  <Button
                                    size="sm"
                                    disabled={busyRow === r.id}
                                    onClick={() => void continueEdit(r)}
                                  >
                                    Continue edit
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busyRow === r.id}
                                    onClick={() => void withdrawEdit(r)}
                                  >
                                    Withdraw
                                  </Button>
                                </>
                              ) : (
                                <Badge variant="outline" className="border-primary/40 text-primary">
                                  <Lock className="mr-1 size-3" /> Pending edit
                                  {r.pending_edit_by ? ` · ${r.pending_edit_by}` : ""}
                                </Badge>
                              )
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyRow === r.id}
                                onClick={() => void editPosted(r)}
                                title="Editing a posted count needs authorisation."
                              >
                                {canEditPosted() ? (
                                  <Pencil className="mr-1 size-3" />
                                ) : (
                                  <Lock className="mr-1 size-3" />
                                )}{" "}
                                Edit
                              </Button>
                            )
                          ) : null}
  </>;

  return (
    <AppShell>
      <div className="pos-page-container stock-workspace">
        <InventoryHeader path="/stock-operations" title="Stock operations"
          description="Start a physical count, review adjustments or resume a draft." />
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="h-auto max-w-full flex-wrap">
            <TabsTrigger value="records">
              <ClipboardList className="mr-2 size-4" /> Stock count records
              {openDrafts > 0 && (
                <Badge variant="outline" className="ml-2 numeric">
                  {openDrafts} draft
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="transfers">
              <ArrowLeftRight className="mr-2 size-4" /> Transfers
            </TabsTrigger>
          </TabsList>

          <TabsContent value="records" className="stock-record-list space-y-4">
            {recordTools.summary}
            {readError && <p role="alert" className="text-sm text-destructive">Stock count records: {readError}</p>}
            <div className="stock-toolbar stock-panel">
              <InventorySearch label="Reference, description, branch or staff" value={query} onChange={setQuery} />
              <div className="grid w-full min-w-0 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-end sm:gap-3">
                <div className="min-w-0 sm:w-44">
                  <ThemedSelect
                    value={statusFilter}
                    onChange={setStatusFilter}
                    options={[
                      { value: ALL, label: "All statuses" },
                      { value: "draft", label: "Draft" },
                      { value: "posted", label: "Posted" },
                      { value: "discarded", label: "Discarded" },
                    ]}
                    ariaLabel="Status filter"
                  />
                </div>
                {multiBranch && (
                  <div className="min-w-0 sm:w-52">
                    <ThemedSelect
                      value={branchFilter}
                      onChange={setBranchFilter}
                      options={[
                        { value: "current", label: `This branch · ${currentStore.name}` },
                        { value: ALL, label: "All branches" },
                      ]}
                      ariaLabel="Branch filter"
                    />
                  </div>
                )}
              </div>
              {recordTools.tools}
              <div className="flex w-full min-w-0 flex-wrap items-end gap-2 sm:w-auto">
                {mayPickCountStore ? (
                  <div className="min-w-0 flex-[1_1_12rem] sm:w-64 sm:flex-none">
                    <p className="mb-1 text-[11px] font-medium text-muted-foreground">
                      New count writes to
                    </p>
                    <ThemedSelect
                      value={countStoreId}
                      onChange={setCountStoreId}
                      options={activeStores.map((store) => ({
                        value: store.id,
                        label: `${store.code || store.id} · ${store.name}`,
                      }))}
                      ariaLabel="Stock count destination branch"
                    />
                  </div>
                ) : null}
                <Button className="shrink-0" onClick={startNew}>
                  <Plus className="mr-2 size-4" /> New count
                </Button>
              </div>
            </div>

            {loading ? (
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                Loading records…
              </p>
            ) : visible.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                {query || statusFilter !== ALL ? "No counts match these filters." : "No stock count records yet. Start one with “New count”."}
              </p>
            ) : (
              <div className="min-w-0 rounded-xl border border-border">
                <Table tableId="routes/stock-operations#1" {...recordTools.table}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Reference</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Branch</TableHead>
                      <TableHead className="text-right">Items</TableHead>
                      <TableHead className="text-right">Impact</TableHead>
                      <TableHead>Created by</TableHead>
                      <TableHead>Posted by</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((r) => (
                      <TableRow key={r.id} summaryValues={{ Items: Number(r.line_count ?? 0), "Net impact": Number(r.total_impact ?? 0) }}>
                        <TableCell className="stock-reference">
                          <strong>{r.reference || "—"}</strong>
                          {showEntryTime && r.created_at && <time dateTime={r.created_at}>Created · {posDisplayDateTime(r.created_at)}</time>}
                          {showEntryTime && r.posted_at && <time dateTime={r.posted_at}>Posted · {posDisplayDateTime(r.posted_at)}</time>}
                          {r.note && <span title={r.note}>{r.note}</span>}
                        </TableCell>
                        <TableCell>
                          <Badge status={r.status}
                            variant="outline"
                            className={`capitalize ${
                              r.status === "posted"
                                ? "border-success/40 text-success"
                                : r.status === "discarded"
                                  ? "text-muted-foreground"
                                  : "border-primary/40 text-primary"
                            }`}
                          >
                            {r.status}
                          </Badge>
                        </TableCell>
                        <TableCell>{r.store_code || r.store_id || "—"}</TableCell>
                        <TableCell className="numeric text-right">{r.line_count ?? 0}</TableCell>
                        <TableCell className="numeric text-right">
                          {money(Number(r.total_impact ?? 0))}
                        </TableCell>
                        <TableCell>{r.staff_name || "—"}</TableCell>
                        <TableCell className="text-muted-foreground">
                          {r.posted_by || "—"}
                        </TableCell>
                        <TableCell className="space-x-2 whitespace-nowrap text-right">
                          <div className="stock-actions">{recordActions(r)}</div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="transfers">
            <div className="rounded-xl border border-border bg-card p-6 text-sm">
              <p className="font-medium">Branch and cluster transfers</p>
              <p className="mt-1 text-muted-foreground">
                Transfers keep their own in-transit state until the receiving branch confirms.
              </p>
              <Button asChild className="mt-4">
                <Link to="/transfers">Open transfers</Link>
              </Button>
            </div>
          </TabsContent>
        </Tabs>
      </div>

      <StockCountDialog
        open={countOpen}
        draft={resuming}
        targetStore={state.stores.find((store) => store.id === activeCountStoreId) ?? currentStore}
        editGrant={editGrant}
        initialProductIds={initialProductIds}
        onOpenChange={(open) => {
          setCountOpen(open);
          if (!open) {
            setInitialProductIds([]);
            if (search.review) void navigate({ to: "/stock-operations", replace: true, search: {} });
            setResuming(null);
            setEditGrant(null);
            void refresh();
          }
        }}
        onChanged={() => void refresh()}
        onDiscard={(id) => setDiscardTarget(id)}
      />

      <StockRecordView record={viewing} onOpenChange={(open) => !open && setViewing(null)} />

      <AlertDialog open={!!discardTarget} onOpenChange={(open) => !open && setDiscardTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this draft count?</AlertDialogTitle>
            <AlertDialogDescription>
              The counted lines are kept for the audit trail but the draft is closed. No stock
              levels change.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep draft</AlertDialogCancel>
            <AlertDialogAction onClick={() => discardTarget && discardDraft(discardTarget)}>
              Discard draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}

export const Route = createFileRoute("/stock-operations")({
  validateSearch: (search: Record<string, unknown>): { review?: "negative"; branch?: string } => ({
    review: search.review === "negative" ? "negative" : undefined,
    branch: typeof search.branch === "string" ? search.branch : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Stock Operations — Retail" },
      {
        name: "description",
        content:
          "Every stock count record with its reference number, plus barcode-driven counting, bulk imports and branch transfers.",
      },
      { property: "og:title", content: "Stock Operations — Retail" },
      {
        property: "og:description",
        content:
          "Reference-numbered stock count records, drafts and posted adjustments in one list.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: StockOperationsPage,
});
