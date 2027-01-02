import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { ReceiptText, Package, WalletCards, ChartColumn, ListFilter } from "lucide-react";
import { pageDataScope } from "@/lib/page-data-cache";
import { effectiveTimeZone } from "@/lib/time-zone";
import { companyStoreScope } from "@/lib/company-store-scope";
import { useAuth } from "@/lib/pos-auth";
import { salesReportScope } from "@/lib/sales-report-scope";
import { canonicalBranchId } from "@/lib/branch-id";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { AppShell } from "./AppShell";
import { ReportHeader } from "./report-kit";
import { defaultRange } from "@/lib/report-date-range";
import { SalesReportContext, useSalesReportFilters } from "@/lib/sales-report-context";
import { useSalesView } from "./use-sales-view";
import { useReportSales } from "@/lib/use-report-sales";
import { usePos } from "@/lib/pos-store";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "./ThemedSelect";
import { paymentTenderKey, paymentTenderLabel } from "@/lib/sales-report-search";
const Bills = lazy(() =>
  import("@/routes/reports.sales").then((module) => ({ default: module.BillsReport })),
);
const Items = lazy(() =>
  import("./ItemSalesReport").then((module) => ({ default: module.ItemSalesReport })),
);
const Payments = lazy(() =>
  import("./PaymentsReport").then((module) => ({ default: module.PaymentsReport })),
);
const Breakdown = lazy(() =>
  import("./SalesBreakdownReport").then(module => ({ default: module.SalesBreakdownReport })),
);
const Filtered = lazy(() => import("./FilteredSalesReport"));
export type SalesReportView = "bills" | "items" | "payments" | "breakdown" | "filtered";
export function SalesReportWorkspace({ initialView = "bills" }: { initialView?: SalesReportView }) {
  const { state, stores, currentStore } = usePos();
  const { user, terminalStoreId, canSwitchStores, ready, isAdmin, can } = useAuth();
  const allowFilter = ready && !!user?.staffId && (isAdmin || can("can_view_filtered_sales")) && can("can_view_sales_reports");
  const companyStores = companyStoreScope(stores, terminalStoreId || user?.storeId || currentStore.id,
    !canSwitchStores || !!terminalStoreId || !!user?.storeId);
  const baseFilters = useSalesReportFilters(defaultRange());
  // A changed global branch immediately selects that branch before effects run.
  const [selection, setSelection] = useState({ viewBranch: currentStore.id, storeId: currentStore.id });
  const requestedStore = selection.viewBranch === currentStore.id ? selection.storeId : currentStore.id;
  const reportScope = salesReportScope({
    selectedStoreId: requestedStore, currentStoreId: currentStore.id, terminalStoreId,
    userStoreId: user?.storeId, canSwitchStores, storeIds: companyStores.map(store => store.id),
  });
  const filters = {
    ...baseFilters, storeId: reportScope.storeId,
    setStoreId: (value: SetStateAction<string>) => setSelection({
      viewBranch: currentStore.id,
      storeId: typeof value === "function" ? value(reportScope.storeId) : value,
    }),
  };
  const availableStores = stores.filter(store => reportScope.allowedStoreIds.includes(canonicalBranchId(store.id)));
  const salesView = useSalesView();
  const arrival = allowFilter && salesView.mode !== "all" && (initialView === "bills" || initialView === "items") ? "filtered" : initialView;
  const [selectedView, setView] = useState<SalesReportView>(arrival);
  const view = selectedView === "filtered" && !allowFilter ? "bills" : selectedView;
  const lastEntry = useRef(initialView);
  useEffect(() => {
    if (lastEntry.current !== initialView) setView(arrival);
    lastEntry.current = initialView;
    if (!allowFilter) setView(current=>current==="filtered"?"bills":current);
  }, [initialView, arrival, allowFilter]);
  const exportAction = useRef<(() => void) | undefined>(undefined);
  const tabs = (
    <div
      role="tablist"
      aria-label="Sales report views"
      className="rp-tabs"
    >
      {(
        [
          ["bills", "Bills"],
          ["items", "Items"],
          ["payments", "Payments"],
          ["breakdown", "Breakdowns"],
          ["filtered", "Filtered sales"],
        ] as const
      ).filter(([key]) => key !== "filtered" || allowFilter).map(([key, label]) => (
        <Button
          key={key}
          size="sm"
          role="tab"
          id={"sales-tab-" + key}
          aria-controls="sales-report-panel"
          aria-selected={view === key}
          variant={view === key ? "default" : "ghost"}
          onClick={() => {
            exportAction.current = undefined;
            setView(key);
          }}
        >
          {key === "bills" ? <ReceiptText aria-hidden /> : key === "items" ? <Package aria-hidden /> : key === "payments" ? <WalletCards aria-hidden /> : key === "filtered" ? <ListFilter aria-hidden /> : <ChartColumn aria-hidden />}
          {label}
        </Button>
      ))}
    </div>
  );
  const storeIds = reportScope.storeIds;
  const valid = !!filters.from && !!filters.to && filters.from <= filters.to;
  const history = useReportSales(state.sales, storeIds, filters.from, filters.to, valid && storeIds.length > 0);
  const available = valid && !!storeIds.length && !history.loading && !history.error;
  const cashiers = useMemo(
    () => [...new Set(history.sales.map((sale) => sale.cashier).filter(Boolean))].sort(),
    [history.sales],
  );
  const tenderOptions = useMemo(
    () =>
      [
        ...new Set(
          history.sales.flatMap((sale) =>
            (sale.payments?.length ? sale.payments : [{ method: sale.method }]).map(
              paymentTenderKey,
            ),
          ),
        ),
      ].sort(),
    [history.sales],
  );
  return (
    <AppShell>
      <SalesReportContext.Provider value={{ ...filters, history, reportStoreIds: storeIds, exportAction }}>
        <div className="pos-page-boundary report-workspace rp-sales">
          <div className="space-y-4 px-4 pt-4 sm:px-6 sm:pt-6">
            {view!=="filtered" && salesView.mode!=="all" && <p className="text-xs font-medium text-muted-foreground">
              Full sales · Product filters apply in the Filtered sales tab.
            </p>}
            <ReportHeader
              search={{
                id: "sales-report-search",
                label: view === "payments" ? "Search payments" : "Bill or item search",
                placeholder: view === "payments" ? "Receipt, cashier, method or bank" : "Receipt, item, SKU or barcode",
                value: filters.q, onChange: filters.setQ,
              }}
              workspaceHeader
              toolbar={tabs}
              onExport={view !== "breakdown" && view !== "filtered" && available && !history.refreshing ? () => exportAction.current?.() : undefined}
              title="Sales Report"
              subtitle={
                (filters.storeId === "all"
                  ? "All permitted company branches"
                  : (stores.find((store) => store.id === filters.storeId)?.name ??
                    "Selected branch")) +
                " · " +
                (filters.cashier === "all" ? "All cashiers" : filters.cashier)
              }
              from={filters.from}
              to={filters.to}
              onFrom={filters.setFrom}
              onTo={filters.setTo}
            >
              <div className="min-w-40 flex-1 space-y-1">
                <Label className="text-xs">Branch</Label>
                <ThemedSelect
                  ariaLabel="Sales report branch"
                  value={filters.storeId}
                  onChange={filters.setStoreId}
                  options={[
                    ...(reportScope.canAggregate ? [{ value: "all", label: "All permitted company branches" }] : []),
                    ...availableStores.map((store) => ({ value: canonicalBranchId(store.id), label: store.name })),
                  ]}
                />
              </div>
              <div className="min-w-40 flex-1 space-y-1">
                <Label className="text-xs">Cashier</Label>
                <ThemedSelect
                  ariaLabel="Sales report cashier"
                  value={filters.cashier}
                  onChange={filters.setCashier}
                  options={[
                    { value: "all", label: "All cashiers" },
                    ...cashiers.map((cashier) => ({ value: cashier, label: cashier })),
                  ]}
                />
              </div>
              {view === "payments" && (
                <div className="min-w-40 flex-1 space-y-1">
                  <Label className="text-xs">Payment method / machine</Label>
                  <ThemedSelect
                    ariaLabel="Sales report payment method"
                    value={filters.tender}
                    onChange={filters.setTender}
                    options={[
                      { value: "all", label: "All payment methods" },
                      ...tenderOptions.map((key) => ({
                        value: key,
                        label: paymentTenderLabel(key),
                      })),
                    ]}
                  />
                </div>
              )}
            </ReportHeader>
          </div>
          <div role="tabpanel" id="sales-report-panel" aria-labelledby={"sales-tab-" + view}>
            <Suspense
              fallback={
                <LoadingSkeleton label="Opening report view…" className="p-4" />
              }
            >
              {!storeIds.length ? <p role="alert" className="p-6">No authorised branch is available.</p>
                : !valid ? <p role="status" className="p-6">Choose a valid date range to see sales.</p>
                : history.error ? <div role="alert" className="flex flex-wrap items-center gap-3 p-6 text-sm">
                    {history.error}<Button type="button" variant="outline" onClick={history.refresh}>Retry</Button>
                  </div>
                : history.loading ? <LoadingSkeleton label="Loading sales history…" className="p-4" />
                : view === "filtered" && allowFilter ? <Filtered key={JSON.stringify([
                    pageDataScope(user), currentStore.id, terminalStoreId, storeIds, filters.storeId,
                    filters.from, filters.to, effectiveTimeZone(), filters.cashier,
                  ])} />
                : view === "bills" ? <Bills /> : view === "items" ? <Items /> : view === "payments" ? <Payments /> : <Breakdown />}
            </Suspense>
          </div>
        </div>
      </SalesReportContext.Provider>
    </AppShell>
  );
}
