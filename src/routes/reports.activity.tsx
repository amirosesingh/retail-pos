import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { useReportSheet } from "@/lib/use-report-sheet";
import { useAuth } from "@/lib/pos-auth";
import { ConfirmedMetricCards } from "@/platforms/web/components/pos/ConfirmedMetricCards";
import { ReportTable as Table } from "@/platforms/web/components/pos/report-kit";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Badge } from "@/components/ui/badge";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { useAuditHistoryPresentation, useAuditLogs } from "@/lib/audit-log";
import { describeLog } from "@/lib/audit-format";
import { ReportHeader, StatCard } from "@/platforms/web/components/pos/report-kit";
import { defaultRange, inRange, stamp } from "@/lib/report-date-range";

export const Route = createFileRoute("/reports/activity")({
  head: () => ({
    meta: [
      { title: "Register Activity Report — Retail" },
      {
        name: "description",
        content:
          "Timeline of till operations: orders held and resumed, carts voided, bills split, refunds and drawer opens with timestamps.",
      },
      { property: "og:title", content: "Register Activity Report — Retail" },
      { property: "og:description", content: "Terminal operation timeline with full timestamps." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ActivityReport,
});

const REGISTER = new Set(["sale", "payment", "refund", "drawer", "discount"]);

function ActivityReport() {
  const sheet = useReportSheet();
  const { can } = useAuth();
  const readAudit = can("can_view_audit_trail");
  const logs = useAuditLogs(readAudit || undefined);
  const auditWitness = useAuditHistoryPresentation();
  const init = defaultRange(7);
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const [q, setQ] = useState("");

  const rows = useMemo(
    () =>
      logs
        .filter((l) => REGISTER.has(l.category) && inRange(l.at, from, to))
        .filter((l) => {
          const needle = q.trim().toLowerCase();
          return (
            !needle ||
            l.action.toLowerCase().includes(needle) ||
            l.staffName.toLowerCase().includes(needle) ||
            JSON.stringify(l.details).toLowerCase().includes(needle)
          );
        }),
    [logs, from, to, q],
  );

  const count = (re: RegExp) => rows.filter((l) => re.test(l.action)).length;
  const pager = usePagination(rows);

  const downloadReport = useReportDownload(
    [from, to, q, readAudit],
    rows,
  );
  return (
    <AppShell>
      <div className="pos-page-container">
        <ReportHeader
          search={{ label: "Search register activity", placeholder: "Hold, void, split or receipt number", value: q, onChange: setQ }}
          title="Register Activity"
          subtitle={readAudit
            ? "Recent register activity by staff member and time. Activity includes up to 2,000 recent saved events plus local entries."
            : "Recent register activity by staff member and time. Activity is limited to this device."}
          from={from}
          to={to}
          onFrom={setFrom}
          onTo={setTo}
          onExport={() =>
            downloadReport("register-activity", sheet("routes/reports.activity#1", rows, {
              Time: l => stamp(l.at),
              Staff: l => [l.staffName, l.role].filter(Boolean).join(" · "),
              Action: l => l.action,
              "What happened": l => describeLog(l),
            }))
          }
        >
        </ReportHeader>

        <ConfirmedMetricCards label="Register activity totals" scope={JSON.stringify([from,to,q])} ready={true} auditWitness={auditWitness}>
          <StatCard label="Events" metricValue={rows.length} value={String(rows.length)} />
          <StatCard label="Orders held" metricValue={count(/hold/i)} value={String(count(/hold/i))} />
          <StatCard label="Carts voided" metricValue={count(/void/i)} value={String(count(/void/i))} />
          <StatCard label="Bills split" metricValue={count(/split/i)} value={String(count(/split/i))} />
        </ConfirmedMetricCards>

        <div className="rounded-2xl border border-border bg-card">
          <Table tableId="routes/reports.activity#1" aria-label="Register events" resultCount={rows.length}>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Staff</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>What happened</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pager.pageItems.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="numeric whitespace-nowrap text-sm">{stamp(l.at)}</TableCell>
                  <TableCell>
                    {l.staffName}
                    <Badge variant="outline" className="ml-2 text-xs capitalize">
                      {l.role}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-medium">{l.action}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{describeLog(l)}</TableCell>
                </TableRow>
              ))}
              {!rows.length && (
                <TableRow>
                  <TableCell
                    colSpan={4}
                    className="py-10 text-center text-sm text-muted-foreground"
                  >
                    No register activity in this window.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          <TablePagination
            page={pager.page}
            pageCount={pager.pageCount}
            pageSize={pager.pageSize}
            total={pager.total}
            from={pager.from}
            to={pager.to}
            label="events"
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        </div>
      </div>
    </AppShell>
  );
}
