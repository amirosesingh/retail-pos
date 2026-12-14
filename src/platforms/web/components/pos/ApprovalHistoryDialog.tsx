import { useListSearch } from "@/platforms/web/components/pos/ListSearch";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
  id: string; store_id: string; action_key: string; created_at: string;
};
export function ApprovalHistoryDialog({
  open,
  onOpenChange,
  storeId,
  allBranches,
  stores,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  allBranches: boolean;
  stores: readonly { id: string; name: string }[];
}) {
  const { user, isAdmin } = useAuth();
  const local = effectiveDatabaseMode() === "local" && !isManagementDevice();
  const identity = JSON.stringify([user?.staffId, isAdmin, local, storeId, allBranches, user?.permissions]);
  const [loaded, setLoaded] = useState("");
  const generation = useRef(0);
  const [rows, setRows] = useState<Row[]>([]);
  const [cursor, setCursor] = useState<Cursor>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  async function read(position: Cursor) {
    if (!allBranches && !storeId) throw new Error("Select a branch to view approval history.");
    if (!user?.staffId) throw new Error("Sign in to view approvals.");
    if (!local) {
      const page = await listApprovalHistory({ data: { ...await getPosCallerAuth(), storeId, allBranches, cursor: position } });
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
    if (!isAdmin && result.rows.some(row => row.authorized_by !== user.staffId)) throw new Error("Approval access changed. Refresh your history.");
    return result.rows.map(row => ({
      id: String(row.id), created_at: String(row.created_at), action_key: String(row.action_key),
      store_id: String(row.store_id), ...approvalHistorySummary(row),
    }));
  }
  useEffect(() => {
    const current = ++generation.current;
    if (!open) return;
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
  }, [open, identity, revision]);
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
      setRows([]); setMore(false);
      setError(e instanceof Error ? e.message : "Could not load older approvals");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const history=useListSearch(loaded===identity?rows:[],{
    "Bill or ticket": r=>r.reference,
    Shop:r=>r.store_id?branchDisplayName(stores,r.store_id):"All branches",
    "Approved by":r=>r.name,
    Action:r=>AUTH_ACTION_LABEL[String(r.action_key)]??String(r.action_key).replaceAll("_"," "),
    Date:r=>formatDateTime(new Date(r.created_at)),
    Method:r=>[r.method,r.offline?"Offline":"Online"],
  },{name:"Approval history",scope:identity+String(open),hint:"loaded approvals"});
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Approval history</DialogTitle>
        </DialogHeader>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {isAdmin ? "Approvals across your permitted shops" : "Only bills you approved"} · {local ? "This till" : "Online history"}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => setRevision((x) => x + 1)}
          >
            Refresh
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {history.controls}
        <Table clientDataControls={false}>
          <TableHeader>
            <TableRow>
              {["Bill or ticket", "Shop", "Approved by", "Action"].map((title) => (
                <TableHead key={title}><span className="list-heading">{title}{history.lens(title)}</span></TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {loaded === identity && history.results.map((row) => {
              return (
                <TableRow key={String(row.id)}>
                  <TableCell>
                    <strong>{row.reference}</strong>
                    <div className="text-xs text-muted-foreground">{formatDateTime(new Date(row.created_at))}</div>
                  </TableCell>
                  <TableCell>{row.store_id ? branchDisplayName(stores, row.store_id) : "All branches"}</TableCell>
                  <TableCell>
                    {row.name}
                    <div className="text-xs text-muted-foreground">{row.method}</div>
                    {row.offline && (
                      <Badge variant="outline" className="ml-2">
                        Offline
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {AUTH_ACTION_LABEL[String(row.action_key)] ??
                      String(row.action_key).replaceAll("_", " ")}
                  </TableCell>
                </TableRow>
              );
            })}
            {!error && (!history.results.length || loaded !== identity) && (
              <TableRow>
                <TableCell colSpan={4} className="text-center text-muted-foreground">
                  {busy ? "Loading…" : history.active ? "No matches in loaded approvals." : "No completed approvals in this scope."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        {more && loaded === identity && (
          <Button variant="outline" disabled={busy} onClick={() => void older()}>
            Load older approvals
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
