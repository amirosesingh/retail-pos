/** Keep the page controls usable while the first scoped figures arrive. */
export function HomePending({ label, refreshing = false }: { label: string; refreshing?: boolean }) {
  return (
    <div role="status" className={refreshing ? "sr-only" : "flex gap-3 overflow-hidden"}>
      <span className="sr-only">{label}</span>
      {!refreshing && [0, 1, 2].map(item => (
        <div key={item} aria-hidden="true" className="min-w-28 flex-1 space-y-3 rounded-xl border border-border/60 bg-card p-4 motion-safe:animate-pulse">
          <div className="h-2 w-2/3 rounded-full bg-muted" />
          <div className="h-4 w-1/2 rounded-full bg-muted" />
        </div>
      ))}
    </div>
  );
}
