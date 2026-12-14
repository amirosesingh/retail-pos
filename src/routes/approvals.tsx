import { useListSearch } from "@/platforms/web/components/pos/ListSearch";
import { useAuth } from "@/lib/pos-auth";
import { ApprovalHistoryPanel } from "@/platforms/web/components/pos/ApprovalHistoryPanel";
import { Table } from "@/components/ui/table";
import { reconcileLiveRows } from "@/lib/live-state";
import { formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { approvalTicketReference } from "@/lib/approval-history";
import { approvalBranchLabel, approvalDisplayFields, approvalDecisionText } from "@/lib/approval-display";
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
import { Check, Clock3, Eye, Percent, ReceiptText, RefreshCw, X } from "lucide-react";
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
  return approvalTicketReference(row.snapshot?.billNo, row.payload, row.approvedPayload)
    ?? (row.actionKey === "refund" ? "Receipt number unavailable" : "Draft bill");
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
        value: Number(discountAmounts[row.id]?.[entry.index] ?? entry.value),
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
  const action=(row:AuthorizationRequest)=>AUTH_ACTION_LABEL[row.actionKey]??row.actionKey;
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
  const rowLayout="grid min-w-0 items-center gap-3 px-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_auto]";
  return (
    <AppShell>
      <div className="pos-page-container">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">Approvals</h1>
            <p className="text-sm text-muted-foreground page-description">
              Review pending requests and completed decisions.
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

        <section className="min-w-0 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-1 border-b px-2">
          <div role="group" aria-label="Approval lists" className="flex max-w-full items-center gap-1 overflow-x-auto">
            <button className={tabClass} aria-pressed={!inHistory&&!mineOnly} onClick={()=>selectQueue("pending")}>Pending</button>
            <button className={tabClass} aria-pressed={mineOnly} onClick={()=>selectQueue("pending",true)}>My requests</button>
            <button className={tabClass} aria-label="Approval history" aria-pressed={inHistory} onClick={()=>selectQueue("bills")}>History</button>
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
        <div className="flex flex-wrap items-start gap-3 border-b p-3">
          <div className="min-w-0 flex-[1_1_22rem]">{queue.controls}</div>
          <Select value={requestType} onValueChange={setRequestType}>
            <SelectTrigger aria-label="Request type on this page" className="w-full sm:w-48"><SelectValue /></SelectTrigger>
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

        {!loading && !error && queue.results.length === 0 ? (
          <Card role="status" className="border-dashed bg-muted/10 shadow-none">
            <CardContent className="flex flex-col items-center gap-2 px-4 py-8 text-center sm:py-10">
              <span className="mb-1 grid size-10 place-items-center rounded-full bg-muted"><Clock3 className="size-5 text-muted-foreground" /></span>
              <p className="text-sm font-medium">
                {queue.active || mineOnly || requestType !== "all" ? "No matches on this page" : status === "pending" ? "No pending approval requests" : `No ${status === "all" ? "approval" : status} requests`}
              </p>
              <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                {queue.active || mineOnly || requestType !== "all" ? "Adjust the filters or check another page." : status === "pending" ? "New requests for this branch scope will appear here automatically." : "Try another status or branch scope to view other requests."}
              </p>
            </CardContent>
          </Card>
        ) : null}

        {!!queue.results.length && <div className={rowLayout+" hidden border-b bg-muted/50 py-2 text-xs font-medium text-muted-foreground lg:grid"}>
          {["Request","Requested by","Requested","Date"].map(label=><span key={label} className="list-heading">{label}{queue.lens(label)}</span>)}
          <span className="w-24 text-right">Details</span>
        </div>}
        <div role="region" aria-label="Approval requests" tabIndex={queue.results.length ? 0 : undefined} className="max-h-[65dvh] divide-y overflow-y-auto overscroll-contain">
        {queue.results.map((row) => {
          const mine = isMine(row);
          const Icon = row.actionKey === "discount_over_limit" ? Percent : ReceiptText;
          const items = row.snapshot?.lines?.map(line=>line.name).filter(Boolean) ?? [];
          const reviewing = openRequestId === row.id;
          const discounts = reviewing ? ticketDiscounts(row.payload) : [];
          const payload = reviewing ? approvalDisplayFields(row.payload ?? {}) : [];
          const outcome = approvalOutcome(row);
          const decisionText = approvalDecisionText(row);
          return (
            <div key={row.id}>
              <Dialog
                open={reviewing}
                onOpenChange={(open) => setOpenRequestId(open ? row.id : null)}
              >
                <article className={rowLayout+" grid-cols-2 py-4 text-sm hover:bg-primary/5 [&>*]:min-w-0 [&>*]:[overflow-wrap:anywhere]"}>
                  <div className="col-span-2 flex items-center gap-3 lg:col-span-1">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Icon className="size-4" aria-hidden/></span>
                    <div className="min-w-0">
                      <p className="font-semibold">{action(row)}</p>
                      <p className="line-clamp-2 text-xs text-muted-foreground">{requestBillNumber(row)} · {items.length ? items.slice(0,2).join(" + ")+(items.length>2?" + "+(items.length-2):"") : approvalReference(row)}</p>
                      {!items.length&&row.reason&&<p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{row.reason}</p>}
                    </div>
                  </div>
                  <div><p className="font-medium">{row.requestedByName || "Staff member"}</p>
                    <p className="text-xs text-muted-foreground">{shop(row)}</p>
                  </div>
                  <div className="tabular-nums">
                    <p className="font-semibold text-primary">{row.status==="approved"?"Granted ":""}{approvalValue(outcome.grant??row.requestedAmount,row.valueUnit)}</p>
                    {outcome.after!==null&&<p className="text-xs text-muted-foreground">After discount {formatMoney(outcome.after)}</p>}
                    {row.status==="pending"&&row.requesterDirectLimit!=null&&<p className="text-xs text-muted-foreground">Limit {approvalValue(row.requesterDirectLimit,row.valueUnit)}</p>}
                    {decisionText&&<p className="text-xs">{decisionText}</p>}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <button type="button" aria-label={`Open ${row.status} approval details`} onClick={()=>setOpenRequestId(row.id)}>
                      <Badge status={row.status} className={STATUS_TONE[row.status]??""} variant="secondary">{row.status}</Badge>
                    </button>
                    <p className="mt-1">{row.decidedAt?posDisplayDateTime(new Date(row.decidedAt)):ago(row.createdAt)}</p>
                  </div>
                  <Button className="justify-self-end" variant={row.status==="pending"&&!mine?"default":"outline"} size="sm" onClick={()=>setOpenRequestId(row.id)}>
                    <Eye className="size-4"/>{row.status==="pending"&&!mine?"Review":"Details"}
                  </Button>
                </article>
                {reviewing && <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
                  <DialogHeader className="shrink-0 px-5 pb-4 pt-5 pr-12 sm:px-6 sm:pr-12">
                    <DialogTitle>
                      {AUTH_ACTION_LABEL[row.actionKey] ?? row.actionKey} · {row.status}
                    </DialogTitle>
                  </DialogHeader>
                  <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain p-5 sm:p-6">
                    {decisionText && <section className="space-y-2 rounded-xl border border-border/60 bg-muted/20 p-4" aria-label="Approval decision">
                      <p className="break-words font-semibold [overflow-wrap:anywhere]">{decisionText}</p>
                      {row.decidedAt && <p className="text-sm text-muted-foreground">{posDisplayDateTime(new Date(row.decidedAt))}</p>}
                      {row.decisionNote && <p className="whitespace-pre-wrap break-words text-sm">{row.decisionNote}</p>}
                    </section>}

                    <div className="text-sm">
                      <p className="font-medium">{row.requestedByName || "Staff member"} · {shop(row)}</p>
                      {row.reason && <p className="mt-1 break-words text-muted-foreground">{row.reason}</p>}
                      {row.status==="pending" && <p className="mt-1 text-xs text-muted-foreground">Expires {posDisplayDateTime(new Date(row.expiresAt))}</p>}
                    </div>
                    <details className="rounded-xl border p-3">
                      <summary className="cursor-pointer text-sm font-medium">Request details · {approvalReference(row)}</summary>
                    <dl className="grid gap-4 rounded-xl border border-border/60 bg-muted/15 p-4 text-sm sm:grid-cols-2 lg:grid-cols-3 [&_dd]:break-words [&_dd]:[overflow-wrap:anywhere] [&_dt]:mb-1 [&_dt]:text-xs">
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
                    </details>
                    {row.approvalRoute ? <ApprovalRouteReview row={row} /> : null}
                    <ApprovalAmountReview
                      row={row}
                      draft={amount[row.id] ?? ""}
                      mode={amountMode[row.id] ?? "total"}
                    />
                    <TicketReview row={row} stores={pos?.stores ?? []} />
                    {row.status === "pending" ? (
                      mine ? (
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-xs text-muted-foreground">
                            Waiting for someone else to decide this.
                          </p>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busy === row.id}
                            onClick={() => void withdraw(row)}
                          >
                            Withdraw
                          </Button>
                        </div>
                      ) : (
                        <div className="space-y-4 rounded-xl border border-border/60 bg-muted/15 p-4">
                          <div className="grid gap-3 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label htmlFor={`approval-note-${row.id}`} className="text-xs">
                                Decision note
                              </Label>
                              <Input
                                id={`approval-note-${row.id}`}
                                className="h-9"
                                placeholder="Optional note for the cashier"
                                value={note[row.id] ?? ""}
                                onChange={(e) =>
                                  setNote((n) => ({ ...n, [row.id]: e.target.value.slice(0, 400) }))
                                }
                              />
                            </div>
                            {row.payload.discount_scope === "clearance" ? (
                              <p className="self-center text-sm">Approve this bill as shown, or decline so the cashier can change the discounts.</p>
                            ) : discounts.length > 0 ? (
                              <div className="space-y-2">
                                <p className="text-xs font-semibold">Discounts on this bill</p>
                                {discounts.map((entry) => (
                                  <div key={entry.index} className="space-y-1">
                                    <Label
                                      htmlFor={`discount-${row.id}-${entry.index}`}
                                      className="text-xs"
                                    >
                                      {entry.name} · requested{" "}
                                      {entry.type === "percent"
                                        ? `${entry.value}%`
                                        : money(entry.value)}
                                      {entry.index >= 0 ? " per unit" : ""} ·{" "}
                                      {entry.requiresApproval
                                        ? "Needs approval"
                                        : "Within cashier limit"}
                                    </Label>
                                    <Input
                                      id={`discount-${row.id}-${entry.index}`}
                                      type="number"
                                      min="0"
                                      max={entry.value}
                                      step="0.01"
                                      value={
                                        discountAmounts[row.id]?.[entry.index] ??
                                        String(entry.value)
                                      }
                                      onChange={(event) =>
                                        setDiscountAmounts((current) => ({
                                          ...current,
                                          [row.id]: {
                                            ...current[row.id],
                                            [entry.index]: event.target.value,
                                          },
                                        }))
                                      }
                                    />
                                    <p className="text-[11px] text-muted-foreground">
                                      Enter 0 to reject this discount.
                                    </p>
                                  </div>
                                ))}
                              </div>
                            ) : (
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
                                      className="h-6 px-2 text-[11px]"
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
                                      className="h-6 px-2 text-[11px]"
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
                                  className="h-9"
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
                            )}
                          </div>
                          <div className="flex flex-col-reverse gap-2 border-t border-border/60 pt-4 sm:flex-row sm:justify-end">
                            <Button
                              size="sm"
                              disabled={busy === row.id || Boolean(amountInvalid[row.id])}
                              onClick={() => void decide(row, true)}
                            >
                              <Check className="mr-1 size-4" /> Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy === row.id}
                              onClick={() => void decide(row, false)}
                            >
                              <X className="mr-1 size-4" /> Reject
                            </Button>
                          </div>
                        </div>
                      )
                    ) : !decisionText && row.decisionNote ? <p className="text-sm">{row.decisionNote}</p> : null}
                  </div>
                </DialogContent>}
              </Dialog>
            </div>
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
}: {
  row: AuthorizationRequest;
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
      <dl className="grid gap-2 rounded-md bg-muted/50 p-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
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
        <div>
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
        </div>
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
          Bill total after this approval:{" "}
          <strong className="text-primary">{money(billAfter)}</strong>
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
        <p className="text-sm font-semibold">Bill {t.billNo || t.ticketId || "—"}</p>
        <details><summary className="mt-1 cursor-pointer text-xs text-muted-foreground">Ticket information</summary>
        <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-4">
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
        </dl></details>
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
      <div className="responsive-table-region overflow-x-auto">
        <Table tableId="routes/approvals.native#1" clientDataControls={false} data-mobile-cards="true" className="responsive-table w-full text-xs">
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
