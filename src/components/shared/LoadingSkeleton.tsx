import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type Layout = "table" | "cards" | "form" | "register" | "summary";

/** One status announcement per read. No placeholder prices or quantities. */
export function LoadingSkeleton({ label, layout = "table", rows = 5, className }: {
  label: string;
  layout?: Layout;
  rows?: number;
  className?: string;
}) {
  const cards = layout === "summary" || layout === "cards";
  return <div role="status" aria-label={label} aria-busy="true"
    className={cn("min-w-0 w-full space-y-3", className)}>
    <span className="sr-only">{label}</span>
    {cards && <div aria-hidden className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: layout === "summary" ? 4 : 8 }, (_, i) => (
        <div key={i} className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
          <Skeleton className="h-3 w-2/3" /><Skeleton className="h-5 w-1/2" />
        </div>
      ))}
    </div>}
    {layout === "form" && <div aria-hidden className="grid gap-5 sm:grid-cols-2">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="space-y-2">
        <Skeleton className="h-3 w-24" /><Skeleton className="h-10 w-full" />
      </div>)}
    </div>}
    {!cards && layout !== "form" && <div aria-hidden
      className={layout === "register" ? "grid gap-4 lg:grid-cols-[3fr_2fr]" : undefined}>
      <div className="min-w-0 divide-y divide-border/60 rounded-xl border border-border/60 bg-card">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className={i % 2 ? "h-3 w-2/3" : "h-3 w-4/5"} />
              <Skeleton className="h-2 w-1/3" />
            </div>
            <Skeleton className="hidden h-3 w-[18%] sm:block" />
            <Skeleton className="hidden h-3 w-[14%] lg:block" />
            <Skeleton className="h-4 w-[16%]" />
          </div>
        ))}
      </div>
      {layout === "register" && <Skeleton className="min-h-28 rounded-xl" />}
    </div>}
  </div>;
}

export function WorkspaceSkeleton({ path, title }: { path: string; title?: string }) {
  const layout = /^\/(dashboard|analytics|all-shops)\/?$/.test(path) ? "summary"
    : /^\/(settings|inventory-hub|reports|marketing|selling)\/?$/.test(path) ? "cards"
    : path.startsWith("/settings/") ? "form"
    : path === "/" || path === "/register" ? "register" : "table";
  return <section aria-label="Preparing this page" aria-busy="true" className="w-full min-w-0 space-y-5 p-4 sm:p-6">
    {title ? <h1 className="text-xl font-semibold">{title}</h1> : <Skeleton className="h-6 w-44 max-w-full" />}
    {(layout === "table" || layout === "register") && <Skeleton className="h-10 w-full max-w-xl" />}
    <LoadingSkeleton label="Loading this page" layout={layout} />
    {layout === "summary" && <Skeleton className="h-52 w-full rounded-xl" />}
  </section>;
}
