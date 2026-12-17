import { money } from "@/lib/pos-store";
import type { reportBillCoverage } from "@/lib/report-bill-coverage";

export function ReportItemNotice({ coverage }: {
  coverage: Pick<ReturnType<typeof reportBillCoverage>, "missing" | "unallocated">;
}) {
  if (!coverage.missing) return null;
  return <p role="status" className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm">
    <strong>{coverage.missing} {coverage.missing === 1 ? "bill has" : "bills have"} no item details.</strong>
    {" "}Recorded revenue includes {money(coverage.unallocated)} that cannot be assigned to products.
    Item results cover recorded lines only. Affected profit and margin totals are unavailable.
  </p>;
}
