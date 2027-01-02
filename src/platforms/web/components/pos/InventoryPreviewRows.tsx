import { useMemo, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDebounced } from "@/hooks/use-debounced";
import { productQuery, useInventoryHandoff } from "@/lib/inventory-search-handoff";
import { compileInventorySearch } from "@/lib/inventory-search";
import { createCatalogueVisibility } from "@/lib/branch-policy";
import { inventoryDefaultHidden, inventoryTableId, visibleInventoryColumns } from "@/lib/inventory-excel";
import type { InventoryPreview } from "@/lib/inventory-preview";
import { usePersonalAppearance } from "@/lib/personal-appearance";
import { useAuth } from "@/lib/pos-auth";
import { stockAt, usePos } from "@/lib/pos-store";

const pageSize = 20;
const subscribeEmpty = () => () => {};
const emptyCount = () => 0;

/** The normal editor mounts only after stock, prices and permissions agree. */
export function InventoryPreviewRows() {
  const { inventoryPreview, state, currentStore, navigationReady } = usePos();
  const { user, isAdmin, can } = useAuth();
  const { profile, editable } = usePersonalAppearance();
  const visible = useMemo(() => createCatalogueVisibility(state.settings, state.stores),
    [state.settings, state.stores]);
  if (!inventoryPreview || !user || !navigationReady || !can("can_view_inventory") || !can("can_bypass_shift_lock"))
    return <LoadingSkeleton label="Loading inventory" />;
  const columns = visibleInventoryColumns({
    showMoney: false, canEcom: false,
    personalHidden: profile.tableViews[inventoryTableId] ?? (editable ? inventoryDefaultHidden : []),
    rules: (state.settings.visibility?.hidden ?? {}) as Record<string, string[]>,
    role: isAdmin ? "admin" : user.metaRole ?? user.role ?? null,
    staffId: user.staffId ?? null, permissions: user.permissions,
  }).filter(key => key === "Product" || key === "Barcode" || key === "SKU" || key === "Stock ·");
  if (!columns.length) return <LoadingSkeleton label="Loading inventory" />;
  return <PreviewTable key={JSON.stringify([currentStore.id, columns])}
    stream={inventoryPreview} visible={visible} branch={currentStore.id} columns={columns} />;
}

export function PreviewTable({ stream, visible, columns, branch }: {
  stream: InventoryPreview;
  visible: Parameters<InventoryPreview["view"]>[1];
  columns: readonly string[];
  branch: string;
}) {
  const handoff = useInventoryHandoff();
  const [query, setQuery] = useState(() => handoff?.read() ?? "");
  const term = useDebounced(query.trim(), 100);
  const fields = columns.filter(key => key !== "Stock ·").join("|");
  const searching = query.trim() !== term;
  const unavailable = !!query.trim() && !fields;
  // A new query cannot show a previous query's rows while it settles. If
  // none of its identifier columns are permitted, don't turn it into an
  // unfiltered read. Replay only confirmed pages when a usable query settles.
  const view = useMemo(() => {
    if (searching || unavailable) return undefined;
    if (!term) return stream.view(branch, visible);
    const search = compileInventorySearch(productQuery(term), fields.split("|"), {
      storeCode: "", quantity: () => 0, sources: () => ({ quantity: 0, names: [] }),
    });
    return stream.view(branch, (item, id) => visible(item, id) && search.matches(item, 0));
  }, [stream, visible, branch, term, fields, searching, unavailable]);
  const count = useSyncExternalStore(view?.subscribe ?? subscribeEmpty, view?.count ?? emptyCount, emptyCount);
  const [page, setPage] = useState(0);
  const start = Math.max(0, Math.min(page, Math.floor((count - 1) / pageSize))) * pageSize;
  const rows = view?.rows(start, pageSize) ?? [];
  const status = searching ? "Searching…" :
    unavailable ? "Search unavailable in received columns" :
    !term ? count.toLocaleString() + " loaded" :
    !count ? "No matches in loaded products yet" :
    count.toLocaleString() + (count === 1 ? " match so far" : " matches so far");
  return <section aria-label="Products received so far" className="min-w-0 space-y-2">
    {fields && <Input type="search" aria-label="Search products" placeholder={fields.split("|").join(", ")}
      autoComplete="off" spellCheck={false} value={query}
      onFocus={e => handoff?.capture(e.currentTarget, true)}
      onSelect={e => handoff?.capture(e.currentTarget, true)}
      onBlur={e => handoff?.capture(e.currentTarget, false)}
      onChange={e => {
        handoff?.capture(e.currentTarget, true);
        setQuery(e.currentTarget.value);
        setPage(0);
      }} />}
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span role="status" className="text-muted-foreground">
        {status} · Checking remaining products and prices…
      </span>
      {count > pageSize && <div className="flex items-center gap-2 tabular-nums">
        <Button size="icon" variant="outline" aria-label="Previous products" disabled={!start}
          onClick={() => setPage(start / pageSize - 1)}><ChevronLeft /></Button>
        {start + 1}–{start + rows.length}
        <Button size="icon" variant="outline" aria-label="Next products" disabled={start + rows.length >= count}
          onClick={() => setPage(start / pageSize + 1)}><ChevronRight /></Button>
      </div>}
    </div>
    {!count ? <LoadingSkeleton label="Loading inventory" /> : <div className="rounded-xl border bg-card">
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
    </div>}
    {count > 0 && <LoadingSkeleton label="Loading more products" rows={2} />}
  </section>;
}
