import { useMemo, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { Button } from "@/components/ui/button";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { inventoryDefaultHidden, inventoryTableId, visibleInventoryColumns } from "@/lib/inventory-excel";
import type { InventoryPreview } from "@/lib/inventory-preview";
import { usePersonalAppearance } from "@/lib/personal-appearance";
import { useAuth } from "@/lib/pos-auth";
import { stockAt, usePos } from "@/lib/pos-store";

const pageSize = 20;

/** The normal editor mounts only after stock, prices and permissions agree. */
export function InventoryPreviewRows() {
  const { inventoryPreview, state, currentStore, navigationReady } = usePos();
  const { user, isAdmin, can } = useAuth();
  const { profile, editable } = usePersonalAppearance();
  const visible = useMemo(() => createCatalogueVisibility(state.settings, state.stores),
    [state.settings, state.stores]);
  const view = useMemo(() => inventoryPreview?.view(currentStore.id, visible),
    [inventoryPreview, currentStore.id, visible]);
  if (!view || !user || !navigationReady || !can("can_view_inventory") || !can("can_bypass_shift_lock"))
    return <LoadingSkeleton label="Loading inventory" />;
  const columns = visibleInventoryColumns({
    showMoney: false, canEcom: false,
    personalHidden: profile.tableViews[inventoryTableId] ?? (editable ? inventoryDefaultHidden : []),
    rules: (state.settings.visibility?.hidden ?? {}) as Record<string, string[]>,
    role: isAdmin ? "admin" : user.metaRole ?? user.role ?? null,
    staffId: user.staffId ?? null, permissions: user.permissions,
  }).filter(key => key === "Product" || key === "Barcode" || key === "SKU" || key === "Stock ·");
  if (!columns.length) return <LoadingSkeleton label="Loading inventory" />;
  return <PreviewTable view={view} branch={currentStore.id} columns={columns} />;
}

export function PreviewTable({ view, columns, branch }: {
  view: ReturnType<InventoryPreview["view"]>;
  columns: readonly string[];
  branch: string;
}) {
  const count = useSyncExternalStore(view.subscribe, view.count, () => 0);
  const [page, setPage] = useState(0);
  if (!count) return <LoadingSkeleton label="Loading inventory" />;
  const start = Math.min(page, Math.floor((count - 1) / pageSize)) * pageSize;
  const rows = view.rows(start, pageSize);
  return <section aria-label="Products received so far" className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span role="status" className="text-muted-foreground">
        {count.toLocaleString()} loaded · Checking remaining products and prices…
      </span>
      {count > pageSize && <div className="flex items-center gap-2 tabular-nums">
        <Button size="icon" variant="outline" aria-label="Previous products" disabled={!start}
          onClick={() => setPage(start / pageSize - 1)}><ChevronLeft /></Button>
        {start + 1}–{start + rows.length}
        <Button size="icon" variant="outline" aria-label="Next products" disabled={start + rows.length >= count}
          onClick={() => setPage(start / pageSize + 1)}><ChevronRight /></Button>
      </div>}
    </div>
    <div className="rounded-xl border bg-card">
      <table className="w-full table-fixed text-left text-sm">
        <thead className="text-xs text-muted-foreground"><tr>
          {columns.map(key => <th key={key} className={key === "Stock ·" ? "w-16 p-2 text-right" : "p-2"}>
            {key === "Stock ·" ? "Stock" : key}
          </th>)}
        </tr></thead>
        <tbody>{rows.map(product => <tr key={product.id} className="border-t border-border/60">
          {columns.map(key => <td key={key} className={key === "Stock ·"
            ? "p-2 text-right tabular-nums [overflow-wrap:anywhere]" : "p-2 [overflow-wrap:anywhere]"}>
            {key === "Product" ? product.name : key === "SKU" ? product.sku :
              key === "Barcode" ? product.barcode : stockAt(product, branch)}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <LoadingSkeleton label="Loading more products" rows={2} />
  </section>;
}
