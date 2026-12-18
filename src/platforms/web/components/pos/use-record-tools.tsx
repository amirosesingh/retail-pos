import { useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { Boxes, ClipboardCheck, ClipboardList, PackageCheck, Wallet } from "lucide-react";
import { money } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import { StockMetrics } from "./InventoryWorkspace";

type Metrics = ComponentProps<typeof StockMetrics>["values"];

export function useRecordTools(kind: "counts" | "purchases") {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [columns, setColumns] = useState<HTMLDivElement | null>(null);
  const { can } = useAuth();
  function renderSummary(count: number, totals: Record<string, number>, visible: ReadonlySet<string>) {
    if (!target) return null;
    const counts = kind === "counts";
    const values: Metrics = [[counts ? "Matching counts" : "Matching orders", count, ClipboardList]];
    if (visible.has(counts ? "Items" : "Unique items")) values.push(["Items", totals.Items ?? 0, Boxes]);
    if (!counts && visible.has("Total units")) values.push(["Units", totals.Units ?? 0, PackageCheck]);
    if (can("can_view_cost_margin") && visible.has(counts ? "Impact" : "Total cost")) {
      const label = counts ? "Net impact" : "Total cost";
      values.push([label, money(totals[counts ? "Net impact" : "Amount"] ?? 0), Wallet]);
    }
    return createPortal(<StockMetrics values={values} />, target);
  }
  return {
    summary: <div ref={setTarget} className="empty:hidden" aria-live="polite" />,
    tools: <div className="stock-column-tools" ref={setColumns} />,
    table: { managed: true, controlsTarget: columns, toolbarFilters: true, renderManagedSummary: renderSummary },
  };
}
