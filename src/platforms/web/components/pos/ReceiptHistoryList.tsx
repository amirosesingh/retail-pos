import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { memo, useState, type ReactNode } from "react";
import { ChevronRight, ReceiptText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Sale } from "@/core/types/pos-types";
import { money } from "@/lib/pos-store";
import { formatDateTime } from "@/lib/time-zone";
import { isMissedBillReference } from "@/lib/missed-bill-reference";

const batch = 60;
const columns = "grid grid-cols-[minmax(0,1fr)_minmax(0,0.55fr)] items-center gap-x-2 gap-y-1 @3xl:gap-3 px-3 sm:px-4 @3xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,.8fr)_minmax(0,.8fr)_1rem]";

const ReceiptRow = memo(function ReceiptRow({ sale, cloud, onSelect }: {
  sale: Sale;
  cloud: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => onSelect(sale.id)}
        className={columns + " w-full py-3 text-left text-sm transition-colors hover:bg-primary/5 focus-visible:bg-primary/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [overflow-wrap:anywhere]"}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="font-semibold tabular-nums">{sale.receiptNo}</span>
          {isMissedBillReference(sale.receiptNo) && <Badge variant="outline">Late entry</Badge>}
          {sale.correctedAt && <Badge variant="secondary">Corrected</Badge>}
          {cloud && <Badge variant="secondary">Cloud history</Badge>}
          {sale.refunded && <Badge variant="outline" className="border-destructive/50 text-destructive">Refunded</Badge>}
        </span>
        <span className="text-xs text-muted-foreground">
          {formatDateTime(new Date(sale.createdAt))}
        </span>
        <span className="text-xs text-muted-foreground @3xl:text-sm">
          {sale.cashier} · {sale.lines.length} {sale.lines.length === 1 ? "item" : "items"}
        </span>
        <span className="col-start-2 row-start-2 max-w-full justify-self-end @3xl:col-auto @3xl:row-auto @3xl:justify-self-start rounded-full bg-muted px-2 py-1 text-xs capitalize">
          {sale.method.replaceAll("_", " ")}
        </span>
        <span className="col-start-2 row-start-1 text-right font-semibold tabular-nums @3xl:col-auto @3xl:row-auto">
          {money(sale.total)}
        </span>
        <ChevronRight className="hidden size-4 text-muted-foreground @3xl:block" aria-hidden />
      </button>
    </li>
  );
});

// Reveal known rows locally. Only the explicit history button may fetch a database page.
export function ReceiptHistoryList({ rows, lens, cloudHistory, onSelect, hasOlder, loading, onLoadOlder, empty }: {
  rows: Sale[];
  lens:(label:string)=>ReactNode;
  cloudHistory: ReadonlySet<string>;
  onSelect: (id: string) => void;
  hasOlder: boolean;
  loading: boolean;
  onLoadOlder: () => void;
  empty: string;
}) {
  const [limit, setLimit] = useState(batch);
  const more = limit < rows.length;
  const reveal = () => setLimit(current => current + batch);
  return (
    <section aria-label="Receipts" className="@container flex min-h-48 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
      <div tabIndex={0} role="region" aria-label="Receipt list" aria-busy={loading}
        className="min-h-0 flex-1 overflow-auto overscroll-x-contain scroll-pt-14 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        onScroll={({ currentTarget: list }) => {
          if (more && list.scrollHeight - list.scrollTop - list.clientHeight < 240) reveal();
        }}>
        <div className="flex flex-wrap items-center gap-x-3 border-b bg-muted px-3 py-1 text-xs font-medium text-muted-foreground @3xl:sticky @3xl:top-0 @3xl:z-10 @3xl:grid @3xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,.8fr)_minmax(0,.8fr)_1rem] @3xl:px-4 @3xl:py-2">
          {["Receipt", "Date and time", "Cashier", "Payment", "Total"].map(label => (
            <span key={label} className={"list-heading" + (label === "Total" ? " col-start-2 row-start-1 justify-end @3xl:col-auto @3xl:row-auto" : "")}>
              {label}{lens(label)}
            </span>
          ))}
        </div>
        {!rows.length && loading && <LoadingSkeleton label="Loading receipts…" />}
        {!rows.length && !loading && (
          <div className="sticky left-0 grid min-h-32 place-content-center justify-items-center gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
            <ReceiptText className="size-6" aria-hidden />
            {empty}
          </div>
        )}
        <ul className="divide-y divide-border">
          {rows.slice(0, limit).map(sale => (
            <ReceiptRow key={sale.id} sale={sale} cloud={cloudHistory.has(sale.id)} onSelect={onSelect} />
          ))}
        </ul>
        {(more || hasOlder) && (
          <div className="sticky left-0 border-t p-3 text-center">
            <Button variant="outline" size="sm" onClick={more ? reveal : onLoadOlder} disabled={!more && loading}>
              {more ? "Show more receipts" : loading ? "Loading…" : "Load older receipts"}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
