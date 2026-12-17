import { reportBillCoverage } from "@/lib/report-bill-coverage";
import { ReportItemNotice } from "@/platforms/web/components/pos/ReportItemNotice";
import { useReportSheet } from "@/lib/use-report-sheet";
import { useAuth } from "@/lib/pos-auth";
import { ReportTable as Table } from "@/platforms/web/components/pos/report-kit";
import { ReportReceiptLink } from "@/platforms/web/components/pos/ReportReceiptLink";
import { useMemo } from "react";
import { ReportFrame as AppShell } from "@/platforms/web/components/pos/report-kit";
import { useSalesReportFilters, useSalesReportContext } from "@/lib/sales-report-context";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { money, usePos } from "@/lib/pos-store";
import { soldLines, sumLines } from "@/lib/sales-analytics";
import { useReportSales } from "@/lib/use-report-sales";
import {
  ReportHeader,
  StatCard,
  defaultRange,
  downloadReport,
  inRange,
  stamp,
} from "@/platforms/web/components/pos/report-kit";
import { branchDisplayName } from "@/lib/human-readable";



export function ItemSalesReport() {
  const sheet = useReportSheet();
  const { can } = useAuth();
  const showCostMargin = can('can_view_cost_margin');
  const { state, stores } = usePos();
  const init = defaultRange(30);
  const { from, setFrom, to, setTo, storeId, setStoreId, cashier, setCashier, q, setQ } =
    useSalesReportFilters(init);
  const shared = useSalesReportContext();
  const reportStoreIds = storeId === "all" ? stores.map((store) => store.id) : [storeId];
  const localHistory = useReportSales(state.sales, reportStoreIds, from, to, !shared);
  const history = shared?.history ?? localHistory;

  const cashiers = useMemo(
    () => [...new Set(history.sales.map((s) => s.cashier).filter(Boolean))].sort(),
    [history.sales],
  );

  const bills = useMemo(
    () => history.sales.filter(
      (s) =>
        !s.refunded &&
        inRange(s.createdAt, from, to) &&
        (storeId === "all" || s.storeId === storeId) &&
        (cashier === "all" || s.cashier === cashier),
    ),
    [history.sales, from, to, storeId, cashier],
  );
  const coverage = useMemo(() => reportBillCoverage(bills), [bills]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return soldLines(bills, state.products)
      .filter(
        (l) =>
          !needle ||
          l.name.toLowerCase().includes(needle) ||
          l.sku.toLowerCase().includes(needle) ||
          l.barcode.toLowerCase().includes(needle) ||
          l.receiptNo.toLowerCase().includes(needle),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [bills, state.products, q]);

  const totals = sumLines(rows);
  const pager = usePagination(rows);
  const storeName = (id: string) => branchDisplayName(stores, id);

  return (
    <AppShell>
      <div className="pos-page-container">
        <ReportHeader
          title="Item Sales History"
          subtitle="Every item sold, line by line, with cost price and margin."
          from={from}
          to={to}
          onFrom={setFrom}
          onTo={setTo}
          onExport={() =>
            downloadReport("item-sales", sheet("platforms/web/components/pos/ItemSalesReport#1", rows, {
              "Date & time": l => stamp(l.createdAt),
              Receipt: l => l.receiptNo,
              Store: l => storeName(l.storeId),
              Cashier: l => l.cashier,
              Item: l => [l.name, l.foc && "FOC", l.credit && "Return", l.sku, l.barcode,
                (l.sku || l.barcode) && l.unit].filter(Boolean).join(" · "),
              Qty: l => l.qty,
              Price: l => l.price,
              Discount: l => l.discount,
              Revenue: l => l.revenue,
              Cost: showCostMargin && (l => l.estimatedCost ? l.cost.toFixed(2) + " est." : l.cost),
              Profit: showCostMargin && (l => l.profit),
              Margin: showCostMargin && (l => l.marginPct.toFixed(1) + "%"),
            }))
          }
        >
          <div className="space-y-1">
            <Label className="text-sm">Store</Label>
            <ThemedSelect
              value={storeId}
              onChange={setStoreId}
              className="h-9 w-44"
              options={[
                { value: "all", label: "All stores" },
                ...stores.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-sm">Cashier</Label>
            <ThemedSelect
              value={cashier}
              onChange={setCashier}
              className="h-9 w-44"
              options={[
                { value: "all", label: "All cashiers" },
                ...cashiers.map((c) => ({ value: c, label: c })),
              ]}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-sm">Search</Label>
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Item, SKU, barcode or receipt"
              className="h-9 w-56"
            />
          </div>
        </ReportHeader>

        {history.loading ? (
          <p className="text-sm text-muted-foreground">Updating report data…</p>
        ) : null}
        {history.error ? <p className="text-sm text-destructive">{history.error}</p> : null}

        {!history.loading && !history.error && <ReportItemNotice coverage={coverage} />}
        <div className="rp-summary-grid grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <StatCard label="Lines" value={String(totals.lines)} />
          <StatCard label="Units" value={String(totals.units)} />
          <StatCard label={coverage.missing ? "Item revenue" : "Revenue"} value={money(totals.revenue)} />
          <StatCard label="Cost" value={!showCostMargin ? "Restricted" : coverage.missing ? "Unavailable" : money(totals.cost)} />
          <StatCard label="Gross profit" value={!showCostMargin ? "Restricted" : coverage.missing ? "Unavailable" : money(totals.profit)} />
          <StatCard label="Margin" value={!showCostMargin ? "Restricted" : coverage.missing ? "Unavailable" : `${totals.marginPct.toFixed(1)}%`} />
        </div>

        <div className="rounded-2xl border border-border bg-card">
          <Table tableId="platforms/web/components/pos/ItemSalesReport#1" aria-label="Items sold" resultCount={rows.length} loading={history.loading}>
            <TableHeader>
              <TableRow>
                <TableHead>Date &amp; time</TableHead>
                <TableHead>Receipt</TableHead>
                <TableHead>Store</TableHead>
                <TableHead>Cashier</TableHead>
                <TableHead>Item</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Discount</TableHead>
                <TableHead className="text-right">Revenue</TableHead>
                <TableHead className="text-right">Cost</TableHead>
                <TableHead className="text-right">Profit</TableHead>
                <TableHead className="text-right">Margin</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pager.pageItems.map((l, i) => (
                <TableRow key={`${l.saleId}-${l.productId}-${i}`}>
                  <TableCell className="numeric text-sm">{stamp(l.createdAt)}</TableCell>
                  <TableCell data-sort-value={l.receiptNo}>
                    <ReportReceiptLink
                      receiptNo={l.receiptNo}
                      sale={history.sales.find(
                        (sale) => sale.receiptNo === l.receiptNo && sale.storeId === l.storeId,
                      )}
                    />
                  </TableCell>
                  <TableCell className="text-sm">{storeName(l.storeId)}</TableCell>
                  <TableCell className="text-sm">{l.cashier}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span>{l.name}</span>
                      {l.foc && <Badge variant="secondary">FOC</Badge>}
                      {l.credit && <Badge variant="outline">Return</Badge>}
                    </div>
                    {(l.sku || l.barcode) && (
                      <p className="text-xs text-muted-foreground">
                        {[l.sku, l.barcode].filter(Boolean).join(" · ")}
                        {l.unit ? ` · ${l.unit}` : ""}
                      </p>
                    )}
                  </TableCell>
                  <TableCell className="numeric text-right">{l.qty}</TableCell>
                  <TableCell className="numeric text-right">{money(l.price)}</TableCell>
                  <TableCell className="numeric text-right">{money(l.discount)}</TableCell>
                  <TableCell className="numeric text-right font-semibold">
                    {money(l.revenue)}
                  </TableCell>
                  <TableCell className="numeric text-right">
                    {showCostMargin ? money(l.cost) : "Restricted"}
                    {showCostMargin && l.estimatedCost && (
                      <span className="ml-1 text-xs text-muted-foreground">est.</span>
                    )}
                  </TableCell>
                  <TableCell
                    className={`numeric text-right ${showCostMargin && l.profit < 0 ? "text-destructive" : ""}`}
                  >
                    {showCostMargin ? money(l.profit) : "Restricted"}
                  </TableCell>
                  <TableCell className="numeric text-right">{showCostMargin ? `${l.marginPct.toFixed(1)}%` : "Restricted"}</TableCell>
                </TableRow>
              ))}
              {!rows.length && (
                <TableRow>
                  <TableCell
                    colSpan={12}
                    className="py-10 text-center text-sm text-muted-foreground"
                  >
                    {coverage.missing ? "No recorded item lines match this selection." : "No items sold in this window."}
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
            label="lines"
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Lines marked “est.” were sold before cost capture was switched on, so their cost uses the
          product’s current cost price.
        </p>
      </div>
    </AppShell>
  );
}
