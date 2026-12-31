import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { useMemo } from "react";
import type { Sale } from "@/core/types/pos-types";
import { canonicalBranchId } from "@/lib/branch-id";
import { money } from "@/lib/pos-store";
import { Button } from "@/components/ui/button";
import { HomeBills } from "./HomeBills";
import { FinancialBreakdown } from "./FinancialInfo";

/** Only mounted for the open card. The parent owns the authorized period,
 * report and cost policy. HomeBills independently enforces receipt access. */
export function HomeCardBreakdown({
  sales,
  ids,
  period,
  net,
  profit,
  focus,
  cluster,
  pending,
}: {
  sales?: Sale[];
  ids?: string[];
  period: string;
  net?: number;
  profit?: number;
  focus?: () => void;
  cluster?: boolean;
  pending?: boolean;
}) {
  const bills = useMemo(() => {
    if (!sales) return undefined;
    const selected = ids && new Set(ids.map(canonicalBranchId));
    return sales.filter(
      (s) => !s.refunded && (!selected || selected.has(canonicalBranchId(s.storeId))),
    );
  }, [sales, ids]);
  const rows: [string, string][] = [];
  if (bills) {
    const amount = bills.reduce((sum, sale) => sum + sale.total, 0);
    rows.push(["Sales collected", money(amount)], ["Bills", String(bills.length)]);
    if (bills.length) rows.push(["Average collected", money(amount / bills.length)]);
  }
  if (net !== undefined) rows.push(["Net sales", money(net)]);
  if (profit !== undefined) rows.push(["Gross profit", money(profit)]);
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{period}</p>
      {!!rows.length && <FinancialBreakdown rows={rows} />}
      {pending && <LoadingSkeleton label="Loading confirmed bills…" rows={2} />}
      <div className="flex flex-wrap items-center gap-2">
        {bills && bills.length > 0 && (
          <HomeBills
            key={JSON.stringify([ids, period])}
            sales={bills}
            label={period}
            trigger={bills.length === 1 ? "View 1 bill" : "View " + bills.length + " bills"}
          />
        )}
        {focus && (
          <Button variant="outline" className="rounded-full" size="sm" onClick={focus}>
            {cluster ? "View only this cluster" : "View only this shop"}
          </Button>
        )}
      </div>
    </div>
  );
}
