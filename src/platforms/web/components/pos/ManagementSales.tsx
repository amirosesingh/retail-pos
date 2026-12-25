import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { canonicalBranchId } from "@/lib/branch-id";
import { dailyViews } from "@/lib/daily-sales-visibility";
import { managementSales } from "@/lib/management-sales";
import { type TradingWindow, periodLabel } from "@/lib/home-trading";
import { money, usePos } from "@/lib/pos-store";
import { firstCosts, type ProfitBasis } from "@/lib/profit-report";
import { effectiveTimeZone, formatDate } from "@/lib/time-zone";
import type { useReportSales } from "@/lib/use-report-sales";
import { useReportSheet } from "@/lib/use-report-sheet";
import { useAuth } from "@/lib/pos-auth";
import { DailyDialog, DailyExport, type DailyDetail } from "./DailySalesDetails";
import { GrossProfitCard, ProfitCoverage } from "./ProfitBasisControl";
import { useReportVisibility } from "./use-report-visibility";
import { type useSalesView } from "./use-sales-view";
import { TablePagination, usePagination } from "./TablePagination";

type Props = {
  view: ReturnType<typeof useSalesView>;
  locations: { id: string; name: string }[];
  period: TradingWindow;
  history: ReturnType<typeof useReportSales>;
  pricing: { basis: ProfitBasis; setBasis: (basis: ProfitBasis) => void };
};

/** Explicit filtered Home view. It never passes selected amounts into the
 * regular dashboards, lifetime totals, payment charts or customer receipts. */
export default function ManagementSales({ view, locations, period, history, pricing }: Props) {
  const { staff, mode } = view;
  const { state, ready } = usePos();
  const { can } = useAuth();
  const zone = effectiveTimeZone();
  const sheet = useReportSheet();
  const ids = useMemo(() => locations.map((s) => canonicalBranchId(s.id)), [locations]);
  const names = new Map(locations.map((s) => [canonicalBranchId(s.id), s.name]));
  const { rules, error, retry } = useReportVisibility(staff, ids, "view", history.sales);
  const cost = ready && can("can_view_cost_margin");
  const evidence = useMemo(
    () => (cost ? firstCosts(state.products) : undefined),
    [state.products, cost],
  );
  const group = useMemo(
    () =>
      staff && mode !== "all" && rules && !history.loading && !history.error
        ? managementSales(
            history.sales,
            ids,
            period,
            zone,
            mode,
            rules,
            cost ? [pricing.basis, state.settings.integrations.totalUnitCost, evidence] : undefined,
          )
        : null,
    [
      staff,
      mode,
      history.sales,
      history.loading,
      history.error,
      ids,
      period,
      zone,
      rules,
      cost,
      pricing.basis,
      state.settings.integrations.totalUnitCost,
      evidence,
    ],
  );
  const [opened, setOpened] = useState<{
    branch: string;
    day: string;
    kind: DailyDetail["kind"];
  }>();
  const pages = usePagination(group?.rows ?? [], 14);
  if (!staff || mode === "all") return null;
  if (!ids.length) return <p role="status">Choose an authorized shop.</p>;
  if (error || history.error)
    return (
      <p role="alert">
        {error || history.error}{" "}
        <Button size="sm" onClick={error ? retry : history.refresh}>
          Retry
        </Button>
      </p>
    );
  if (!rules || history.loading) return <p role="status">Checking sales for this view…</p>;
  if (!group)
    return (
      <p role="alert">Check item details and size counts. Filtered totals and exports are unavailable.</p>
    );
  const { summary, rows, profit } = group;
  const max = rows.reduce((n, r) => Math.max(n, Math.abs(r.day.shown.amount)), 1);
  const active =
    opened && rows.find((row) => row.branch === opened.branch && row.day.day === opened.day);
  const scope = history.refreshing || !can("can_export_reports") ? null : group;
  const name = [
    mode === "visible" ? "exclude-hidden" : "hidden-only",
    period.from,
    period.start,
    period.to,
    period.end,
  ]
    .join("-")
    .replaceAll(":", "");
  return (
    <section className="space-y-3" aria-label="Filtered sales summary">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">Filtered sales · {dailyViews[mode]}</h2>
          <p className="text-xs text-muted-foreground">
            {periodLabel(period)} · {zone} · {money(summary.before)} before filter ·{" "}
            {money(summary.excluded)} excluded
          </p>
        </div>
        <DailyExport
          scope={rows.length ? scope : null}
          name={"management-sales-" + name}
          label="Export days"
          rows={() =>
            sheet("routes/reports.daily#1", rows, {
              Date: (r) => r.day.day + " · " + names.get(r.branch),
              Bills: (r) => r.day.shown.count,
              "Total sales": (r) => r.day.shown.amount,
              "Before filter": (r) => r.day.shown.before,
              "Excluded amount": (r) => r.day.shown.excluded,
              "Net units": (r) => r.day.shown.units,
            })
          }
        />
      </div>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {[
          ["Sales shown", money(summary.amount)],
          ["Bills", summary.count],
          ["Net units", summary.units],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-2xl border bg-card p-4">
            <p className="text-sm text-muted-foreground">{label}</p>
            <strong className="text-xl tabular-nums [overflow-wrap:anywhere]">{value}</strong>
          </div>
        ))}
        {profit && <GrossProfitCard label="Gross profit" {...pricing} report={profit} showMargin />}
      </div>
      {profit && <ProfitCoverage report={profit} />}
      <div className="divide-y rounded-2xl border bg-card">
        <h3 className="p-3 font-medium">Sales by day and shop</h3>
        {!rows.length && <p className="p-3 text-sm">No sales in this period.</p>}
        {pages.pageItems.map(({ day, branch }) => (
          <div
            key={JSON.stringify([branch, day.day])}
            className="flex flex-wrap items-center gap-2 p-3 text-sm"
          >
            <div className="min-w-0 flex-1 basis-44">
              <div className="flex flex-wrap justify-between gap-1">
                <span className="break-words">
                  {formatDate(day.day)} · {names.get(branch)}
                </span>
                <strong>{money(day.shown.amount)}</strong>
              </div>
              <div className="my-1 h-2 rounded-full bg-muted">
                <div
                  className={
                    "h-full rounded-full " +
                    (day.shown.amount < 0 ? "bg-destructive" : "bg-primary")
                  }
                  style={{ width: (Math.abs(day.shown.amount) / max) * 100 + "%" }}
                />
              </div>
              <span className="text-xs text-muted-foreground">
                {money(day.shown.before)} before filter · {money(day.shown.excluded)} excluded
              </span>
            </div>
            <div className="flex flex-wrap gap-1">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setOpened({ day: day.day, branch, kind: "bills" })}
              >
                Bills ({day.shown.count})
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setOpened({ day: day.day, branch, kind: "items" })}
              >
                Items ({day.shown.units})
              </Button>
            </div>
          </div>
        ))}
      </div>
      {pages.total > 14 && (
        <TablePagination
          {...pages}
          label="shop days"
          onPage={pages.setPage}
          onPageSize={pages.setPageSize}
        />
      )}
      {active && opened && (
        <DailyDialog
          detail={opened.kind === "items" ? { kind: "items" } : { kind: "bills", day: opened.day }}
          close={() => setOpened(undefined)}
          mode={mode}
          selector={<p className="text-sm">{names.get(opened.branch)}</p>}
          warning={null}
          totals={active.day.shown}
          days={[active.day]}
          zone={zone}
          range={formatDate(opened.day)}
          exportScope={scope}
          exportName={name + "-" + opened.branch + "-" + opened.day}
        />
      )}
    </section>
  );
}
