import type { InventoryMetrics } from "@/lib/inventory-metrics";
import { FinancialBreakdown } from "./FinancialInfo";

const units = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 3 });

export function HomeStockBreakdown({ metrics: m, values }: {
  metrics: InventoryMetrics;
  values?: [string, string][];
}) {
  const archived = m.archived;
  const rows: [string, string][] = [
    ["Branch catalogue", String(m.products)], ["Categories", String(m.categories)],
    ["On-hand units", units(m.units)], ["Low stock", String(m.lowStock)],
    ["Zero stock", String(m.outOfStock)], ["Negative stock", String(m.negativeStock)],
  ];
  if (archived?.products) {
    rows.push(["Active units", units(m.units - archived.units)], ["Archived units", units(archived.units)],
      ["Archived products included", String(archived.products)],
      ["Of those, low / zero / negative", [archived.lowStock, archived.outOfStock, archived.negativeStock].join(" / ")]);
  }
  return <FinancialBreakdown rows={rows.concat(values ?? [])}>
    <p>Low stock counts positive quantities at or below each product’s reorder level.</p>
    <p>Inventory groups {m.outOfStock + m.negativeStock} products with zero or negative stock in this branch’s Archived view.</p>
    {!!archived?.products && <p>On-hand units include products archived company-wide. {values?.length ? "Values use active products only." : ""}</p>}
  </FinancialBreakdown>;
}
