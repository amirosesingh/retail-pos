import { ArrowLeftRight } from "lucide-react";
import type { ProfitBasis, ProfitReport } from "@/lib/profit-report";
import { formatMoney } from "@/lib/currency";
import { FinancialInfoTip, GrossProfitInfo } from "./FinancialInfo";

type Coverage = Pick<ProfitReport, "count" | "included" | "totals"> & Partial<Pick<ProfitReport, "supplemented" | "corrected">>;
type Pricing = { basis: ProfitBasis; setBasis: (value: ProfitBasis) => void };

export function ProfitCoverage({ report, label }: { report: Coverage; label?: string }) {
  if (!report.count || (!label && !report.corrected?.size && !report.supplemented?.size && report.included === report.count)) return null;
  return <p role="status" className="my-2 text-xs leading-relaxed text-muted-foreground">
    {label && <>{label} · </>}
    {report.included === report.count ? "Profit" : report.included ? "Partial profit" : "Profit unavailable"}
    {" · "}{report.included} of {report.count} bills have recorded costs.
    {!!report.corrected?.size && ` ${report.corrected.size} include administrator corrections.`}
    {!!report.supplemented?.size && ` ${report.supplemented.size} use the first recorded purchase cost for missing lines.`}
    {report.included < report.count && " Sales include all bills."}
  </p>;
}

function ProfitBasisControl({ basis, setBasis, label, value }: Pricing & { label: string; value: string }) {
  const total = basis === "total";
  const active = total ? "Total unit cost (est.)" : "Purchase cost";
  const next = total ? "Purchase cost" : "Total unit cost";
  // The spanning child supplies the full touch area, so the label itself
  // does not need the default phone button height.
  return <button type="button" data-profit-toggle="" aria-pressed={total} style={{ minHeight: 0 }}
    aria-label={`${label} · ${value} · ${active}. Switch to ${next}`}
    title={`Switch to ${next}`} onClick={() => setBasis(total ? "purchase" : "total")}
    className="group inline-flex cursor-pointer items-center gap-1 text-left font-medium text-primary focus-visible:outline-none">
    <span aria-hidden="true" className="absolute inset-0 rounded-2xl group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-ring" />
    <ArrowLeftRight aria-hidden="true" className="size-3.5 shrink-0" />
    {active}
  </button>;
}

/** One tap target across the card. The information button remains independent. */
export function GrossProfitCard({ label, report, showMargin, basis, setBasis }: Pricing & {
  label: string; report: Coverage; showMargin?: boolean;
}) {
  const { revenue, cogs, profit, marginPct } = report.totals;
  const value = report.included ? formatMoney(profit) : "Unavailable";
  return <div className="summary-card report-stat relative flex h-full min-w-0 flex-col rounded-2xl border border-border bg-card p-5 transition-colors hover:border-primary/50">
    <div className="flex min-h-10 items-center justify-between gap-1 [&_button]:relative [&_button]:z-10">
      <p className="text-sm font-medium text-muted-foreground" title={label}>
        {label === "Gross profit today" ? "Gross profit" : label}
      </p>
      <FinancialInfoTip label={label}>
        {report.included ? <GrossProfitInfo basis={basis} revenue={revenue} cost={cogs} profit={profit}
          marginPct={revenue > 0 ? marginPct : undefined} /> : <p>No confirmed costs for this selection.</p>}
      </FinancialInfoTip>
    </div>
    <p aria-live="polite" className="numeric mt-auto min-w-0 text-2xl font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">
      {value}
    </p>
    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-5 text-muted-foreground">
      <ProfitBasisControl basis={basis} setBasis={setBasis} label={label} value={value} />
      {showMargin && revenue > 0 && <span>{marginPct.toFixed(1)}% margin</span>}
    </p>
  </div>;
}
