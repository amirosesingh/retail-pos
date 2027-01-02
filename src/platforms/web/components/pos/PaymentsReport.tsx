import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";
import { usePersonalAppearance } from "@/lib/personal-appearance";
import { useAuth } from "@/lib/pos-auth";
import { catalogColumnPositions, PAYMENTS_BY_BILL, tableColumnHidden } from "@/lib/table-column-policy";
import { recordedTenders as tendersOf, receivedAmount, retainedTenders } from "@/lib/daily-payment-summary";
import { completedReportBills } from "@/lib/report-display";
import { ReportTable as Table } from "@/platforms/web/components/pos/report-kit";
import { ReportReceiptLink } from "@/platforms/web/components/pos/ReportReceiptLink";
import { useMemo } from "react";
import { Banknote, CreditCard, Landmark, Wallet } from "lucide-react";
import { ReportFrame as AppShell } from "@/platforms/web/components/pos/report-kit";
import { useSalesReportFilters, useSalesReportContext } from "@/lib/sales-report-context";
import { saleMatchesSearch } from "@/lib/sales-report-search";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePagination, usePagination } from "@/platforms/web/components/pos/TablePagination";
import { money, usePos } from "@/lib/pos-store";
import { useReportSales } from "@/lib/use-report-sales";
import { methodLabel, PAYMENT_LABELS, paymentsLabel, type Payment, type Sale } from "@/core/types/pos-types";
import { ReportHeader, StatCard } from "@/platforms/web/components/pos/report-kit";
import { defaultRange, inRange, stamp } from "@/lib/report-date-range";



const paymentState = (s: Sale, payments: Payment[]) => s.refunded ? "Refunded" :
  receivedAmount(payments) !== s.total ? "Check payment" : "Completed";

const tenderKey = (p: Payment) =>
  p.method === "card" && p.bankName?.trim() ? `card:${p.bankName.trim()}` : (p.method as string);

const tenderLabel = (key: string) =>
  key.startsWith("card:")
    ? `Card · ${key.slice(5)}`
    : (PAYMENT_LABELS[key as keyof typeof PAYMENT_LABELS] ?? key);

const paymentColumns = ["Payment method", "Amount received", "Bank / machine", "Status", "Receipt", "Cashier", "Date & time", "Store"];
const paymentPositions = catalogColumnPositions(PAYMENTS_BY_BILL, paymentColumns);
const machineName = (payment: Payment) =>
  payment.bankName?.trim() || (payment.method === "card" ? "Not recorded" : "—");

export function PaymentsReport() {
  const { can, isAdmin, user } = useAuth();
  const { profile } = usePersonalAppearance();
  const { state, stores } = usePos();
  const role = isAdmin ? "admin" : user?.metaRole ?? user?.role ?? null;
  const visible = paymentPositions.map(position => position === 0 || (
    !profile.tableViews[PAYMENTS_BY_BILL]?.includes(position) &&
    !tableColumnHidden(state.settings.visibility?.hidden ?? {}, PAYMENTS_BY_BILL, position, role, user?.staffId ?? null, user?.permissions)
  ));
  const showAmounts = visible[1];
  const init = defaultRange(7);
  const {
    from,
    setFrom,
    to,
    setTo,
    storeId,
    setStoreId,
    cashier,
    setCashier,
    q,
    setQ,
    tender,
    setTender,
  } = useSalesReportFilters(init);
  const shared = useSalesReportContext();
  const reportStoreIds = storeId === "all" ? stores.map((store) => store.id) : [storeId];
  const localHistory = useReportSales(state.sales, reportStoreIds, from, to, !shared);
  const history = shared?.history ?? localHistory;
  const products = useMemo(
    () => new Map(state.products.map((product) => [product.id, product])),
    [state.products],
  );

  const cashiers = useMemo(
    () => [...new Set(history.sales.map((s) => s.cashier).filter(Boolean))].sort(),
    [history.sales],
  );

  const tenderOptions = useMemo(() => {
    const keys = new Set<string>();
    history.sales.forEach((s) => tendersOf(s).forEach((p) => keys.add(tenderKey(p))));
    return [...keys].sort();
  }, [history.sales]);

  const rows = useMemo(
    () =>
      history.sales
        .filter((s) => inRange(s.createdAt, from, to))
        .filter((s) => storeId === "all" || s.storeId === storeId)
        .filter((s) => cashier === "all" || s.cashier === cashier)
        .filter((s) => tender === "all" || tendersOf(s).some((p) => tenderKey(p) === tender))
        .filter((s) => {
          const needle = q.trim().toLowerCase();
          if (!needle) return true;
          return (
            saleMatchesSearch(s, q, products) ||
            paymentsLabel(tendersOf(s)).toLowerCase().includes(needle)
          );
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [history.sales, from, to, storeId, cashier, tender, q, products],
  );

  const completedRows = useMemo(() => completedReportBills(rows), [rows]);
  const refundedRows = rows.filter(sale => sale.refunded);
  /** Takings per cashier, split by tender; refunds remain in history below. */
  const perCashier = useMemo(() => {
    const map = new Map<
      string,
      { bills: number; total: number; cash: number; card: number; other: number }
    >();
    for (const s of completedRows) {
      const cur = map.get(s.cashier) ?? { bills: 0, total: 0, cash: 0, card: 0, other: 0 };
      cur.bills += 1;
      const payments = retainedTenders(s, tendersOf(s));
      cur.total += receivedAmount(payments);
      for (const p of payments) {
        if (p.method === "cash") cur.cash += p.amount;
        else if (p.method === "card") cur.card += p.amount;
        else cur.other += p.amount;
      }
      map.set(s.cashier, cur);
    }
    return [...map.entries()].sort((a, b) => b[1].total - a[1].total);
  }, [completedRows]);

  const takings = completedRows.reduce((a, s) => a + receivedAmount(retainedTenders(s, tendersOf(s))), 0);
  const cash = perCashier.reduce((a, [, v]) => a + v.cash, 0);
  const card = perCashier.reduce((a, [, v]) => a + v.card, 0);
  const pager = usePagination(rows);
  const storeName = (id: string) => stores.find((s) => s.id === id)?.code ?? id;

  const downloadReport = useReportDownload(
    [from, to, storeId, cashier, q, tender, shared?.reportStoreIds ?? reportStoreIds, visible, history.loading, !!history.error],
    rows,
  );
  return (
    <AppShell>
      <div className="pos-page-container">
        <ReportHeader
          title="Payments by Cashier"
          subtitle="Every payment transaction taken at the till, with the tender and card machine used."
          from={from}
          to={to}
          onFrom={setFrom}
          onTo={setTo}
          onExport={() => {
            if (!can("can_export_reports") || history.loading || history.refreshing || history.error) return;
            const include = (_: unknown, i: number) => visible[i];
            downloadReport("cashier-payments", [
              paymentColumns.filter(include),
              ...rows.map((s) => {
                const payments = retainedTenders(s, tendersOf(s));
                const methods = payments.map(p => methodLabel(p.method) +
                  (showAmounts && payments.length > 1 ? " " + p.amount.toFixed(2) : ""));
                return [
                  methods.join(" + ") || "Unrecorded", receivedAmount(payments), payments.map(machineName).join(" + "),
                  paymentState(s, payments), s.receiptNo, s.cashier,
                  stamp(s.createdAt), storeName(s.storeId),
                ].filter(include);
              }),
            ]);
          }}
        >
          <div className="space-y-1">
            <Label className="text-sm">Store</Label>
            <ThemedSelect
              value={storeId}
              onChange={setStoreId}
              ariaLabel="Filter by store"
              className="w-44"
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
              ariaLabel="Filter by cashier"
              className="w-44"
              options={[
                { value: "all", label: "All cashiers" },
                ...cashiers.map((c) => ({ value: c, label: c })),
              ]}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-sm">Tender</Label>
            <ThemedSelect
              value={tender}
              onChange={setTender}
              ariaLabel="Filter by payment method"
              className="w-48"
              options={[
                { value: "all", label: "All payment types" },
                ...tenderOptions.map((k) => ({ value: k, label: tenderLabel(k) })),
              ]}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-sm">Search</Label>
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="bill no, cashier, bank…"
              className="h-9 w-56"
            />
          </div>
        </ReportHeader>

        {history.loading ? (
          <p className="text-sm text-muted-foreground">Updating report data…</p>
        ) : null}
        {history.error ? <p className="text-sm text-destructive">{history.error}</p> : null}

        <div className="rp-summary-grid grid gap-4 sm:grid-cols-4">
          <StatCard label="Completed bills" value={String(completedRows.length)} />
          <StatCard label="Collected · excluding refunded bills" value={money(takings)} />
          <StatCard
            label="Cash"
            value={money(cash)}
            hint={takings ? `${Math.round((cash / takings) * 100)}% of takings` : undefined}
          />
          <StatCard
            label="Card"
            value={money(card)}
            hint={takings ? `${Math.round((card / takings) * 100)}% of takings` : undefined}
          />
        </div>

        <p className="text-xs text-muted-foreground">
          {refundedRows.length > 0 && `Refunded bills excluded from totals · ${refundedRows.length} (${money(refundedRows.reduce((sum, sale) => sum + sale.total, 0))}). `}
          Payments show one row per bill. Filtering by method keeps all payments on each matching bill.
        </p>

        <div className="rounded-2xl border border-border bg-card">
          <Table tableId="platforms/web/components/pos/PaymentsReport#1" aria-label="Per cashier" resultCount={perCashier.length} loading={history.loading}>
            <TableHeader>
              <TableRow>
                <TableHead>Cashier</TableHead>
                <TableHead className="text-right">Bills</TableHead>
                <TableHead className="text-right">Taken</TableHead>
                <TableHead className="text-right">Cash</TableHead>
                <TableHead className="text-right">Card</TableHead>
                <TableHead className="text-right">Other</TableHead>
                <TableHead className="text-right">Avg basket</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {perCashier.map(([name, v]) => (
                <TableRow key={name}>
                  <TableCell className="font-medium">{name || "—"}</TableCell>
                  <TableCell className="numeric text-right">{v.bills}</TableCell>
                  <TableCell className="numeric text-right">{money(v.total)}</TableCell>
                  <TableCell className="numeric text-right">{money(v.cash)}</TableCell>
                  <TableCell className="numeric text-right">{money(v.card)}</TableCell>
                  <TableCell className="numeric text-right">{money(v.other)}</TableCell>
                  <TableCell className="numeric text-right">
                    {money(v.bills ? v.total / v.bills : 0)}
                  </TableCell>
                </TableRow>
              ))}
              {!perCashier.length && (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                    No payments in this window.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        <div className="rounded-2xl border border-border bg-card">
          <Table tableId="platforms/web/components/pos/PaymentsReport#2" aria-label="Payments" className="rp-payments" resultCount={rows.length} loading={history.loading}>
            <TableHeader>
              <TableRow>
                <TableHead>Payment method</TableHead>
                <TableHead className="text-right">Amount received</TableHead>
                <TableHead>Bank / machine</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Receipt</TableHead>
                <TableHead>Cashier</TableHead>
                <TableHead>Date &amp; time</TableHead>
                <TableHead>Store</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pager.pageItems.map((s) => {
                const payments = retainedTenders(s, tendersOf(s));
                const split = payments.length > 1;
                return (
                  <TableRow key={s.id}>
                    <TableCell>
                      <div className="rp-payment-lines">
                        {!payments.length && "Unrecorded"}
                        {payments.map((payment) => {
                          const Icon = payment.method === "cash" ? Banknote : payment.method === "card" ? CreditCard
                            : payment.method === "bank_transfer" ? Landmark : Wallet;
                          return <span key={payment.id} className="rp-payment-method">
                            <Icon aria-hidden className="size-4 shrink-0 text-primary" />
                            {methodLabel(payment.method)}
                            {showAmounts && split && <span className="numeric text-muted-foreground">{money(payment.amount)}</span>}
                          </span>;
                        })}
                      </div>
                    </TableCell>
                    <TableCell className="numeric text-right font-semibold" data-sort-value={receivedAmount(payments)}>
                      <span className={s.refunded ? "text-muted-foreground line-through" : undefined}>{money(receivedAmount(payments))}</span>
                    </TableCell>
                    <TableCell>
                      <div className="rp-payment-lines">
                        {payments.map(payment => <span key={payment.id}>
                          {machineName(payment)}
                        </span>)}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={s.refunded ? "destructive" : "secondary"} className="rounded-full">
                        {paymentState(s, payments)}
                      </Badge>
                    </TableCell>
                    <TableCell data-sort-value={s.receiptNo}>
                      <ReportReceiptLink sale={s} />
                    </TableCell>
                    <TableCell>{s.cashier}</TableCell>
                    <TableCell className="numeric whitespace-nowrap text-sm" data-sort-value={s.createdAt}>
                      {stamp(s.createdAt)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{storeName(s.storeId)}</TableCell>
                  </TableRow>
                );
              })}
              {!rows.length && (
                <TableRow>
                  <TableCell
                    colSpan={8}
                    className="py-10 text-center text-sm text-muted-foreground"
                  >
                    No payment transactions match these filters.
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
            label="bills"
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        </div>
      </div>
    </AppShell>
  );
}
