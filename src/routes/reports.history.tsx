import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { useReportSheet } from "@/lib/use-report-sheet";
import { ReportTable as Table } from "@/platforms/web/components/pos/report-kit";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { pageDataScope } from "@/lib/page-data-cache";
import { reportSalesBounds } from "@/lib/report-sales-bounds";
import { effectiveTimeZone } from "@/lib/time-zone";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { ReportHeader } from "@/platforms/web/components/pos/report-kit";
import { defaultRange, inRange, stamp } from "@/lib/report-date-range";
import { adminAccessToken } from "@/lib/admin-session";
import { listSystemAudit } from "@/lib/system-audit-client";
import { auditReportFields } from "@/lib/audit-report-format";
import { useAuth } from "@/lib/pos-auth";

export const Route = createFileRoute("/reports/history")({
  head: () => ({
    meta: [
      { title: "Edit History & Audit Trail — Retail" },
      {
        name: "description",
        content:
          "Permanent record of price overrides, voids, discounts, shift edits, account changes and sign-in attempts with actor, terminal and timestamp.",
      },
      { property: "og:title", content: "Edit History & Audit Trail — Retail" },
      {
        property: "og:description",
        content: "History of recorded actions and unverified client reports.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: EditHistoryReport,
});

type Row = {
  id: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  action_type: string;
  entity_affected: string | null;
  entity_id: string | null;
  old_value: string | null;
  new_value: string | null;
  terminal_id: string | null;
  store_id: string | null;
  note: string | null;
  created_at: string;
};

function EditHistoryReport() {
  const sheet = useReportSheet();
  const { can, user, ready } = useAuth();
  const allowed = ready && !!user && can("can_view_audit_trail");
  const [q, setQ] = useState("");
  const init = defaultRange(30);
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);

  const zone = effectiveTimeZone();
  const valid = !!from && !!to && from <= to;
  const history = useQuery({
    queryKey: ["report-edit-history", pageDataScope(user), from, to, zone],
    meta: { tables: ["system_audit_logs"] },
    enabled: allowed && valid,
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const accessToken = await adminAccessToken();
      if (!accessToken) throw new Error("Sign in with a supervisor or administrator account to view edit history.");
      signal.throwIfAborted();
      const { start, end } = reportSalesBounds(from, to, zone);
      const period = { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
      const res = await listSystemAudit({ data: { accessToken, limit: 501, period } });
      signal.throwIfAborted();
      if (!res.ok) throw new Error(res.error ?? "Could not load the edit history");
      if (!Array.isArray(res.rows)) throw new Error("Edit history is unavailable. Try refreshing.");
      return res.rows as Row[];
    },
  });
  const loading = history.isFetching || (valid && history.isPending);
  const error = history.error?.message;
  const rows = useMemo(() => history.data?.slice(0, 500) ?? [], [history.data]);
  const limited = (history.data?.length ?? 0) > 500;
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const dated = rows.filter((r) => inRange(r.created_at, from, to));
    if (!needle) return dated;
    return dated.filter((r) => {
      const display = auditReportFields(r);
      return [
        r.actor_name,
        r.actor_id,
        r.actor_role,
        r.action_type,
        r.entity_affected,
        r.entity_id,
        r.note,
        r.old_value,
        r.new_value,
        display.requestedBy,
        display.approvedBy,
        display.purpose,
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [rows, q, from, to]);

  const page = usePagination(filtered);

  const downloadReport = useReportDownload(
    [from, to, q, zone, allowed, !!error],
    filtered,
  );
  const exportCsv = () => {
    const changes = filtered.map(row => ({ row, display: auditReportFields(row) }));
    downloadReport("edit-history", sheet("routes/reports.history#1", changes, {
      When: r => stamp(r.row.created_at),
      "Requested by": r => r.display.requestedBy || "—",
      "Approved / acted by": r => [r.display.approvedBy, r.row.actor_role].filter(Boolean).join(" · "),
      Action: r => [r.display.action, r.display.outcome].filter(Boolean).join(" · "),
      Method: r => r.display.method,
      "Where / reference": r => [r.display.location, r.display.reference, r.display.requestedAmount].filter(Boolean).join(" · "),
      "Purpose / details": r => r.display.purpose,
      Terminal: r => r.row.terminal_id?.slice(0, 8) || "—",
    }));
  };

  if (!allowed) {
    return (
      <AppShell>
        <div className="p-6 text-sm text-destructive">
          Permission required to view audit history.
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="pos-page-container">
        <ReportHeader
          search={{ id: "history-search", label: "Search changes", placeholder: "Person, action or reference", value: q, onChange: setQ }}
          title="Edit History"
          subtitle={`Recorded actions and unverified client reports · ${zone}`}
          from={from}
          to={to}
          onFrom={setFrom}
          onTo={setTo}
          onExport={valid && !loading && !error && !limited && filtered.length ? exportCsv : undefined}
        >
          <Button variant="outline" onClick={() => void history.refetch()} disabled={loading || !valid}>
            Refresh
          </Button>
        </ReportHeader>

        {limited && !loading && !error && <p role="status" className="text-sm text-muted-foreground">
          Showing the latest 500 changes in this period. Narrow the dates to see earlier changes or export.
        </p>}
        {!valid ? <p role="status">Choose a valid date range.</p> : loading && !history.data ? (
          <LoadingSkeleton label="Loading the edit history…" />
        ) : error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : !filtered.length ? (
          <p className="text-sm text-muted-foreground">No recorded actions match these filters.</p>
        ) : (
          <>
            <div className="overflow-x-auto rounded-2xl border border-border bg-card">
              <Table tableId="routes/reports.history#1" aria-label="Recorded changes" resultCount={filtered.length}>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Requested by</TableHead>
                    <TableHead>Approved / acted by</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead>Where / reference</TableHead>
                    <TableHead>Purpose / details</TableHead>
                    <TableHead>Terminal</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.pageItems.map((r) => {
                    const display = auditReportFields(r);
                    return (
                      <TableRow key={r.id}>
                        <TableCell className="whitespace-nowrap text-sm">
                          {stamp(r.created_at)}
                        </TableCell>
                        <TableCell className="text-sm">{display.requestedBy || "—"}</TableCell>
                        <TableCell className="text-sm">
                          <div className="font-medium">{display.approvedBy}</div>
                          {r.actor_role ? (
                            <Badge variant="outline" className="mt-1">
                              {r.actor_role}
                            </Badge>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-sm">
                          <div>{display.action}</div>
                          {display.outcome ? (
                            <Badge variant="outline" className="mt-1">
                              {display.outcome}
                            </Badge>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-sm">{display.method}</TableCell>
                        <TableCell className="text-sm">
                          <div>{display.location}</div>
                          <div className="text-muted-foreground">{display.reference}</div>
                          {display.requestedAmount ? (
                            <div className="text-muted-foreground">
                              Value: {display.requestedAmount}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="max-w-[26rem] text-sm text-muted-foreground">
                          <div className="text-foreground">{display.purpose}</div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {r.terminal_id ? r.terminal_id.slice(0, 8) : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <TablePagination
              page={page.page}
              pageCount={page.pageCount}
              pageSize={page.pageSize}
              total={page.total}
              from={page.from}
              to={page.to}
              label="entries"
              onPage={page.setPage}
              onPageSize={page.setPageSize}
            />
          </>
        )}
      </div>
    </AppShell>
  );
}
