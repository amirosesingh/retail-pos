import { useMemo, useState } from "react";
import { Boxes, ChevronDown } from "lucide-react";
import type { Store } from "@/core/types/pos-types";
import { stockDisplayLocations } from "@/lib/all-shops-stock";
import { canonicalBranchId } from "@/lib/branch-id";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { formatMoney } from "@/lib/currency";
import { storeGroups } from "@/lib/home-trading";
import { inventoryMetrics, onHandUnitCost, type InventoryMetrics } from "@/lib/inventory-metrics";
import { useAuth } from "@/lib/pos-auth";
import { usePos } from "@/lib/pos-store";
import { useVisibility } from "@/lib/ui-visibility";
import { pageDataScope } from "@/lib/page-data-cache";
import { FinancialBreakdown } from "./FinancialInfo";
import { HomeCards } from "./HomeCards";

type Props = {
  selected: Store[];
  // All Shops already computes these values for the shop details.
  metrics?: ReadonlyMap<string, InventoryMetrics>;
};

export function HomeStockByShop({ selected, metrics }: Props) {
  const { ready, user, can, canSwitchStores, terminalStoreId } = useAuth();
  const { currentStore, stores } = usePos();
  const { visible, visibleRoute } = useVisibility();
  const allowed = ready && !!user && can("can_view_inventory") && visibleRoute?.("/inventory") &&
    visible("dashboard.inventorySummary");
  const shops = useMemo(() => {
    if (!allowed) return [];
    // Historical report locations do not grant access to current inventory.
    const active = new Set(stores.map(store => canonicalBranchId(store.id)));
    return stockDisplayLocations(selected.filter(s => active.has(canonicalBranchId(s.id))), {
      currentStoreId: currentStore.id, terminalStoreId, userStoreId: user?.storeId, canSwitchStores,
    });
  }, [allowed, stores, selected, currentStore?.id, terminalStoreId, user?.storeId, canSwitchStores]);
  if (!user || !shops.length) return null;
  const showCost = can("can_view_cost_margin") && visible("inventory.stockValue");
  const scope = JSON.stringify([pageDataScope(user), shops.map(store => store.id), showCost]);
  return <StockDisclosure key={JSON.stringify(pageDataScope(user))} scope={scope} shops={shops} metrics={metrics} showCost={showCost} />;
}

type RowProps = { shops: Store[]; metrics?: Props["metrics"]; showCost: boolean };

function StockDisclosure({ scope, shops, metrics, showCost }: RowProps & { scope: string }) {
  const [open, setOpen] = useState(false);
  const { ready: inventoryReady, loadPhase } = usePos();
  return (
    <div className="home-stock">
      <button type="button" aria-label="Current stock by shop" title="Current stock by shop"
        aria-expanded={open} className="home-stock-toggle"
        onClick={() => setOpen(v => !v)}>
        <Boxes aria-hidden size={16} />Stock
        <span>{shops.length}</span><ChevronDown aria-hidden size={15} />
      </button>
      {open && (inventoryReady
        ? <StockRow key={scope} shops={shops} metrics={metrics} showCost={showCost} />
        : loadPhase === "failed"
          ? <p role="alert">Stock is unavailable. Reconnect to load the catalogue.</p>
          : <p role="status">Loading current stock…</p>)}
    </div>
  );
}

// Remain unmounted until requested. Use the same catalogue and costing rules
// as Dashboard without changing the operating branch or reading more reports.
function StockRow({ shops, metrics, showCost }: RowProps) {
  const { state } = usePos();
  const { products, settings, stores, transfers } = state;
  const visibleAt = useMemo(() => createCatalogueVisibility(settings, stores, transfers),
    [settings, stores, transfers]);
  const rows = useMemo(() => {
    const clusters = storeGroups(shops);
    const names = new Map(clusters.map(group => [group.id, group.label]));
    const ordered = clusters.flatMap(group => group.stores).concat(
      shops.filter(s => !canonicalBranchId(s.groupId)));
    return ordered.map(store => {
      const id = canonicalBranchId(store.id);
      const value = metrics?.get(id) ??
        inventoryMetrics(products.filter(product => visibleAt(product, store.id)), store.id);
      return { store, value, cluster: clusters.length > 1 ? names.get(canonicalBranchId(store.groupId)) : undefined };
    });
  }, [shops, metrics, products, visibleAt]);
  const units = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });
  return <HomeCards label="Current stock by shop" location
    description="Current quantities, independent of the sales period"
    detail={id => {
      const row = rows.find(r => r.store.id === id);
      if (!row) return null;
      const m = row.value;
      const amounts: [string, string][] = [
        ["Active catalogue", String(m.products)], ["Categories", String(m.categories)],
        ["On-hand units", units(m.units)], ["Low stock", String(m.lowStock)],
        ["Zero stock", String(m.outOfStock)], ["Negative stock", String(m.negativeStock)],
      ];
      if (showCost) {
        const unitValue = onHandUnitCost(products.filter(p => visibleAt(p, id)), id,
          settings.integrations?.totalUnitCost);
        amounts.push(["Purchase cost value", formatMoney(m.costValue)],
          ["Total unit cost value", unitValue === null ? "Review cost rules" : formatMoney(unitValue)],
          ["Retail value", formatMoney(m.retailValue)],
          ["Potential profit at purchase cost", formatMoney(m.potentialProfit)]);
      }
      return <FinancialBreakdown rows={amounts} />;
    }}>
    {rows.map(({ store, value: m, cluster }) =>
      <div key={store.id} data-home-id={store.id} aria-label={"Stock · " + store.name}>
        <p>{store.name}</p>
        {cluster && <span className="home-cluster">{cluster}</span>}
        <b className="numeric">{units(m.units)} <small>on hand</small></b>
        <div className="home-stock-counts">
          <span className={m.lowStock ? "text-warning" : undefined}>{m.lowStock} low</span><span>{m.outOfStock} zero</span>
          <span className={m.negativeStock ? "text-destructive" : undefined}>{m.negativeStock} negative</span>
        </div>
        {showCost && <span className="home-purchase">Purchase cost {formatMoney(m.costValue)}</span>}
      </div>)}
  </HomeCards>;
}
