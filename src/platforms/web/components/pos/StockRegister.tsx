import { useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Boxes, ClipboardCheck, ClipboardList, PackageCheck, Send, Truck } from "lucide-react";
import { Table } from "@/components/ui/table";
import { useAuth } from "@/lib/pos-auth";
import { InventorySearch, StockMetrics } from "./InventoryWorkspace";

type Metrics = ComponentProps<typeof StockMetrics>["values"];

export function StockRegister({ kind, query, setQuery, filters, children }: {
  kind: "transfers" | "requests";
  query: string;
  setQuery: (value: string) => void;
  filters: ReactNode;
  children: ReactNode;
}) {
  const { can } = useAuth();
  const [summary, setSummary] = useState<HTMLDivElement | null>(null);
  const [columns, setColumns] = useState<HTMLDivElement | null>(null);
  const movements = kind === "transfers";

  function renderSummary(count: number, totals: Record<string, number>, visible: ReadonlySet<string>) {
    if (!summary) return null;
    const metrics: Metrics = [
      [movements ? "Matching records" : "Matching requests", count, ClipboardList],
    ];
    const status = visible.has("Status");
    const approve = status && can("can_approve_transfer");
    const receive = status && can("can_receive_transfer");
    if (movements) {
      const qty = visible.has("Qty");
      if (qty) metrics.push(["Units requested", totals.requested ?? 0, Boxes,
        approve ? (totals.awaiting ?? 0) + " awaiting approval" : undefined]);
      if (qty && !totals.missingApproved) metrics.push(["Units approved", totals.approved ?? 0, ClipboardCheck,
        status ? (totals.ready ?? 0) + " ready to send" : undefined]);
      if (qty && !totals.missingSent) metrics.push(["Units sent", totals.sent ?? 0, Truck,
        receive ? (totals.inbound ?? 0) + " incoming in transit" : undefined]);
      if (qty && !totals.missingCounted) metrics.push(["Units counted", totals.counted ?? 0, PackageCheck,
        receive ? (totals.arrived ?? 0) + " awaiting count" : undefined]);
      if (qty && (totals.missingApproved || totals.missingSent || totals.missingCounted)) {
        metrics[0][3] = "Incomplete quantities excluded";
      } else {
        metrics[0][3] = (totals.requests ?? 0) + " requests · " + (count - (totals.requests ?? 0)) + " transfers";
      }
    } else {
      if (visible.has("Items")) metrics.push(["Items ordered", totals.items ?? 0, Boxes]);
      if (visible.has("Requested units")) metrics.push(["Units requested", totals.units ?? 0, Send]);
      if (status) metrics.push(["Awaiting action", totals.open ?? 0, ClipboardCheck]);
    }
    return createPortal(<StockMetrics values={metrics} />, summary);
  }

  return <>
    <div ref={setSummary} aria-live="polite" />
    <section className="stock-panel stock-register" aria-label={movements ? "Movement log" : "Stock request log"}>
      <div className="stock-toolbar">
        <InventorySearch label="Reference, branch, description or status" value={query} onChange={setQuery} />
        <div className="stock-register-controls">
          <div className="stock-tabs">{filters}</div>
          <div className="stock-column-tools" ref={setColumns} />
        </div>
      </div>
      <Table tableId={movements ? "routes/transfers.index#1" : "routes/requests.index#1"}
        managed toolbarFilters controlsTarget={columns} renderManagedSummary={renderSummary}>
        {children}
      </Table>
    </section>
  </>;
}
