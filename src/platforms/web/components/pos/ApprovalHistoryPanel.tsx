import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { useListSearch } from "@/platforms/web/components/pos/ListSearch";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { formatMoney } from "@/lib/currency";
import { ChevronRight, ClipboardCheck } from "lucide-react";
import { routedQueryWithSource } from "@/core/api/db-query";
import { effectiveDatabaseMode } from "@/core/local-db/db-mode";
import { isManagementDevice } from "@/lib/management-device";
import { getPosCallerAuth } from "@/lib/pos-caller-auth";
import { listApprovalHistory } from "@/lib/authorization-client";
import { useAuth } from "@/lib/pos-auth";
import { nextCursor, type Cursor } from "@/lib/keyset";
import { approvalHistorySummary } from "@/lib/approval-history";
import { formatDateTime } from "@/lib/time-zone";
import { AUTH_ACTION_LABEL } from "@/lib/authorization";
import { branchDisplayName } from "@/lib/human-readable";
const SIZE = 25;
type Row = ReturnType<typeof approvalHistorySummary> & {
  id: string;
  store_id: string;
  action_key: string;
  created_at: string;
};
function HistoryDetails({ row, action, branch }: { row: Row; action: string; branch: string }) {
  const decision = row.decision;
  function amount(value: number | null) {
    if (value == null) return "Not recorded";
    if (decision?.unit === "currency") return formatMoney(value);
    if (decision?.unit === "percent") return value + "%";
    if (decision?.unit === "quantity") return value + (value === 1 ? " item" : " items");
    return String(value);
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Details <ChevronRight className="size-4" />
        </Button>
      </DialogTrigger>
      <DialogContent
        className="review-dialog flex flex-col overflow-hidden"
        overlayClassName="backdrop-blur-sm"
      >
        <DialogHeader className="review-heading">
          <DialogTitle>{action}</DialogTitle>
          <p className="text-sm text-muted-foreground">
            {row.reference === "—" ? "No bill reference recorded" : row.reference} · {branch}
          </p>
        </DialogHeader>
        <div className="review-body min-h-0 space-y-4 overflow-y-auto text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant="secondary">Approved</Badge>
            <time dateTime={row.created_at}>{formatDateTime(new Date(row.created_at))}</time>
          </div>
          <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 rounded-xl bg-primary/5 p-4 [&_dd]:text-right [&_dd]:font-semibold [&_dt]:text-muted-foreground">
            <dt>Approved by</dt>
            <dd>{row.name}</dd>
            <dt>Shop</dt>
            <dd>{branch}</dd>
            {decision?.requester && (
              <>
                <dt>Requested by</dt>
                <dd>{decision.requester}</dd>
              </>
            )}
            {decision?.requested != null && (
              <>
                <dt>Requested</dt>
                <dd>{amount(decision.requested)}</dd>
              </>
            )}
            {decision?.limit != null && (
              <>
                <dt>Cashier limit</dt>
                <dd>{amount(decision.limit)}</dd>
              </>
            )}
            {decision?.granted != null && (
              <>
                <dt>Granted</dt>
                <dd>{amount(decision.granted)}</dd>
              </>
            )}
            <dt>Method</dt>
            <dd>
              {row.method}
              {row.offline && " · Offline"}
            </dd>
          </dl>
          {decision?.note && (
            <p className="whitespace-pre-wrap">
              <span className="text-muted-foreground">Decision note </span>
              {decision.note}
            </p>
          )}
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Approval log ID · {row.id}</p>
        </div>
        <footer>
          <DialogClose asChild>
            <Button variant="outline">Done</Button>
          </DialogClose>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

export function ApprovalHistoryPanel({
  revision,
  storeId,
  allBranches,
  stores,
}: {
  revision: number;
  storeId: string;
  allBranches: boolean;
  stores: readonly { id: string; name: string }[];
}) {
  const { user, isAdmin } = useAuth();
  const local = effectiveDatabaseMode() === "local" && !isManagementDevice();
  const identity = JSON.stringify([
    user?.staffId,
    isAdmin,
    local,
    storeId,
    allBranches,
    user?.permissions,
  ]);
  const [loaded, setLoaded] = useState("");
  const generation = useRef(0);
  const [rows, setRows] = useState<Row[]>([]);
  const [cursor, setCursor] = useState<Cursor>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function read(position: Cursor) {
    if (!allBranches && !storeId) throw new Error("Select a branch to view approval history.");
    if (!user?.staffId) throw new Error("Sign in to view approvals.");
    if (!local) {
      const page = await listApprovalHistory({
        data: { ...(await getPosCallerAuth()), storeId, allBranches, cursor: position },
      });
      if (page.reviewer !== user.staffId || page.admin !== isAdmin || !Array.isArray(page.rows)) {
        throw new Error("Approval access changed. Sign in again to refresh your history.");
      }
      return page.rows;
    }
    const result = await routedQueryWithSource("authorization_log", {
      columns:
        "id,action_key,mode_used,authorized_by,authorizer_role,store_id,terminal_id,outcome,detail,created_at",
      match: { outcome: "approved", ...(!allBranches ? { store_id: storeId } : {}) },
      orderBy: { column: "created_at", ascending: false },
      limit: SIZE,
      ...(position
        ? { cursor: { column: "created_at", value: position.ts, id: position.id } }
        : {}),
    });
    if (result.source !== "local") throw new Error("Local approval history is unavailable.");
    if (!isAdmin && result.rows.some((row) => row.authorized_by !== user.staffId))
      throw new Error("Approval access changed. Refresh your history.");
    return result.rows.map((row) => ({
      id: String(row.id),
      created_at: String(row.created_at),
      action_key: String(row.action_key),
      store_id: String(row.store_id),
      ...approvalHistorySummary(row),
    }));
  }
  useEffect(() => {
    const current = ++generation.current;
    let live = true;
    setBusy(true);
    setError("");
    setRows([]);
    setMore(false);
    setCursor(null);
    void read(null)
      .then((page) => {
        if (!live) return;
        setLoaded(identity);
        setRows(page);
        setCursor(nextCursor(page, "created_at", SIZE));
        setMore(page.length === SIZE);
      })
      .catch((e) => {
        if (live) setError(e instanceof Error ? e.message : "Could not load approval history");
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
      generation.current = current + 1;
    };
    // read is intentionally captured for this exact branch/open revision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, revision]);
  async function older() {
    if (busy || !cursor) return;
    const current = generation.current;
    setBusy(true);
    try {
      const page = await read(cursor);
      if (current !== generation.current) return;
      setRows((previous) => [
        ...new Map([...previous, ...page].map((row) => [String(row.id), row])).values(),
      ]);
      setCursor(nextCursor(page, "created_at", SIZE));
      setMore(page.length === SIZE);
      setError("");
    } catch (e) {
      if (current !== generation.current) return;
      setRows([]);
      setMore(false);
      setError(e instanceof Error ? e.message : "Could not load older approvals");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const history = useListSearch(
    loaded === identity ? rows : [],
    {
      "Bill or ticket": (r) => r.reference,
      Shop: (r) => (r.store_id ? branchDisplayName(stores, r.store_id) : "All branches"),
      "Approved by": (r) => r.name,
      Action: (r) =>
        AUTH_ACTION_LABEL[String(r.action_key)] ?? String(r.action_key).replaceAll("_", " "),
      "Requested by": (r) => r.decision?.requester,
      Granted: (r) => r.decision?.granted,
      Date: (r) => formatDateTime(new Date(r.created_at)),
      Method: (r) => [r.method, r.offline ? "Offline" : "Online"],
    },
    { name: "Approval history", scope: identity, hint: "loaded approvals" },
  );
  return (
    <section aria-label="Approval history" aria-busy={busy}>
      <div className="approval-tools">
        <div className="min-w-0 flex-[1_1_22rem]">{history.controls}</div>
        <p className="text-xs text-muted-foreground">
          {isAdmin ? "Your permitted shops" : "Only bills you approved"} ·{" "}
          {local ? "This till" : "Online history"}
        </p>
      </div>
      {error && (
        <p role="alert" className="p-4 text-sm text-destructive">
          {error}
        </p>
      )}
      {!!history.results.length && (
        <div className="approval-scroll" tabIndex={0} role="region" aria-label="Approved bills">
          <div className="approval-row approval-head">
            {["Action", "Approved by", "Shop", "Date"].map((label) => (
              <span key={label} className="list-heading">
                {label}
                {history.lens(label)}
              </span>
            ))}
            <span className="approval-action" aria-hidden="true" />
          </div>
          {history.results.map((row) => {
            const branch = row.store_id ? branchDisplayName(stores, row.store_id) : "All branches";
            const action =
              AUTH_ACTION_LABEL[String(row.action_key)] ??
              String(row.action_key).replaceAll("_", " ");
            return (
              <article key={row.id} className="approval-row hover:bg-primary/5">
                <div className="flex items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <ClipboardCheck className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <p className="font-semibold">{action}</p>
                    <p className="text-xs text-muted-foreground">{row.reference}</p>
                    {row.decision?.requester && (
                      <p className="text-xs text-muted-foreground">
                        Requested by {row.decision.requester}
                      </p>
                    )}
                  </div>
                </div>
                <div>
                  <p className="font-medium">
                    <span className="sr-only">Approved by </span>
                    {row.name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {row.method} {row.offline && <Badge variant="outline">Offline</Badge>}
                  </p>
                </div>
                <div>{branch}</div>
                <time className="text-xs text-muted-foreground" dateTime={row.created_at}>
                  {formatDateTime(new Date(row.created_at))}
                </time>
                <div className="approval-action">
                  <HistoryDetails row={row} action={action} branch={branch} />
                </div>
              </article>
            );
          })}
        </div>
      )}
      {!error && !history.results.length && (
        busy || loaded !== identity ? <LoadingSkeleton label="Loading approvals…" /> :
        <p role="status" className="py-10 text-center text-sm text-muted-foreground">
          {history.active ? "No matches in loaded approvals." : "No completed approvals in this scope."}
        </p>
      )}
      {more && loaded === identity && (
        <div className="border-t p-3 text-center">
          <Button variant="outline" disabled={busy} onClick={() => void older()}>
            Load older approvals
          </Button>
        </div>
      )}
    </section>
  );
}
