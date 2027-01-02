import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, ListFilter, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/lib/pos-auth";
import { money, usePos } from "@/lib/pos-store";
import { useReportSheet } from "@/lib/use-report-sheet";
import { useSalesReportContext } from "@/lib/sales-report-context";
import { saleMatchesSearch } from "@/lib/sales-report-search";
import { canonicalBranchId } from "@/lib/branch-id";
import { recordId } from "@/lib/sale-identity";
import {
  type Exclusions,
  filteredSales,
  noExclusions,
  prepareSalesView,
} from "@/lib/filtered-sales";
import { ReportTable } from "./report-kit";
import { inRange, stamp } from "@/lib/report-date-range";
import { ReportReceiptLink } from "./ReportReceiptLink";
import { TablePagination, usePagination } from "./TablePagination";
import { useReportVisibility } from "./use-report-visibility";
import { SalesView } from "./SalesView";
import { useSalesView } from "./use-sales-view";
import { dailyViews } from "@/lib/daily-sales-visibility";
import type { VisibilityRules } from "@/lib/report-visibility";

const tableId = "routes/reports.sales#2";
type Option = { id: string; label: string; detail: string };
type Options = Record<keyof Exclusions, Option[]>;

function Choices({
  options,
  value,
  close,
  apply,
}: {
  options: Options;
  value: Exclusions;
  close: () => void;
  apply: (next: Exclusions) => void;
}) {
  const [tab, setTab] = useState<keyof Exclusions>("products");
  const [draft, setDraft] = useState(value);
  const [query, setQuery] = useState("");
  const matching = useMemo(() => {
    const term = query.trim().toLowerCase();
    return options[tab].filter(
      (row) => !term || (row.label + " " + row.detail).toLowerCase().includes(term),
    );
  }, [options, query, tab]);
  const pager = usePagination(matching, 10);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Exclude from this report</DialogTitle>
          <DialogDescription>
            Products are excluded from every matching bill. Select a bill to exclude it in full.
            Original receipts stay complete.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {(["products", "bills"] as const).map((key) => (
            <Button
              key={key}
              size="sm"
              variant={tab === key ? "default" : "outline"}
              aria-pressed={tab === key}
              onClick={() => {
                setTab(key);
                setQuery("");
                pager.setPage(1);
              }}
            >
              {key === "products" ? "Products" : "Whole bills"} ({draft[key].size})
            </Button>
          ))}
        </div>
        <Input
          aria-label="Search exclusions"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            pager.setPage(1);
          }}
          placeholder={
            tab === "products" ? "Name, SKU or barcode" : "Receipt number, date or branch"
          }
        />
        <div
          className="max-h-[35dvh] divide-y overflow-y-auto rounded-xl border"
          key={tab + pager.page + query}
        >
          {pager.pageItems.map((option) => (
            <label
              key={option.id}
              className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50"
            >
              <Checkbox
                aria-label={option.label}
                checked={draft[tab].has(option.id)}
                onCheckedChange={(checked) => {
                  const next = new Set(draft[tab]);
                  if (checked === true) next.add(option.id);
                  else next.delete(option.id);
                  setDraft({ ...draft, [tab]: next });
                }}
              />
              <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                <span className="block font-medium">{option.label}</span>
                <span className="text-xs text-muted-foreground">{option.detail}</span>
              </span>
            </label>
          ))}
          {!matching.length && (
            <p className="p-4 text-sm text-muted-foreground">No matches in this report.</p>
          )}
        </div>
        {pager.total > 10 && (
          <TablePagination
            {...pager}
            label={tab}
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button onClick={() => apply(draft)}>Apply exclusions</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function FilteredSalesReport() {
  const context = useSalesReportContext();
  const { ready, isAdmin, user, can } = useAuth();
  const staff =
    ready && (isAdmin || can("can_view_filtered_sales")) && can("can_view_sales_reports") && context ? user?.staffId : undefined;
  const { rules, error, retry } = useReportVisibility(staff, context?.reportStoreIds ?? [], "view", context?.history.sales);
  if (!staff || !context || context.history.loading || context.history.error) return null;
  if (error)
    return (
      <div role="alert" className="space-y-3 p-4">
        <p>{error}</p>
        <Button onClick={retry}>Retry</Button>
      </div>
    );
  if (!rules)
    return (
      <p className="p-4" role="status">
        Checking saved rules…
      </p>
    );
  return <Report context={context} canExport={can("can_export_reports")} saved={rules} />;
}

function Report({
  context,
  canExport,
  saved,
}: {
  context: NonNullable<ReturnType<typeof useSalesReportContext>>;
  canExport: boolean;
  saved: VisibilityRules;
}) {
  const { state, stores } = usePos();
  const sheet = useReportSheet();
  const { history, from, to, cashier, q, setQ, reportStoreIds } = context;
  const [editing, setEditing] = useState(false);
  const [exclude, setExclude] = useState(noExclusions);
  const {mode,change} = useSalesView("visible");
  const useSaved = mode !== "all";
  const savedCount = [...saved.values()].some(set => set.size || set.periods?.size || set.sizes?.size);
  const products = useMemo(
    () => new Map(state.products.map((p) => [recordId(p.id), p])),
    [state.products],
  );
  const storeKey = JSON.stringify(reportStoreIds);
  const bills = useMemo(() => {
    const scope = new Set<string>(JSON.parse(storeKey));
    return prepareSalesView(
      history.sales
        .filter(
          (sale) =>
            scope.has(canonicalBranchId(sale.storeId)) &&
            inRange(sale.createdAt, from, to) &&
            (cashier === "all" || cashier === sale.cashier),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
  }, [history.sales, storeKey, cashier, from, to]);
  const options = useMemo(() => {
    const items = new Map<string, Option>();
    const receipts: Option[] = [];
    for (const { sale, id, lines } of bills) {
      receipts.push({
        id,
        label: sale.receiptNo,
        detail: [stamp(sale.createdAt), sale.storeName || sale.storeId, money(sale.total)].join(
          " · ",
        ),
      });
      for (const { product, line } of lines) {
        if (!product || items.has(product)) continue;
        const item = products.get(product);
        const detail = [item?.sku, item?.barcode, line.variantCode].filter(Boolean).join(" · ");
        items.set(product, { id: product, label: line.name, detail: detail || product });
      }
    }
    return {
      products: [...items.values()].sort((a, b) => a.label.localeCompare(b.label)),
      bills: receipts,
    };
  }, [bills, products]);
  const result = useMemo(
    () =>
      filteredSales(
        bills.filter(({ sale }) => saleMatchesSearch(sale, q, products)),
        exclude,
        useSaved ? saved : undefined,
        mode === "hidden",
      ),
    [bills, q, products, exclude, saved, useSaved, mode],
  );
  const { rows, totals, total, unresolved } = result;
  const pager = usePagination(rows);
  const names = new Map(stores.map((store) => [canonicalBranchId(store.id), store.name]));
  const branch = (row: (typeof rows)[number]) =>
    row.sale.storeName || names.get(canonicalBranchId(row.sale.storeId)) || row.sale.storeId;
  const exportable = canExport && !history.refreshing && !!totals && !!rows.length;
  const active = useRef<typeof result | null>(null);
  useLayoutEffect(() => {
    active.current = exportable ? result : null;
    return () => {
      active.current = null;
    };
  }, [result, exportable]);
  const downloadReport = useReportDownload(
    [from, to, cashier, q, storeKey, mode, exportable],
    result,
  );
  function download() {
    if (!exportable || active.current !== result) return;
    downloadReport(
      "filtered-sales-" + dailyViews[mode].toLowerCase().replaceAll(" ", "-") + "-" + from + "-to-" + to,
      sheet(tableId, rows, {
        Product: (row) => row.name,
        Receipt: (row) => row.sale.receiptNo,
        Time: (row) => stamp(row.sale.createdAt),
        Branch: branch,
        "Net units": (row) => row.quantity,
        "Included amount": (row) => row.amount,
      }),
      () => active.current === result,
    );
  }

  return (
    <section className="pos-page-container space-y-4" aria-label="Filtered sales">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="font-semibold">Filtered sales</h2>
          <p className="text-sm text-muted-foreground">
            Includes tax and rounding. Refunded bills are omitted.
          </p>
        </div>
        <SalesView mode={mode} change={value=>{change(value);pager.setPage(1);}}/>
        {savedCount && (!useSaved || exclude !== noExclusions) && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              change("visible");
              setExclude(noExclusions);
              pager.setPage(1);
            }}
          >
            Use saved rules
          </Button>
        )}
        <Button size="sm" disabled={!bills.length} onClick={() => setEditing(true)}>
          <ListFilter aria-hidden />
          Exclude products or bills
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={
            !(useSaved && savedCount) && !exclude.products.size && !exclude.bills.size && !q
          }
          onClick={() => {
            change("all");
            setExclude(noExclusions);
            setQ("");
            pager.setPage(1);
          }}
        >
          <RotateCcw aria-hidden />
          Show all
        </Button>
        {canExport && (
          <Button size="sm" variant="outline" disabled={!exportable} onClick={download}>
            <Download aria-hidden />
            Export filtered
          </Button>
        )}
      </div>
      {editing && (
        <Choices
          options={options}
          value={exclude}
          close={() => setEditing(false)}
          apply={(value) => {
            setExclude(value);
            pager.setPage(1);
            setEditing(false);
          }}
        />
      )}
      <div aria-live="polite" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {[
          ["Total before exclusions", money(total)],
          ["Included sales", totals ? money(totals.included) : "Unavailable"],
          ["Excluded amount", totals ? money(totals.excluded) : "Unavailable"],
          ["Net units shown", totals ? totals.quantity.toLocaleString() : "Unavailable"],
        ].map(([label, value]) => (
          <div className="min-w-0 rounded-xl border bg-card p-3" key={label}>
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums [overflow-wrap:anywhere]">
              {value}
            </p>
          </div>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        {savedCount && (
          <strong className="text-primary">
            {useSaved ? "Saved branch rules applied. " : "Saved rules paused for this view. "}
          </strong>
        )}
        {exclude.products.size + exclude.bills.size > 0 ? (
          <strong className="text-primary">
            Excluded from this view ·{" "}
            {[
              exclude.products.size
                ? `${exclude.products.size} product${exclude.products.size === 1 ? "" : "s"}`
                : "",
              exclude.bills.size
                ? `${exclude.bills.size} whole bill${exclude.bills.size === 1 ? "" : "s"}`
                : "",
            ]
              .filter(Boolean)
              .join(" and ")}
            .{" "}
          </strong>
        ) : useSaved && savedCount ? (
          "Includes only matching sale lines. "
        ) : mode === "hidden" ? (
          "No items match the saved rules. "
        ) : (
          "All matching items are included. "
        )}
        Open a receipt to see the original bill.
      </p>
      {unresolved.length > 0 && (
        <div role="alert" className="rounded-xl border border-destructive/40 p-3 text-sm">
          {unresolved.length} bills need item amounts or verified size counts. Their full totals are preserved.
          Filtered totals and export are unavailable.
          <div className="flex flex-wrap gap-2">
            {unresolved.slice(0, 5).map((sale) => (
              <ReportReceiptLink key={sale.id} sale={sale} />
            ))}
          </div>
        </div>
      )}
      <div className="rounded-2xl border bg-card">
        <ReportTable
          tableId={tableId}
          aria-label="Filtered sales lines"
          initialLayout="auto"
          clientDataControls={false}
          resultCount={rows.length}
        >
          <TableHeader>
            <TableRow>
              <TableHead>Product</TableHead>
              <TableHead>Receipt</TableHead>
              <TableHead>Time</TableHead>
              <TableHead>Branch</TableHead>
              <TableHead className="text-right">Net units</TableHead>
              <TableHead className="text-right">Included amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pager.pageItems.map((row) => (
              <TableRow key={row.sale.id + ":" + row.index}>
                <TableCell>{row.name}</TableCell>
                <TableCell>
                  <ReportReceiptLink sale={row.sale} />
                </TableCell>
                <TableCell>{stamp(row.sale.createdAt)}</TableCell>
                <TableCell>{branch(row)}</TableCell>
                <TableCell className="text-right tabular-nums">{row.quantity}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {money(row.amount)}
                </TableCell>
              </TableRow>
            ))}
            {!rows.length && (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  No item lines to display.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </ReportTable>
        <TablePagination
          {...pager}
          label="lines"
          onPage={pager.setPage}
          onPageSize={pager.setPageSize}
        />
      </div>
    </section>
  );
}
