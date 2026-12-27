import {useSponsorshipTotals} from "@/lib/use-sponsorship-totals";
import { useViewedBranchShift } from "@/lib/use-viewed-branch-shift";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { inventoryMetrics } from "@/lib/inventory-metrics";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AnimatedMetric } from "./AnimatedMetric";
import { useReportSales } from "@/lib/use-report-sales";
import { dailyPaymentSummary } from "@/lib/daily-payment-summary";
import { methodLabel } from "@/core/types/pos-types";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { formatDate, formatTime, posDayKey } from "@/lib/time-zone";
import "./selling.css";
import { SellingShortcuts } from "./SellingShortcuts";
import { FinancialInfoTip, SalesTotalInfo } from "./FinancialInfo";
import { salesReconciliation } from "@/lib/sales-reconciliation";
import { SummaryCardRail } from "./SummaryCardRail";
import { pageDataScope } from "@/lib/page-data-cache";
import { useConfirmedPresentation } from "@/lib/use-confirmed-presentation";

import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Boxes,
  Info,
  PackageSearch,
  ShoppingCart,
  Store,
} from "lucide-react";
import { routePermissionForPath } from "./nav-config";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/lib/pos-auth";
import { usePos } from "@/lib/pos-store";
import { useVisibility } from "@/lib/ui-visibility";

type WorkspaceAction = {
  label: string;
  description: string;
  to: string;
  icon: typeof Store;
  sell?: boolean;
};

const detail = { label: "Retail workspace", description: "Sell, serve customers and manage the active shift.", icon: Store };

const ACTIONS: WorkspaceAction[] = [
    {
      label: "Open Register POS",
      description: "Start or continue selling.",
      to: "/",
      icon: ShoppingCart,
      sell: true,
    },
    {
      label: "Shift management",
      description: "Open, count or close the active shift.",
      to: "/shifts",
      icon: Activity,
    },
    {
      label: "Bill history",
      description: "Find and review completed sales.",
      to: "/receipts",
      icon: PackageSearch,
    },
  ];

export function TerminalWorkspaceHome() {
  const { state, currentStore, ready: inventoryReady, loadPhase } = usePos();
  const { shift: viewedShift, checked: shiftChecked, error: shiftError } = useViewedBranchShift();
  const { can, user, ready: authReady } = useAuth();
  const { visible, visibleRoute } = useVisibility();
  const visibleActions = ACTIONS.filter((action) => {
    const permission = action.sell ? "can_process_sale" : routePermissionForPath(action.to);
    return permission && can(permission) && visibleRoute(action.to);
  });
  const businessTimeZone = state.settings.integrations.timeZone;
  const [todayKey, setTodayKey] = useState(() => posDayKey(new Date(), businessTimeZone));
  useEffect(() => {
    const refreshDay = () => setTodayKey(posDayKey(new Date(), businessTimeZone));
    refreshDay();
    const timer = window.setInterval(refreshDay, 30_000);
    window.addEventListener("focus", refreshDay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshDay);
    };
  }, [businessTimeZone]);
  const storeIds = useMemo(() => [currentStore.id], [currentStore.id]);
  const {
    sales: todaySales,
    loading,
    error,
  } = useReportSales(state.sales, storeIds, todayKey, todayKey);
  const includeSponsorship=state.settings.integrations.includeSponsorshipInDailySales===true;
  const sponsorship=useSponsorshipTotals(storeIds,todayKey,todayKey,includeSponsorship);
  const completedSales = todaySales.filter((sale) => !sale.refunded);
  const todayTotals = useMemo(() => salesReconciliation(todaySales), [todaySales]);
  const todayRevenue = completedSales.reduce((sum, sale) => sum + sale.total, 0);
  const salesSummaryReady = !loading && !error;
  const revenueSummaryReady = salesSummaryReady && (!includeSponsorship || (!sponsorship.loading && !sponsorship.error));
  const paymentSummary = dailyPaymentSummary(completedSales);
  const catalogueProducts = useMemo(() => {
    const visible = createCatalogueVisibility(state.settings, state.stores, state.transfers);
    return state.products.filter(product => visible(product, currentStore.id));
  }, [state.settings, state.stores, state.transfers, state.products, currentStore.id]);
  const stockMetrics = inventoryMetrics(catalogueProducts, currentStore.id);
  const stockAlerts = [
    { label: "Low stock", value: stockMetrics.lowStock },
    { label: "Out of stock", value: stockMetrics.outOfStock },
    { label: "Negative stock", value: stockMetrics.negativeStock },
  ].filter(alert => alert.value > 0);
  const mainStockAlert = stockAlerts[0];
  const archivedProducts = catalogueProducts.filter((product) => product.archived === true).length;
  const activeProducts = catalogueProducts.length - archivedProducts;
  const PurposeIcon = detail.icon;
  const primaryAction = visibleActions[0];

  const metrics = {
    shift: visible("workspace.shiftStatus") && (
              <Metric
                key="shift"
                detail={viewedShift && !shiftError && viewedShift.openedAt
                  ? <span>Opened <strong>{formatTime(viewedShift.openedAt, { hour: "2-digit", minute: "2-digit" })}</strong></span>
                  : null}
                label="Shift"
                icon={Activity}
                tone={viewedShift ? "text-success bg-success/10" : "text-muted-foreground bg-muted"}
                value={viewedShift ? (viewedShift.state && viewedShift.state !== "ACTIVE" ? "Closing" : "Open") : !shiftChecked ? "Checking…" : shiftError ? "Unavailable" : "Closed"}
                hint={shiftError ? "Reconnecting — showing last known status" : viewedShift ? viewedShift.cashier : !shiftChecked ? "Checking selected branch" : "No open shift at this branch"}
              />
            ),
    bills: inventoryReady && can("can_view_sales_reports") && visible("workspace.todayBills") && salesSummaryReady && todaySales.length > 0 && (
              <Metric
                key="bills"
                detail={formatDate(todayKey)}
                label="Today's bills"
                icon={PackageSearch}
                tone="text-category-1 bg-category-1/10"
                value={<AnimatedMetric value={todaySales.length} />}
                hint={error ? "Could not refresh totals" : loading ? "Updating…" : "Current branch"}
              />
            ),
    revenue: inventoryReady && can("can_view_sales_reports") && visible("workspace.todayRevenue") && revenueSummaryReady && Math.abs(todayRevenue + sponsorship.total) >= 0.005 && (
              <Metric
                key="revenue"
                label={includeSponsorship?"Today's sales summary":"Today's revenue"}
                info={!loading && !error && <SalesTotalInfo totals={todayTotals} sponsorshipValue={includeSponsorship && !sponsorship.error ? sponsorship.total : 0} />}
                payments={paymentSummary}
                icon={BarChart3}
                tone="text-category-2 bg-category-2/10"
                value={
                  <AnimatedMetric
                    value={todayRevenue+sponsorship.total}
                    format={(value) =>
                      value.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })
                    }
                  />
                }
                hint={
                  error||sponsorship.error ? "Could not refresh totals" : loading||sponsorship.loading ? "Updating…" : includeSponsorship && sponsorship.total > 0 ?`Includes ${sponsorship.total.toFixed(2)} sponsorship value`:"Completed sales"
                }
              />
            ),
    stock: can("can_view_inventory") && visible("workspace.lowStock") && inventoryReady && mainStockAlert && (
              <Metric
                key="stock"
                icon={Boxes}
                tone={mainStockAlert?.label === "Negative stock" ? "text-destructive bg-destructive/10" : "text-warning bg-warning/10"}
                label={<>{mainStockAlert.label} <StockExplanation><span className="block">Low stock means positive stock at or below reorder level.</span>{stockAlerts.map(alert => <span key={alert.label} className="block">{alert.value.toLocaleString()} {alert.label.toLowerCase()}</span>)}</StockExplanation></>}
                value={<AnimatedMetric value={mainStockAlert.value} />}
                hint={
                  <>
                    <span className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-border/60 pt-2">
                      {activeProducts > 0 && <span>
                        Active{" "}
                        <strong className="font-medium text-foreground">
                          <AnimatedMetric value={activeProducts} />
                        </strong>
                      </span>}
                      {archivedProducts > 0 && <span>
                        Archived{" "}
                        <strong className="font-medium text-foreground">
                          <AnimatedMetric value={archivedProducts} />
                        </strong>
                      </span>}
                    </span>
                  </>
                }
              />
            ),
  };
  const metricScope = authReady && user ? JSON.stringify([pageDataScope(user), currentStore.id, todayKey, businessTimeZone]) : null;
  const confirmedBills = useConfirmedPresentation(metricScope, metrics.bills, inventoryReady && salesSummaryReady);
  const confirmedRevenue = useConfirmedPresentation(metricScope ? JSON.stringify([metricScope, includeSponsorship]) : null, metrics.revenue, inventoryReady && revenueSummaryReady);
  const confirmedStock = useConfirmedPresentation(metricScope, metrics.stock, inventoryReady);
  const currentMetrics = { ...metrics,
    bills: can("can_view_sales_reports") && visible("workspace.todayBills") ? confirmedBills : null,
    revenue: can("can_view_sales_reports") && visible("workspace.todayRevenue") ? confirmedRevenue : null,
    stock: can("can_view_inventory") && visible("workspace.lowStock") ? confirmedStock : null,
  };

  const actions = (
          <section className="selling-tools">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold">Selling tools</h2>
                <p className="text-sm text-muted-foreground">Your everyday tools, one step away.</p>
              </div>
            </div>
            <div className="workspace-actions">
              {visibleActions.map((action, index) => (
                <Link
                  key={`${action.to}-${action.label}`}
                  to={action.to}
                  search={action.sell ? { sell: true } : {}}
                  className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <Card className="workspace-action-card h-full transition-[border-color,background-color] duration-[var(--motion-fast)] group-hover:border-primary/40 group-hover:bg-muted/25 motion-reduce:transition-none">
                    <CardHeader className="workspace-action-header flex flex-row items-center space-y-0 gap-3 pb-2">
                      <span
                        className={`rounded-xl p-2.5 ${["bg-category-1/10 text-category-1", "bg-category-2/10 text-category-2", "bg-category-3/10 text-category-3", "bg-category-4/10 text-category-4"][index % 4]}`}
                      >
                        <action.icon className="size-5" />
                      </span>
                      <CardTitle className="workspace-action-title flex-1 text-base leading-snug">
                        {action.label}
                      </CardTitle>
                      <ArrowUpRight
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
                      />
                    </CardHeader>
                    <CardContent className="workspace-action-content text-sm text-muted-foreground">
                      {action.description}
                    </CardContent>
                  </Card>
                </Link>
              ))}
            </div>
          </section>
  );

  return (
    <AppShell>
      <div className="flex h-full min-h-0 flex-col">
        <SellingShortcuts />
        <div className="selling-home pos-page-container no-scrollbar min-h-0 flex-1 overflow-y-auto bg-background">
          <div className="w-full min-w-0 space-y-4">
            <header className="selling-intro">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-4">
                  <span className="rounded-2xl bg-primary/10 p-3 text-primary">
                    <PurposeIcon className="size-6" />
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
                        {detail.label}
                      </h1>
                      <Badge variant="outline">{currentStore.name}</Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{detail.description}</p>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Welcome back, {user?.name ?? "staff"}.
                    </p>
                  </div>
                </div>
                {primaryAction && (
                  <Link
                    to={primaryAction.to}
                    search={primaryAction.sell ? { sell: true } : {}}
                    className="selling-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    <primaryAction.icon className="size-4" /> {primaryAction.sell ? "Sell now" : primaryAction.label}
                  </Link>
                )}
              </div>
            </header>

            {can("can_view_sales_reports") && (loading || error || (includeSponsorship && (sponsorship.loading || sponsorship.error))) &&
              <p role={error || sponsorship.error ? "alert" : "status"} className="text-sm text-muted-foreground">{error || sponsorship.error ? "Could not refresh totals" : "Updating…"}</p>}
            {can("can_view_inventory") && !inventoryReady && <p role={loadPhase === "failed" ? "alert" : "status"} className="text-sm text-muted-foreground">{loadPhase === "failed" ? "Catalogue could not be loaded" : "Loading branch inventory…"}</p>}
            {Object.values(currentMetrics).some(Boolean) && <SummaryCardRail label="Workspace overview" className="selling-overview" desktopClassName="lg:flex lg:flex-wrap" desktopItemClassName="lg:flex-[1_1_13rem]">
              {(["shift", "bills", "revenue", "stock"] as const).filter(key => currentMetrics[key]).map(key => currentMetrics[key])}
            </SummaryCardRail>}

            {actions}
          </div>
        </div>
      </div>
    </AppShell>
  );
}

function Metric({
  label,
  value,
  hint,
  icon: Icon,
  tone,
  payments,
  info,
  detail,
}: {
  label: ReactNode;
  value: ReactNode;
  hint: ReactNode;
  icon: typeof Store;
  tone: string;
  payments?: { method: string; amount: number }[];
  info?: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <Card className="workspace-metric">
      <CardContent className="p-3 pt-3 sm:p-4 sm:pt-4 xl:p-5 xl:pt-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-1">
            <p className="text-sm font-medium text-muted-foreground">{label}</p>
            {info && <FinancialInfoTip label={typeof label === "string" ? label : "Financial total"}>{info}</FinancialInfoTip>}
          </div>
          <span className={`rounded-xl p-2 ${tone}`}>
            <Icon aria-hidden="true" className="size-4" />
          </span>
        </div>
        <p className="mt-2 min-w-0 text-xl font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere] xl:mt-3 xl:text-3xl">
          {value}
        </p>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{hint}</p>
        {detail && <div className="selling-detail">{detail}</div>}
        {payments && payments.length > 0 && (
          <dl className="mt-3 flex flex-wrap gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-xs">
            {payments.map((payment) => (
              <div key={payment.method} className="flex gap-1.5">
                <dt className="text-muted-foreground">{methodLabel(payment.method)}</dt>
                <dd className="font-medium tabular-nums">
                  <AnimatedMetric
                    value={payment.amount}
                    format={(value) =>
                      value.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })
                    }
                  />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

function StockExplanation({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <Tooltip open={open} onOpenChange={setOpen}><TooltipTrigger asChild>
    <button type="button" aria-label="Explain low-stock figures" className="inline-flex size-7 items-center justify-center rounded-md align-middle text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpen(value => !value)}><Info className="size-3.5" aria-hidden /></button>
  </TooltipTrigger><TooltipContent className="max-w-72 text-sm leading-relaxed">{children}</TooltipContent></Tooltip>;
}
