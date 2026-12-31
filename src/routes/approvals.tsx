import "@/platforms/web/components/pos/review-workspace.css";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { previewDecision } from "@/lib/approval-decision-preview";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApprovalMargin } from "@/platforms/web/components/pos/ApprovalMargin";
import { ApprovalDiscountEditor } from "@/platforms/web/components/pos/ApprovalDiscountEditor";
import { useListSearch } from "@/platforms/web/components/pos/ListSearch";
import { useAuth } from "@/lib/pos-auth";
import { ApprovalHistoryPanel } from "@/platforms/web/components/pos/ApprovalHistoryPanel";
import { Table } from "@/components/ui/table";
import { reconcileLiveRows } from "@/lib/live-state";
import { formatDateTime as posDisplayDateTime, formatTime } from "@/lib/time-zone";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { approvalTicketReference } from "@/lib/approval-history";
import { approvalBillLabel, approvalBranchLabel, approvalDisplayFields, approvalDecisionText, approvalQueueEmptyState } from "@/lib/approval-display";
import { ApprovalDiscountReview } from "@/platforms/web/components/pos/ApprovalDiscountReview";
/**
 * Pending approvals.
 *
 * Anyone allowed to authorise an action sees the requests waiting on them and
 * decides from their own signed-in session — no PIN, because they are already
 * authenticated. Everything decided here is written to the authorisation log.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, ChevronRight, Clock3, Percent, ReceiptText, RefreshCw, Tag, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { notifyError } from "@/lib/notify";
import { usePosOptional } from "@/lib/pos-store";
import { lazyTextHumanizer } from "@/lib/human-readable";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import {
  cancelAuthorizationRequest,
  decideAuthorizationRequest,
  listAuthorizationRequests,
} from "@/lib/authorization-client";
import {
  approvalReference,
  AUTH_ACTION_LABEL,
  ticketDiscounts,
  type AuthorizationRequest,
} from "@/lib/authorization";
import { subscribeApprovals } from "@/lib/approval-centre";
import { syncNow } from "@/lib/sync-engine";
import { lineDiscountTotal, r2 } from "@/core/types/pos-types";
import { previewBillAfterDiscount } from "@/lib/ticket-snapshot";
import { formatMoney } from "@/lib/currency";

export const Route = createFileRoute("/approvals")({
  component: ScopedApprovals,
  head: () => ({
    meta: [
      { title: "Approvals · Till" },
      {
        name: "description",
        content:
          "Review and decide authorisation requests raised at the tills — refunds, price overrides and edits to posted records.",
      },
      { property: "og:title", content: "Approvals · Till" },
      {
        property: "og:description",
        content: "Approve or reject sensitive till actions waiting on authorisation.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const STATUS_TONE: Record<string, string> = {
  pending: "bg-amber-500/15 text-amber-600",
  approved: "bg-emerald-500/15 text-emerald-600",
  rejected: "bg-destructive/15 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
  expired: "bg-muted text-muted-foreground",
};

/** Money that never throws on a missing or malformed value. */
const money = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(2) : "0.00");

const approvalValue = (value: number | null, unit: AuthorizationRequest["valueUnit"]) => {
  if (value === null || !Number.isFinite(value)) return "—";
  if (unit === "percent") return `${money(value)}%`;
  if (unit === "quantity") return `${value} item${value === 1 ? "" : "s"}`;
  if (unit === "currency") return formatMoney(value);
  return money(value);
};

function requestBillNumber(row: AuthorizationRequest): string {
  if(row.actionKey==="sponsorship")return String(row.payload["sponsorship_reference"]??row.snapshot?.ticketId??"Sponsorship");
  return approvalBillLabel(row.actionKey, approvalTicketReference(row.snapshot?.billNo, row.payload, row.approvedPayload));
}

function approvalOutcome(row: AuthorizationRequest) {
  const grant =
    row.status === "approved"
      ? (row.approvedAmount ?? row.requestedAmount)
      : row.status === "pending"
        ? row.requestedAmount
        : null;
  const type =
    row.approvedPayload["discount_type"] === "percent" ||
    row.payload["discount_type"] === "percent" ||
    row.valueUnit === "percent"
      ? "percent"
      : "amount";
  const scope = String(
    row.approvedPayload["discount_scope"] ?? row.payload["discount_scope"] ?? "",
  );
  const snapshot = row.snapshot;
  if (!snapshot || grant === null) return { grant, after: null as number | null };
  if (scope === "bill") {
    return { grant, after: previewBillAfterDiscount(snapshot, grant, type) };
  }
  const index = Number(row.approvedPayload["target_index"] ?? row.payload["target_index"]);
  const line = Number.isInteger(index) ? snapshot.lines[index] : undefined;
  if (!line) return { grant, after: null as number | null };
  return {
    grant,
    after: r2(
      Math.abs(line.unitPrice * line.qty) -
        lineDiscountTotal({
          price: line.unitPrice,
          qty: line.qty,
          discount: grant,
          discountType: type,
        }),
    ),
  };
}

const ago = (iso: string) => {
  const ms = Date.now() - Date.parse(iso || "");
  if (!Number.isFinite(ms)) return "";
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 24 ? `${hrs} h ago` : `${Math.round(hrs / 24)} d ago`;
};

function ScopedApprovals() {
  const { user, isAdmin } = useAuth();
  const pos = usePosOptional();
  // Discard prior rows and open decisions before painting a different staff or store scope.
  if (!user) return null;
  const scope = JSON.stringify([user.staffId, isAdmin, user.metaRole, user.permissions, pos?.currentStore?.id]);
  return <ApprovalsPage key={scope} />;
}

function ApprovalsPage() {
  const pos = usePosOptional();
  const storeId = pos?.currentStore?.id ?? "";
  const [mineOnly, setMineOnly] = useState(false);
  const [rows, setRows] = useState<AuthorizationRequest[]>([]);
  const [me, setMe] = useState<{ id: string; role: string; canAccessAllBranches?: boolean; branchId?: string } | null>(null);
  const [namedWakeProject, setNamedWakeProject] = useState<string>();
  const [showBills, setShowBills] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [requestType, setRequestType] = useState("all");
  const [allBranches, setAllBranches] = useState(false);
  const scopeDefaultedFor = useRef<string | null>(null);
  const [status, setStatus] = useState<AuthorizationRequest["status"] | "all">("pending");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [hasMore, setHasMore] = useState(false);
  const [note, setNote] = useState<Record<string, string>>({});
  // What the approver is granting, when it differs from what was asked.
  const [amount, setAmount] = useState<Record<string, string>>({});
  const [discountAmounts, setDiscountAmounts] = useState<Record<string, Record<number, string>>>(
    {},
  );
  const [amountMode, setAmountMode] = useState<Record<string, "total" | "extra">>({});
  const [amountInvalid, setAmountInvalid] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const [openRequestId, setOpenRequestId] = useState<string | null>(null);
  const displayText = useMemo(() => lazyTextHumanizer({
    stores: pos?.stores,
    products: pos?.state.products,
    members: pos?.state.members,
    sales: pos?.state.sales,
  }), [pos?.stores, pos?.state.products, pos?.state.members, pos?.state.sales]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const loadSequence = useRef(0);
  const loadedScope = useRef("");
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    const scope = JSON.stringify([storeId, allBranches, mineOnly, status, page, pageSize]);
    setLoading(loadedScope.current !== scope);
    try {
      const auth = await getPosCallerAuth();
      const res = await listAuthorizationRequests({
        data: {
          ...auth,
          storeId,
          allBranches,
          status, page, pageSize, mineOnly,
        },
      });
      if (sequence !== loadSequence.current) return;
      if (!res.ok && "branchScopeLimited" in res && res.branchScopeLimited) setAllBranches(false);
      setError(res.ok ? "" : (res.error ?? ""));
      // A refused reply may carry no list at all; never hand undefined on.
      if (res.ok) {
        loadedScope.current = scope;
        setRows(previous => reconcileLiveRows(previous, Array.isArray(res.requests) ? res.requests as AuthorizationRequest[] : []));
      } else { setRows([]); setShowBills(false); }
      const nextMe = res.ok ? (res.me ?? null) : null;
      setMe(nextMe);
      setNamedWakeProject(res.ok ? res.namedWakeProject : undefined);
      if (res.ok && res.pageInfo) { setHasMore(res.pageInfo.hasMore); setPage(res.pageInfo.page); }
      else setHasMore(false);
      // Apply the default once for each verified person/role. Refreshes must
      // preserve an admin's deliberate switch back to the current branch.
      if (nextMe) {
        const identity = `${nextMe.id}:${nextMe.role}:${nextMe.canAccessAllBranches === true}`;
        if (scopeDefaultedFor.current !== identity) {
          scopeDefaultedFor.current = identity;
          setAllBranches(nextMe.canAccessAllBranches === true);
        }
      }
    } catch (e) {
      if (sequence !== loadSequence.current) return;
      setRows([]);
      setMe(null);
      setHasMore(false);
      // The separately authorized local history remains usable during a queue network failure.
      setError((e as Error).message);
    }
    if (sequence === loadSequence.current) setLoading(false);
  }, [storeId, allBranches, mineOnly, status, page, pageSize]);

  useEffect(() => { setPage(1); setOpenRequestId(null); }, [storeId]);

  useEffect(() => {
    setRows([]);
    setHasMore(false);
    void load();
  }, [load]);

  useEffect(() => () => { loadSequence.current += 1; }, [load]);

  // The queue is decided from another screen, so it refreshes on its own and
  // whenever this window is looked at again.
  useEffect(() => {
    return subscribeApprovals(load, { allBranches, branchId: me?.branchId || storeId, namedWakeProject });
  }, [load, allBranches, storeId, me?.branchId, namedWakeProject]);

  const decide = async (row: AuthorizationRequest, approve: boolean) => {
    setBusy(row.id);
    try {
      if (approve && amountInvalid[row.id]) {
        toast.error("Enter a valid approval amount");
        setBusy(null);
        return;
      }
      const rawAmount = (amount[row.id] ?? "").trim();
      const enteredAmount = rawAmount === "" ? null : Number(rawAmount);
      const approvedAmount =
        enteredAmount === null
          ? null
          : amountMode[row.id] === "extra" && row.requesterDirectLimit !== null
            ? row.requesterDirectLimit + enteredAmount
            : enteredAmount;
      if (
        approve &&
        approvedAmount !== null &&
        (!Number.isFinite(approvedAmount) || approvedAmount < 0)
      ) {
        toast.error("Enter a valid approval amount");
        setBusy(null);
        return;
      }
      const auth = await getPosCallerAuth();
      const discounts = ticketDiscounts(row.payload);
      const discountDecisions = discounts.map((entry) => ({
        index: entry.index,
        value: discountAmounts[row.id]?.[entry.index]?.trim() === "" ? NaN : Number(discountAmounts[row.id]?.[entry.index] ?? entry.value),
      }));
      if (
        approve &&
        discountDecisions.some(
          (entry, index) =>
            !Number.isFinite(entry.value) ||
            entry.value < 0 ||
            entry.value > discounts[index].value,
        )
      ) {
        toast.error(
          "Enter an approved discount between zero and the requested value for each item",
        );
        setBusy(null);
        return;
      }
      const res = await decideAuthorizationRequest({
        data: {
          ...auth,
          id: row.id,
          approve,
          note: note[row.id] ?? "",
          // Blank means "as requested"; a number here grants a different value.
          ...(approve && approvedAmount !== null ? { approvedAmount } : {}),
          ...(approve && discounts.length ? { discountDecisions } : {}),
        },
      });
      if (!res.ok) toast.error(res.error ?? "Could not record the decision");
      else {
        toast.success(approve ? "Approved" : "Rejected");
        // The cloud decision is complete. The local mirror catches up without
        // holding the approver on this screen.
        void syncNow(`approval-decision:${row.id}`);
      }
      await load();
    } catch (e) {
      notifyError(e, "Could not record the decision");
    }
    setBusy(null);
  };

  const withdraw = async (row: AuthorizationRequest) => {
    setBusy(row.id);
    try {
      const auth = await getPosCallerAuth();
      const res = await cancelAuthorizationRequest({ data: { ...auth, id: row.id } });
      if (!res.ok) toast.error(res.error ?? "Could not cancel");
      else {
        if (res.changed) toast.success("Request withdrawn. Find it in My requests → Cancelled.");
        void syncNow(`approval-cancelled:${row.id}`);
      }
      await load();
    } catch (e) {
      notifyError(e, "Could not cancel");
    }
    setBusy(null);
  };

  const isMine=(row:AuthorizationRequest)=>!!me && row.requestedBy.toLowerCase()===me.id.toLowerCase();
  const shop=(row:AuthorizationRequest)=>approvalBranchLabel(row.storeId,pos?.state.stores??[]);
  const action = (row: AuthorizationRequest) => {
    if (row.payload.discount_scope === "clearance") return "Clearance discount";
    if (row.payload.discount_scope === "ticket") return "Item & bill discounts";
    return AUTH_ACTION_LABEL[row.actionKey] ?? row.actionKey;
  };
  const inHistory = showBills || (!mineOnly && status !== "pending");
  const visibleRows = mineOnly ? rows.filter(isMine) : rows;
  const types = Array.from(new Set(visibleRows.map(action))).sort();
  const queue=useListSearch(requestType === "all" ? visibleRows : visibleRows.filter(r=>action(r)===requestType),{
    Request: r=>[action(r),approvalReference(r)],
    "Bill number":requestBillNumber,
    Item: r=>r.snapshot?.lines?.map(line=>line.name),
    "Requested by":r=>r.requestedByName,
    Shop:shop, Purpose:r=>r.reason, Status:r=>r.status,
    Requested:r=>r.requestedAmount, Granted:r=>r.approvedAmount,
    "After discount":r=>approvalOutcome(r).after,
    Reviewer:r=>r.decidedByName,
    Date:r=>posDisplayDateTime(new Date(r.createdAt)),
  },{name:"Requests",scope:JSON.stringify([storeId,me?.id,allBranches,mineOnly,status,showBills]),hint:"on this page"});
  const [emptyTitle, emptyHint] = approvalQueueEmptyState(status, mineOnly, queue.active || requestType !== "all");
  function selectQueue(next: typeof status | "bills", mine = false) {
    if (mine !== mineOnly || (next === "bills" ? "pending" : next) !== status) setRows([]);
    setShowBills(next === "bills");
    setMineOnly(mine);
    setRequestType("all");
    setStatus(next === "bills" ? "pending" : next);
    setPage(1);
    setOpenRequestId(null);
  }
  const tabClass="min-h-11 shrink-0 border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground hover:text-foreground aria-pressed:border-primary aria-pressed:text-primary";
  const count = !loading && !error && !showBills && page === 1
    ? <small aria-hidden title={hasMore ? "More results available" : "Requests in this list"}>{visibleRows.length}{hasMore ? "+" : ""}</small>
    : null;
  return (
    <AppShell>
      <div className="pos-page-container review-workspace">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">Approvals</h1>
            <p className="text-sm text-muted-foreground page-description">
              Review requests from your branch and follow up on decisions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">

            <div className="flex items-center gap-2">
              <Switch
                id="all-branches"
                checked={allBranches}
                onCheckedChange={value => { setAllBranches(value); setPage(1); setRequestType("all"); setOpenRequestId(null); }}
                disabled={!me?.canAccessAllBranches}
              />
              <Label htmlFor="all-branches" className="text-xs">
                All branches
              </Label>
            </div>
            <Button variant="outline" size="sm" onClick={() => { if(showBills) setHistoryRevision(r=>r+1); else void load(); }} disabled={loading&&!showBills}>
              <RefreshCw className={`mr-1 size-4 ${loading ? "animate-spin" : ""}`} /> Refresh
            </Button>
          </div>
        </header>

        <section className="approval-panel min-w-0 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-1 border-b px-3 sm:px-5">
          <div role="group" aria-label="Approval lists" className="approval-tabs flex max-w-full flex-wrap items-center gap-1">
            <button className={tabClass} aria-pressed={!inHistory&&!mineOnly} onClick={()=>selectQueue("pending")}>Pending{!inHistory && !mineOnly && count}</button>
            <button className={tabClass} aria-pressed={mineOnly} onClick={()=>selectQueue("pending",true)}>My requests{mineOnly && count}</button>
            <button className={tabClass} aria-label="Approval history" aria-pressed={inHistory} onClick={()=>selectQueue("bills")}>History{inHistory && count}</button>
          </div>
          {(inHistory || mineOnly) && (
            <Select value={showBills?"bills":status} onValueChange={value=>selectQueue(value as typeof status | "bills",mineOnly)}>
              <SelectTrigger aria-label="Request status" className="my-1 w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                {mineOnly?<SelectItem value="pending">Pending</SelectItem>:<SelectItem value="bills">Approved bills</SelectItem>}
                {(["approved", "rejected", "expired", "cancelled", "all"] as const).map(value =>
                  <SelectItem key={value} value={value}>{value === "all" ? "All statuses" : value === "approved" ? "Approved requests" : value[0].toUpperCase()+value.slice(1)}</SelectItem>,
                )}
              </SelectContent>
            </Select>
          )}
        </div>
        {showBills ? (
          <ApprovalHistoryPanel revision={historyRevision} storeId={me?.branchId || storeId} stores={pos?.state.stores ?? []} allBranches={allBranches && me?.canAccessAllBranches === true} />
        ) : (<>
        <div className="approval-tools">
          <div className="min-w-0 flex-[1_1_22rem]">{queue.controls}</div>
          <Select value={requestType} onValueChange={setRequestType}>
            <SelectTrigger aria-label="Request type on this page" className="w-full sm:w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {Array.from(new Set(requestType==="all"?types:[requestType,...types])).map(type=><SelectItem key={type} value={type}>{type}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {error ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {loading && !error && !queue.results.length && <LoadingSkeleton label="Loading approval requests" />}
        {!loading && !error && queue.results.length === 0 ? (
          <Card role="status" className="border-dashed bg-muted/10 shadow-none">
            <CardContent className="flex flex-col items-center gap-2 px-4 py-8 text-center sm:py-10">
              <span className="mb-1 grid size-10 place-items-center rounded-full bg-muted"><Clock3 className="size-5 text-muted-foreground" /></span>
              <p className="text-sm font-medium">
                {emptyTitle}
              </p>
              <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                {emptyHint}
              </p>
            </CardContent>
          </Card>
        ) : null}

        <div role="region" aria-label="Approval requests" tabIndex={queue.results.length ? 0 : undefined} className="approval-scroll approval-queue">
        {!!queue.results.length && <div className="approval-row approval-head">
          {["Request","Requested by","Requested","Date"].map(label=><span key={label} className="list-heading">
            {label === "Requested" ? "Change" : label === "Date" && status === "pending" ? "Waiting" : label}{queue.lens(label)}
          </span>)}
          <span className="approval-action" aria-hidden="true" />
        </div>}
        {queue.results.map((row) => {
          const mine = isMine(row);
          const Icon = row.actionKey === "refund" ? Undo2 : row.actionKey === "stock_transfer" ? ArrowLeftRight
            : row.actionKey === "price_override" ? Tag : row.actionKey === "discount_over_limit" && row.payload.discount_scope !== "ticket" ? Percent : ReceiptText;
          const items = row.snapshot?.lines?.map(line=>line.name).filter(Boolean) ?? [];
          const reviewing = openRequestId === row.id;
          const discounts = reviewing ? ticketDiscounts(row.payload) : [];
          const canDecide = row.status === "pending" && !mine;
          const clearance = row.payload.discount_scope === "clearance";
          const editDiscounts = canDecide && !clearance && discounts.length > 0;
          const draft = discountAmounts[row.id] ?? {};
          const preview = editDiscounts ? previewDecision(discounts, draft, row.snapshot) : null;
          const payload = reviewing ? approvalDisplayFields(row.payload ?? {}) : [];
          const outcome = approvalOutcome(row);
          const decisionText = approvalDecisionText(row);
          return (
              <Dialog key={row.id}
                open={reviewing}
                onOpenChange={(open) => setOpenRequestId(open ? row.id : null)}
              >
                <article className="approval-row hover:bg-primary/5">
                  <div className="flex items-center gap-3">
                    <span className="approval-icon grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Icon className="size-4" aria-hidden/></span>
                    <div className="min-w-0">
                      <p className="font-semibold">{action(row)}</p>
                      <p className="line-clamp-2 text-xs text-muted-foreground">{[requestBillNumber(row), items.length ? items.slice(0,2).join(" + ")+(items.length>2?" + "+(items.length-2):"") : approvalReference(row)].filter(Boolean).join(" · ")}</p>
                      {decisionText && <p className="mt-1 text-xs text-primary">{decisionText} · {shop(row)}</p>}
                      {(!items.length || clearance) && row.reason && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{row.reason}</p>}
                    </div>
                  </div>
                  <div><p className="font-medium">{row.requestedByName || "Staff member"}</p>
                    <p className="text-xs text-muted-foreground">{shop(row)}</p>
                  </div>
                  <div className="tabular-nums">
                    <p className="font-semibold">{row.status==="approved"?"Granted ":""}{approvalValue(outcome.grant??row.requestedAmount,row.valueUnit)}</p>
                    {outcome.after!==null&&<p className="text-xs text-muted-foreground">After discount {formatMoney(outcome.after)}</p>}
                    {row.status==="pending" && !clearance && row.requesterDirectLimit!=null && <p className="text-xs text-muted-foreground">Cashier limit {approvalValue(row.requesterDirectLimit,row.valueUnit)}</p>}
                    {clearance && <p className="text-xs text-muted-foreground">Including coupons</p>}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <button type="button" className="text-left" aria-label={`Open ${row.status} approval details`} onClick={()=>setOpenRequestId(row.id)}>
                      {row.status === "pending"
                        ? <span className="flex items-center gap-2 text-foreground"><Clock3 className="size-4"/>{ago(row.createdAt)}</span>
                        : <Badge status={row.status} className={STATUS_TONE[row.status]??""} variant="secondary">{row.status}</Badge>}
                    </button>
                    <p className="mt-1">{row.status === "pending"
                      ? "Until " + formatTime(row.expiresAt,{hour:"2-digit",minute:"2-digit"})
                      : posDisplayDateTime(new Date(row.decidedAt ?? row.createdAt))}</p>
                  </div>
                  <div className="approval-action"><Button variant={canDecide ? "default" : "outline"} size="sm" aria-haspopup="dialog" onClick={()=>setOpenRequestId(row.id)}>
                    {canDecide ? "Review" : "Details"} <ChevronRight className="size-4"/>
                  </Button></div>
                </article>
                {reviewing && <DialogContent className="review-dialog flex flex-col overflow-hidden" overlayClassName="backdrop-blur-sm"
                  onOpenAutoFocus={event => {
                    event.preventDefault();
                    reviewTitle.current?.focus({preventScroll:true});
                  }}>
                  <DialogHeader className="review-heading shrink-0">
                    <DialogTitle className="outline-none" tabIndex={-1} ref={reviewTitle}>{action(row)}</DialogTitle>
                    <p className="line-clamp-2 text-sm text-muted-foreground">
                      {[requestBillNumber(row) || approvalReference(row), row.requestedByName || "Staff member", shop(row)].join(" · ")}
                    </p>
                  </DialogHeader>
                  <Tabs defaultValue="decision" className="review-sections">
                    <TabsList className="review-tabs" aria-label="Review sections">
                      <TabsTrigger value="decision">{canDecide ? "Decision" : "Summary"}</TabsTrigger>
                      {row.snapshot && <TabsTrigger value="bill">Bill</TabsTrigger>}
                      <TabsTrigger value="context">{canDecide ? "Note & log" : "Details"}</TabsTrigger>
                    </TabsList>
                    <TabsContent value="decision" className="review-body">
                    <div className="review-status flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <Badge status={row.status} className={STATUS_TONE[row.status] ?? ""} variant="secondary">{row.status}</Badge>
                      {row.status === "pending" && <span>Expires {posDisplayDateTime(new Date(row.expiresAt))}</span>}
                      {editDiscounts && row.requesterDirectLimit != null && <span>Cashier limit {approvalValue(row.requesterDirectLimit,row.valueUnit)}</span>}
                    </div>
                    {decisionText && <section className="space-y-2 rounded-xl border border-border/60 bg-muted/20 p-4" aria-label="Approval decision">
                      <p className="break-words font-semibold [overflow-wrap:anywhere]">{decisionText}</p>
                      {row.decidedAt && <p className="text-sm text-muted-foreground">{posDisplayDateTime(new Date(row.decidedAt))}</p>}
                      {row.decisionNote && <p className="whitespace-pre-wrap break-words text-sm">{row.decisionNote}</p>}
                    </section>}

                    {row.reason && <p className="text-sm"><span className="mr-2 text-muted-foreground">Reason</span>{row.reason}</p>}
                    {editDiscounts ? (
                      <ApprovalDiscountEditor id={row.id} entries={discounts} draft={draft} preview={preview}
                        onChange={(index, value) => setDiscountAmounts(current => ({
                          ...current, [row.id]: {...current[row.id], [index]: value},
                        }))} />
                    ) : (
                      <ApprovalAmountReview row={row} draft={amount[row.id] ?? ""} mode={amountMode[row.id] ?? "total"}
                        editing={canDecide} showMargin={canDecide && !!pos && !amountInvalid[row.id]} />
                    )}
                    {canDecide && (clearance ? (
                      <p className="text-sm">Clearance discounts are fixed for this request. Approve the bill as shown or reject it so the cashier can change it.</p>
                    ) : !editDiscounts && (
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Label htmlFor={`approval-amount-${row.id}`} className="text-xs">
                            {(amountMode[row.id] ?? "total") === "extra"
                              ? "Extra above cashier limit"
                              : "Total approval to grant"}
                          </Label>
                          <div className="flex rounded-md border border-border p-0.5">
                            <Button
                              type="button"
                              size="sm"
                              variant={
                                (amountMode[row.id] ?? "total") === "total"
                                  ? "secondary"
                                  : "ghost"
                              }
                              className="min-h-10 px-3 text-sm"
                              onClick={() =>
                                setAmountMode((current) => ({
                                  ...current,
                                  [row.id]: "total",
                                }))
                              }
                            >
                              Total
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={
                                amountMode[row.id] === "extra" ? "secondary" : "ghost"
                              }
                              className="min-h-10 px-3 text-sm"
                              disabled={row.requesterDirectLimit === null}
                              onClick={() =>
                                setAmountMode((current) => ({
                                  ...current,
                                  [row.id]: "extra",
                                }))
                              }
                            >
                              Extra
                            </Button>
                          </div>
                        </div>
                        <Input
                          id={`approval-amount-${row.id}`}
                          className="h-11 text-base"
                          inputMode="decimal"
                          onFocus={(event) => event.currentTarget.select()}
                          type="number"
                          min="0"
                          step="any"
                          placeholder={
                            (amountMode[row.id] ?? "total") === "extra"
                              ? approvalValue(
                                  row.requestedAmount !== null &&
                                    row.requesterDirectLimit !== null
                                    ? Math.max(
                                        0,
                                        row.requestedAmount - row.requesterDirectLimit,
                                      )
                                    : null,
                                  row.valueUnit,
                                )
                              : typeof row.requestedAmount === "number"
                                ? approvalValue(row.requestedAmount, row.valueUnit)
                                : "No amount requested"
                          }
                          value={amount[row.id] ?? ""}
                          aria-invalid={amountInvalid[row.id] || undefined}
                          onChange={(e) => {
                            const value = e.target.value;
                            const invalid = e.target.validity.badInput || value.length > 12;
                            setAmountInvalid((current) => ({
                              ...current,
                              [row.id]: invalid,
                            }));
                            setAmount((current) => ({
                              ...current,
                              [row.id]: value,
                            }));
                          }}
                        />
                        <p className="text-[11px] text-muted-foreground">
                          Leave blank to grant the requested total. The extra above the
                          cashier's limit is shown above.
                        </p>
                      </div>
                    ))}
                    {preview?.totals && pos && <ApprovalMargin row={row} total={preview.totals.total} />}
                    {clearance && canDecide && pos && row.snapshot && (
                      <ApprovalMargin row={row} total={row.snapshot.total} />
                    )}
                    {!row.snapshot && <TicketReview row={row} stores={pos?.stores ?? []} />}
                    {!decisionText && row.decisionNote && <p className="text-sm">{row.decisionNote}</p>}
                    {mine && row.status === "pending" && <p className="text-xs text-muted-foreground">Waiting for someone else to decide this.</p>}
                    </TabsContent>
                    {row.snapshot && <TabsContent value="bill" className="review-body">
                      <TicketReview row={row} stores={pos?.stores ?? []} />
                    </TabsContent>}
                    <TabsContent value="context" className="review-body">
                    {canDecide && <div className="space-y-1.5">
                      <Label htmlFor={`approval-note-${row.id}`} className="text-sm">Decision note · optional</Label>
                      <textarea id={`approval-note-${row.id}`} className="block min-h-11 w-full border border-input bg-card px-3 py-2 text-sm"
                        rows={1} maxLength={400} placeholder="Add context for the cashier"
                        value={note[row.id] ?? ""} onChange={e=>{
                          const value = e.target.value.slice(0,400);
                          setNote(current=>({...current,[row.id]:value}));
                        }} />
                    </div>}
                    {row.approvalRoute && <ApprovalRouteReview row={row} />}
                    <h3 className="text-sm font-semibold">Request details · {approvalReference(row)}</h3>
                    <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border/60 bg-muted/15 p-3 text-xs [&_dd]:break-words [&_dd]:[overflow-wrap:anywhere] [&_dt]:mb-1 [&_dt]:text-xs">
                      <div>
                        <dt className="text-muted-foreground">Request ID</dt>
                        <dd className="break-all font-mono">{row.id}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Created</dt>
                        <dd>{posDisplayDateTime(new Date(row.createdAt))}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Terminal</dt>
                        <dd>{row.terminalId || "—"}</dd>
                      </div>
                      {row.consumedAt ? (
                        <div>
                          <dt className="text-muted-foreground">Grant used</dt>
                          <dd>{posDisplayDateTime(new Date(row.consumedAt))}</dd>
                        </div>
                      ) : null}
                    </dl>
                    {payload.length ? (
                      <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-x-4 gap-y-3 rounded-xl bg-muted/30 p-4 text-sm">
                        {payload.map(([k, v]) => (
                          <div key={k} className="contents">
                            <dt className="text-muted-foreground">{k.replace(/_/g, " ")}</dt>
                            <dd className="min-w-0 break-words font-medium [overflow-wrap:anywhere]">
                              {displayText(String(v))}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                    </TabsContent>
                  </Tabs>
                  <footer>
                    {canDecide ? <>
                      <Button size="sm" variant="outline" disabled={busy === row.id} onClick={()=>void decide(row,false)}>Reject</Button>
                      <Button size="sm" aria-label="Approve"
                        disabled={busy === row.id || Boolean(amountInvalid[row.id]) || (editDiscounts && !preview)}
                        onClick={()=>void decide(row,true)}>
                        Approve{preview?.totals && " " + formatMoney(preview.totals.total)}
                      </Button>
                    </> : row.status === "pending" ? (
                      <Button variant="outline" size="sm" disabled={busy === row.id} onClick={()=>void withdraw(row)}>Withdraw</Button>
                    ) : <Button variant="outline" onClick={()=>setOpenRequestId(null)}>Done</Button>}
                  </footer>
                </DialogContent>}
              </Dialog>
          );
        })}
        </div>

        <div className="flex flex-col gap-3 border-t p-3 sm:flex-row sm:items-center sm:justify-between" aria-label="Approval pagination">
          <div className="flex items-center gap-2">
            <Label htmlFor="approval-page-size">Requests per page</Label>
            <Select value={String(pageSize)} onValueChange={value => { setPageSize(Number(value)); setPage(1); }}>
              <SelectTrigger id="approval-page-size" className="w-20"><SelectValue /></SelectTrigger>
              <SelectContent>{[10, 25, 50, 100].map(size => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Button variant="outline" size="sm" disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)}>Previous</Button>
            <span className="text-sm" aria-live="polite">Page {page}</span>
            <Button variant="outline" size="sm" disabled={loading || !hasMore} onClick={() => setPage(value => value + 1)}>Next</Button>
          </div>
        </div>
        </>)}
        </section>
      </div>
    </AppShell>
  );
}

function ApprovalAmountReview({
  row,
  draft,
  mode,
  editing,
  showMargin,
}: {
  row: AuthorizationRequest;
  editing: boolean;
  showMargin: boolean;
  draft: string;
  mode: "total" | "extra";
}) {
  const requestedDiscounts = ticketDiscounts(row.payload);
  if (requestedDiscounts.length) {
    return <ApprovalDiscountReview payload={row.payload} approvedPayload={row.approvedPayload} />;
  }
  if (typeof row.payload["requested_discounts"] === "string") {
    return <ApprovalDiscountReview payload={row.payload} approvedPayload={row.approvedPayload} />;
  }
  if (row.payload.discount_scope === "clearance") {
    return <p className="text-sm">Requested discount including coupons: {approvalValue(row.requestedAmount, row.valueUnit)}</p>;
  }
  const typed = draft.trim() === "" ? null : Number(draft);
  const entered =
    typed === null
      ? row.requestedAmount
      : mode === "extra" && row.requesterDirectLimit !== null
        ? row.requesterDirectLimit + typed
        : typed;
  const grant = entered !== null && Number.isFinite(entered) ? entered : null;
  const extraRequested =
    row.requestedAmount !== null && row.requesterDirectLimit !== null
      ? Math.max(0, row.requestedAmount - row.requesterDirectLimit)
      : null;
  const extraGrant =
    grant !== null && row.requesterDirectLimit !== null
      ? Math.max(0, grant - row.requesterDirectLimit)
      : null;
  const snapshot = row.snapshot;
  const scope = String(row.payload["discount_scope"] ?? "");
  const type =
    row.payload["discount_type"] === "percent" || row.valueUnit === "percent"
      ? "percent"
      : "amount";
  const requestedIndex = Number(row.payload["target_index"]);
  const targetLine =
    snapshot && Number.isInteger(requestedIndex) ? snapshot.lines[requestedIndex] : undefined;
  const lineAfter =
    targetLine && grant !== null
      ? r2(
          Math.abs(targetLine.unitPrice * targetLine.qty) -
            lineDiscountTotal({
              price: targetLine.unitPrice,
              qty: targetLine.qty,
              discount: grant,
              discountType: type,
            }),
        )
      : null;
  const unitAfter =
    targetLine && lineAfter !== null && Math.abs(targetLine.qty) > 0
      ? r2(lineAfter / Math.abs(targetLine.qty))
      : null;
  const billAfter =
    snapshot && scope === "bill" && grant !== null
      ? previewBillAfterDiscount(snapshot, grant, type)
      : null;
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-muted/50 p-3 text-sm">
        <div>
          <dt className="text-muted-foreground">Requested total</dt>
          <dd className="font-semibold">{approvalValue(row.requestedAmount, row.valueUnit)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Cashier's current limit</dt>
          <dd className="font-semibold">
            {approvalValue(row.requesterDirectLimit, row.valueUnit)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            {row.status === "pending" ? "Extra requested" : "Approved total"}
          </dt>
          <dd className="font-semibold text-primary">
            {approvalValue(
              row.status === "pending" ? extraRequested : row.approvedAmount,
              row.valueUnit,
            )}
          </dd>
        </div>
        {(editing || row.status !== "pending") && <div>
          <dt className="text-muted-foreground">
            {row.status === "pending" ? "Extra being granted" : "Extra approved"}
          </dt>
          <dd className="font-semibold text-primary">
            {approvalValue(
              row.status === "pending"
                ? extraGrant
                : row.approvedAmount !== null && row.requesterDirectLimit !== null
                  ? Math.max(0, row.approvedAmount - row.requesterDirectLimit)
                  : null,
              row.valueUnit,
            )}
          </dd>
        </div>}
      </dl>
      {targetLine && unitAfter !== null && lineAfter !== null ? (
        <dl className="grid gap-2 rounded-md border border-primary/30 bg-primary/5 p-3 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">Approved item</dt>
            <dd className="font-semibold">{targetLine.name || targetLine.sku || "Item"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Quantity · original unit</dt>
            <dd className="font-semibold">
              {targetLine.qty} × {money(targetLine.unitPrice)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Unit after approval</dt>
            <dd className="font-semibold text-primary">{money(unitAfter)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Line after approval</dt>
            <dd className="font-semibold text-primary">{money(lineAfter)}</dd>
          </div>
        </dl>
      ) : billAfter !== null ? (
        <div className="rounded-md border border-primary/30 bg-primary/5 p-3 text-xs">
          {row.status === "pending" && !editing ? "If approved" : "Bill total after this approval"}{" "}
          <strong className="text-primary">{money(billAfter)}</strong>
          {showMargin && <ApprovalMargin row={row} total={billAfter} />}
        </div>
      ) : null}
    </div>
  );
}

function ApprovalRouteReview({ row }: { row: AuthorizationRequest }) {
  const route = row.approvalRoute;
  if (!route) return null;
  const primary = route.primaryApprovers.map((person) => `${person.name} (${person.role})`);
  const escalation = route.escalationApprovers.map((person) => `${person.name} (${person.role})`);
  const escalatesAt =
    route.escalationAfterMinutes && route.escalationAfterMinutes > 0
      ? posDisplayDateTime(new Date(Date.parse(row.createdAt) + route.escalationAfterMinutes * 60_000))
      : null;
  return (
    <dl className="grid gap-x-4 gap-y-2 rounded-md border border-border/60 p-3 text-xs sm:grid-cols-2">
      <div>
        <dt className="text-muted-foreground">Routed approvers</dt>
        <dd>{primary.join(", ") || "No eligible approver recorded"}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Configured approver roles</dt>
        <dd>{route.primaryRoles.join(", ") || "Named users only"}</dd>
      </div>
      {escalatesAt ? (
        <>
          <div>
            <dt className="text-muted-foreground">Escalation eligible</dt>
            <dd>{escalatesAt}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Escalation route</dt>
            <dd>{escalation.join(", ") || route.escalationRoles.join(", ") || "Not configured"}</dd>
          </div>
        </>
      ) : null}
    </dl>
  );
}

/**
 * The whole ticket the cashier was ringing when the request was sent, so the
 * approver decides on what they can see rather than a bare number.
 */
function TicketReview({ row, stores }: { row: AuthorizationRequest; stores: readonly { id: string; name: string; code?: string }[] }) {
  const t = row.snapshot;
  if (!t && row.actionKey === "stock_transfer") return null;
  if (!t && row.actionKey === "refund") {
    const reference = approvalTicketReference(null, row.payload, row.approvedPayload);
    return (
      <div className="rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
        <p className="font-semibold">{reference ? "Receipt " + reference : "Receipt number unavailable"}</p>
        <p className="text-xs text-muted-foreground">No item snapshot was attached to this refund.</p>
      </div>
    );
  }
  if (!t)
    return (
      <p className="rounded-md border border-dashed border-border/60 p-3 text-xs text-muted-foreground">
        This request was created without a bill snapshot. Its action, reason, amounts and audit
        details remain available above.
      </p>
    );
  const lines = Array.isArray(t.lines) ? t.lines : [];
  return (
    <div className="rounded-md border border-border/60">
      <div className="border-b border-border/60 px-3 py-2">
        <p className="text-sm font-semibold">Original bill · {t.billNo || t.ticketId || "—"}</p>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
          <div>
            <dt className="text-muted-foreground">Ticket ID</dt>
            <dd className="break-all">{t.ticketId || "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Cashier</dt>
            <dd>{t.cashier || row.requestedByName || "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Captured</dt>
            <dd>{posDisplayDateTime(new Date(t.capturedAt))}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Branch</dt>
            <dd className="break-words">{approvalBranchLabel(row.storeId || t.storeId, stores)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Terminal ID</dt>
            <dd className="break-all">{t.terminalId || row.terminalId || "—"}</dd>
          </div>
          {row.heldOrderId ? (
            <div>
              <dt className="text-muted-foreground">Held order</dt>
              <dd className="break-all">{row.heldOrderId}</dd>
            </div>
          ) : null}
        </dl>
      </div>
      <div className="border-b border-border/60 px-3 py-2 text-xs">
        <p className="mb-2 font-medium">Member</p>
        {t.member ? (
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-muted-foreground">Member ID</dt>
              <dd className="break-all">{t.member.id || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Member code</dt>
              <dd>{t.member.code || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Name</dt>
              <dd>{t.member.name || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Tier</dt>
              <dd>{t.member.tier || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Phone (masked)</dt>
              <dd>{t.member.phone || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Email (masked)</dt>
              <dd className="break-all">{t.member.email || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Points</dt>
              <dd>{t.member.points ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Total spend</dt>
              <dd>{t.member.totalSpend === undefined ? "—" : money(t.member.totalSpend)}</dd>
            </div>
          </dl>
        ) : (
          <p className="text-muted-foreground">Walk-in customer — no member was attached.</p>
        )}
      </div>
      <div>
        <Table aria-label="Original bill items" tableId="routes/approvals.native#1" clientDataControls={false} mobileCards={false} className="review-items w-full text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="px-3 py-1 text-left font-normal">Item</th>
              <th className="px-3 py-1 text-right font-normal">Qty</th>
              <th className="px-3 py-1 text-right font-normal">Price</th>
              <th className="px-3 py-1 text-right font-normal">Disc</th>
              <th className="px-3 py-1 text-right font-normal">Total</th>
            </tr>
          </thead>
          <tbody>
            {lines.length ? (
              lines.map((l, i) => (
                <tr key={`${l.sku}-${i}`} className="border-t border-border/40">
                  <td data-label="Item" className="min-w-0 break-words px-3 py-1">
                    <span className="font-medium">{l.name || l.sku || "Unknown item"}</span>
                    {l.sku ? (
                      <span className="block text-[10px] text-muted-foreground">{l.sku}</span>
                    ) : null}
                    {l.variantCode ? <span className="block text-xs">{l.variantCode}</span> : null}
                    {l.priceOverridden ? " · price changed" : ""}
                  </td>
                  <td data-label="Quantity" className="px-3 py-1 text-right">{l.qty}</td>
                  <td data-label="Unit price" className="px-3 py-1 text-right">{money(l.unitPrice)}</td>
                  <td data-label="Discount" className="px-3 py-1 text-right">
                    {l.discountType === "percent" ? `${l.discount}%` : money(l.discount)}
                    {l.couponDiscount ? <span className="block text-xs">{l.couponCode || "Coupon"} {money(l.couponDiscount)}</span> : null}
                  </td>
                  <td data-label="Total" className="px-3 py-1 text-right">{money(l.lineTotal)}</td>
                </tr>
              ))
            ) : (
              <tr className="border-t border-border/40">
                <td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">
                  No cart lines were recorded.
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </div>
      <div className="flex flex-wrap justify-end gap-4 border-t border-border/60 px-3 py-2 text-xs">
        <span className="text-muted-foreground">Subtotal {money(t.subtotal)}</span>
        <span className="text-muted-foreground">Discount {money(t.discount)}</span>
        <span className="text-muted-foreground">Tax {money(t.tax)}</span>
        {t.serviceCharge ? (
          <span className="text-muted-foreground">Service {money(t.serviceCharge)}</span>
        ) : null}
        <span className="font-medium">Total {money(t.total)}</span>
        {typeof t.expectedTotal === "number" ? (
          <span className="font-medium text-primary">If approved {money(t.expectedTotal)}</span>
        ) : null}
      </div>
      {t.requestedLabel ? (
        <p className="border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          Approval subject: <span className="font-medium text-foreground">{t.requestedLabel}</span>
        </p>
      ) : null}
    </div>
  );
}
