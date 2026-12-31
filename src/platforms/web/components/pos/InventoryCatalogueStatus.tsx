import { AnimatedMetric } from "./AnimatedMetric";
import { Skeleton } from "@/components/ui/skeleton";

/** Counts are supplied by the already-authorized catalogue, before table filters. */
export function InventoryCatalogueStatus({ ready, loadPhase, activeCount, archivedCount, cards = false }: {
  ready: boolean;
  loadPhase?: "loading" | "ready" | "stalled" | "failed";
  activeCount: number;
  archivedCount: number;
  cards?: boolean;
}) {
  return <section aria-label="Catalogue totals" aria-busy={!ready}
    className={cards ? "min-w-0 text-sm" : "min-w-0 border-t border-border pt-3 text-sm"}>
    {!ready && loadPhase !== "failed" && loadPhase !== "stalled" ?
      <div role="status" className={cards ? "grid grid-cols-2 gap-2 sm:grid-cols-3" : "flex gap-3"}>
        <span className="sr-only">Loading catalogue…</span>
        {[0, 1, 2].map(i => <Skeleton key={i} className={cards
          ? `h-20 rounded-md ${i === 0 ? "col-span-2 sm:col-span-1" : ""}` : "h-6 flex-1"} />)}
      </div> : !ready ? <p role={loadPhase === "failed" ? "alert" : "status"} className="text-muted-foreground">
      {loadPhase === "failed" ? "Catalogue unavailable. Reconnect to verify product counts." : "Catalogue is taking longer to load…"}
    </p> : <dl className={cards ? "grid grid-cols-2 gap-2 sm:grid-cols-3" : "flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-1"}>
      {([["Total products", activeCount + archivedCount], ["Active", activeCount], ["Archived", archivedCount]] as const).map(([label, count], index) => <div key={label}
        className={cards ? `min-w-0 space-y-1 rounded-md border p-3 ${index === 0 ? "col-span-2 border-primary/30 bg-primary/5 sm:col-span-1" : "border-border bg-card"}` : "flex min-w-0 items-baseline gap-2"}>
        <dt className="text-muted-foreground">{label}</dt><dd className={cards ? "text-xl font-semibold tabular-nums [overflow-wrap:anywhere]" : "min-w-0 font-medium tabular-nums [overflow-wrap:anywhere]"}><AnimatedMetric value={count} /></dd>
      </div>)}
    </dl>}
  </section>;
}
