import { IdentifiedSelect } from "@/components/ui/identified-field";
import { ListFilter } from "lucide-react";
import { dailyViews, type DailyView } from "@/lib/daily-sales-visibility";

export function SalesView({
  mode,
  change,
}: {
  mode: DailyView;
  change: (mode: DailyView) => void;
}) {
  const filtered = mode !== "all";
  return (
    <label
      title={"Sales view · " + dailyViews[mode]}
      className={
        "relative inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-medium focus-within:ring-2 focus-within:ring-ring " +
        (filtered
          ? "border-primary/30 bg-primary/10 text-primary"
          : "bg-background text-muted-foreground hover:bg-muted")
      }
    >
      <ListFilter aria-hidden className="size-4" />
      {filtered && dailyViews[mode]}
      <IdentifiedSelect
        aria-label="Sales view"
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        value={mode}
        onChange={(e) => change(e.target.value as DailyView)}
      >
        {(Object.keys(dailyViews) as DailyView[]).map((key) => (
          <option key={key} value={key}>
            {dailyViews[key]}
          </option>
        ))}
      </IdentifiedSelect>
    </label>
  );
}
