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

export const Route = createFileRoute("/reports/catalog")({
  head: () => ({
    meta: [
      { title: "Catalog Change History — Retail" },
      {
        name: "description",
        content:
          "Audit of every product added, renamed, repriced or restocked, with the staff member responsible and the exact time.",
      },
      { property: "og:title", content: "Catalog Change History — Retail" },
      { property: "og:description", content: "Product and stock edit history with timestamps." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: CatalogReport,
});

function CatalogReport() {
  const sheet = useReportSheet();
  const { can } = useAuth();
  const readAudit = can("can_view_audit_trail");
  const logs = useAuditLogs(readAudit || undefined);
  const auditWitness = useAuditHistoryPresentation();
  const init = defaultRange(90);
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const [q, setQ] = useState("");

  const rows = useMemo(
    () =>
      logs
        .filter((l) => l.category === "inventory" && inRange(l.at, from, to))
        .filter((l) => {
          const needle = q.trim().toLowerCase();
          return (
            !needle ||
            l.action.toLowerCase().includes(needle) ||
            JSON.stringify(l.details).toLowerCase().includes(needle)
          );
        }),
    [logs, from, to, q],
  );

  const created = rows.filter((l) => /added|created|import/i.test(l.action)).length;
  const priced = rows.filter((l) => /price/i.test(l.action)).length;
  const stocked = rows.filter((l) => /stock|received/i.test(l.action)).length;
  const pager = usePagination(rows);

  const downloadReport = useReportDownload(
    [from, to, q, readAudit],
    rows,
  );
  return (
    <AppShell>
      <div className="pos-page-container">
        <ReportHeader
          search={{ label: "Search catalogue changes", placeholder: "Product, SKU or price", value: q, onChange: setQ }}
          title="Catalog Changes"
          subtitle={readAudit
            ? "Recent product, price and stock changes by staff member. Activity includes up to 2,000 recent saved events plus local entries."
            : "Recent product, price and stock changes by staff member. Activity is limited to this device."}
          from={from}
          to={to}
          onFrom={setFrom}
          onTo={setTo}
          onExport={() =>
            downloadReport("catalog-changes", sheet("routes/reports.catalog#1", rows, {
              Time: l => stamp(l.at),
              Staff: l => [l.staffName, l.role].filter(Boolean).join(" · "),
              Action: l => l.action,
              "What changed": l => describeLog(l),
            }))
          }
        >
        </ReportHeader>

        <ConfirmedMetricCards label="Catalogue activity totals" scope={JSON.stringify([from,to,q])} ready={true} auditWitness={auditWitness}>
          <StatCard label="Changes" metricValue={rows.length} value={String(rows.length)} />
          <StatCard label="Products added" metricValue={created} value={String(created)} />
          <StatCard label="Price edits" metricValue={priced} value={String(priced)} />
          <StatCard label="Stock movements" metricValue={stocked} value={String(stocked)} />
        </ConfirmedMetricCards>

        <div className="rounded-2xl border border-border bg-card">
          <Table tableId="routes/reports.catalog#1" aria-label="Catalogue changes" resultCount={rows.length}>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Staff</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>What changed</TableHead>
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
                    No catalog changes recorded in this window.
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
            label="changes"
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        </div>
      </div>
    </AppShell>
  );
}
