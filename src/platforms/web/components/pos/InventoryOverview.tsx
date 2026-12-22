import { SwipeRow } from "./SwipeRow";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Banknote, Boxes, ChartNoAxesCombined, Layers } from "lucide-react";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogContent,
  DialogDescription,
} from "@/components/ui/dialog";
import { formatMoney } from "@/lib/currency";
import type { InventoryMetrics } from "@/lib/inventory-metrics";
import { InventoryCatalogueStatus } from "./InventoryCatalogueStatus";

type Action = "all" | "active" | "archived" | "low" | "out" | "negative" | "categories" | "review" | "negativeMargin";
function total(value: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 3 });
}
export function InventoryOverview({
  metrics,
  activeCount,
  archivedCount,
  negative,
  low,
  showValue,
  unitValue,
  review,
  negativeMargins,
  select,
}: {
  metrics: InventoryMetrics;
  activeCount: number;
  archivedCount: number;
  negative: number;
  low: number;
  showValue: boolean;
  unitValue: number | null;
  review: number;
  negativeMargins: number;
  select: (action: Action) => void;
}) {
  const [details, setDetails] = useState<"catalogue" | "stock" | "value" | null>(null);
  const profit = unitValue === null ? null : metrics.retailValue - unitValue;
  const margin =
    profit !== null && metrics.retailValue > 0
      ? ((100 * profit) / metrics.retailValue).toFixed(1) + "%"
      : "—";
  const value = (n: number | null) => (n === null ? "—" : formatMoney(n));
  const stat = (
    icon: ReactNode,
    title: string,
    amount: string,
    open: () => void,
    children: ReactNode,
  ) => (
    <section className="inv-stat" style={{ "--amount-chars": Math.max(1, amount.length) } as CSSProperties}>
      <button onClick={open} type="button" className="text-left">
        <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          {icon}
          {title}
        </span>
        <b className="font-semibold tracking-tight tabular-nums">
          {amount}
        </b>
      </button>
      <div className="inv-stat-details text-xs text-muted-foreground">
        {children}
      </div>
    </section>
  );
  const link = (action: Action, title: string, n: number, style?: string) => (
    <button
      type="button"
      aria-label={action === "negativeMargin" ? `Review negative margins · ${total(n)}` : undefined}
      className={style}
      onClick={() => {
        setDetails(null);
        select(action);
      }}
    >
      <span>{title}</span> <strong>{total(n)}</strong>
    </button>
  );
  return (
    <>
      <SwipeRow className="inventory-overview" label="Inventory summary">
        {stat(
          <Boxes />,
          "Catalogue",
          total(activeCount + archivedCount),
          () => setDetails("catalogue"),
          <>
            {link("active", "Active", activeCount)}
            {link("archived", "Archived", archivedCount)}
            {link("categories", "Categories", metrics.categories)}
          </>,
        )}
        {stat(
          <Layers />,
          "On-hand units",
          total(metrics.units),
          () => setDetails("stock"),
          <>
            {link("low", "Low", low, "text-warning")}
            {link("out", "Zero", archivedCount - negative)}
            {link("negative", "Negative", negative, "text-destructive")}
          </>,
        )}
        {showValue && (
          <>
            {stat(
              <Banknote />,
              "Total unit cost value",
              value(unitValue),
              () => setDetails("value"),
              <>
                <button onClick={() => setDetails("value")}>
                  <span>Purchase</span> <strong>{value(metrics.costValue)}</strong>
                </button>
                {review > 0 && link("review", "Review", review, "text-warning")}
              </>,
            )}
            {stat(
              <ChartNoAxesCombined />,
              "Retail value",
              value(metrics.retailValue),
              () => setDetails("value"),
              <>
                <button onClick={() => setDetails("value")}>
                  <span>Est. profit</span> <strong>{value(profit)} <span className="font-medium text-muted-foreground">· {margin}</span></strong>
                </button>
                {negativeMargins > 0 && link("negativeMargin", "Below cost", negativeMargins, "text-destructive")}
              </>,
            )}
          </>
        )}
      </SwipeRow>
      {showValue && unitValue === null && (
        <p role="status" className="text-sm text-warning">
          Total unit cost value unavailable. Review product costs and Total Unit Cost rules.
        </p>
      )}
      <Dialog
        open={!!details}
        onOpenChange={(open) => {
          if (!open) setDetails(null);
        }}
      >
        <DialogContent className="rounded-2xl">
          <DialogHeader>
            <DialogTitle>
              {details === "value"
                ? "Stock valuation"
                : details === "stock"
                  ? "Stock overview"
                  : "Catalogue"}
            </DialogTitle>
            <DialogDescription>Current branch · Before table filters</DialogDescription>
          </DialogHeader>
          {details === "catalogue" && (
            <InventoryCatalogueStatus
              ready
              activeCount={activeCount}
              archivedCount={archivedCount}
              cards
            />
          )}
          {details === "stock" && (
            <div className="space-y-2 text-sm">
              <p>
                On hand · {total(metrics.units)} units across products with active shared status.
              </p>
              <p>
                Branch views use positive quantities for Active and zero or negative quantities for
                Archived.
              </p>
              <div className="flex flex-wrap gap-4 text-primary">
                {link("low", "Low", low)}
                {link("out", "Zero", archivedCount - negative)}
                {link("negative", "Negative", negative)}
              </div>
            </div>
          )}
          {details === "value" && showValue && (
            <div className="space-y-3 text-sm">
              {[
                ["Purchase cost value", value(metrics.costValue)],
                ["Total unit cost value", value(unitValue)],
                ["Retail value", value(metrics.retailValue)],
                ["Estimated gross profit", value(profit)],
                ["Estimated margin", margin],
              ].map(([label, data]) => (
                <div key={label} className="flex flex-wrap justify-between gap-2 border-b pb-2">
                  <span>{label}</span>
                  <b className="tabular-nums">{data}</b>
                </div>
              ))}
              <p>
                Estimates use current branch quantities for products with active shared status.
                Retail value uses list prices before discounts. Estimated profit subtracts total
                unit costs, including configured charges.
              </p>
              {negativeMargins > 0 && link("negativeMargin", "Review negative margins", negativeMargins,
                "flex w-full items-center justify-between rounded-lg bg-destructive/5 px-3 py-2 font-medium text-destructive")}
              {review > 0 && (
                <p className="text-warning">
                  Review {total(review)} catalogue costs. Missing or zero costs can overstate
                  profit.
                </p>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
