import { useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  monthRange,
  periodText,
  recentDays,
  validDay,
  type CalendarRange,
} from "@/lib/history-period";
import { posDayKey, shiftCalendarDay } from "@/lib/time-zone";
import { HistoryDateNavigation } from "./HistoryDateNavigation";

type Scope = "shift" | "range" | "all";

export function ReceiptPeriodFilter({
  scope,
  currentShift,
  from,
  to,
  onChange,
}: CalendarRange & {
  scope: Scope;
  currentShift: boolean;
  onChange: (scope: Scope, range?: CalendarRange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"Day" | "Date range" | "Month">("Day");
  const [draft, setDraft] = useState({ from, to });
  const today = posDayKey();
  const isToday = scope === "range" && from === today && to === today;
  const previous = shiftCalendarDay(today, -1);
  const thisMonth = today.slice(0, 7);
  const lastMonth = shiftCalendarDay(thisMonth + "-01", -1).slice(0, 7);
  const valid = validDay(draft.from) && validDay(draft.to) && draft.from <= draft.to;
  const select = (next: Scope, range?: CalendarRange) => {
    setOpen(false);
    onChange(next, range);
  };
  const title =
    scope === "all"
      ? "Branch history"
      : scope === "range" && !isToday
        ? periodText({ from, to })
        : "History";
  const quick = [
    ["Yesterday", { from: previous, to: previous }],
    ["Last 7 days", recentDays(today, 7)],
    ["Last 30 days", recentDays(today, 30)],
    ["This month", { from: thisMonth + "-01", to: today }],
    ["Last month", monthRange(lastMonth)!],
  ] as const;
  return (
    <div
      role="group"
      aria-label="Receipt period"
      className="flex max-w-full flex-wrap items-center gap-1 rounded-xl border bg-card p-1"
    >
      <Button
        type="button"
        size="sm"
        variant={scope === "shift" ? "default" : "ghost"}
        aria-pressed={scope === "shift"}
        onClick={() => select("shift")}
      >
        {currentShift ? "Current shift" : "Latest loaded shift"}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={isToday ? "default" : "ghost"}
        aria-pressed={isToday}
        onClick={() => select("range", recentDays(posDayKey(), 1))}
      >
        Today
      </Button>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setDraft({ from, to });
            setMode(from !== to ? "Date range" : "Day");
          }
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="sm"
            className="max-w-full"
            variant={scope !== "shift" && !isToday ? "default" : "ghost"}
            aria-label={"History filter · " + title}
          >
            <CalendarDays className="size-4" />
            <span className="truncate">{title}</span>
            <ChevronDown className="size-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-[23rem] space-y-3 rounded-2xl"
          aria-label="Filter bill history"
        >
          <h2 className="text-sm font-semibold">Bill history</h2>
          <div className="grid grid-cols-2 gap-1.5">
            {quick.map(([name, range]) => (
              <Button
                key={name}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => select("range", range)}
              >
                {name}
              </Button>
            ))}
            <Button type="button" size="sm" variant="outline" onClick={() => select("all")}>
              Branch history
            </Button>
          </div>
          <div className="flex flex-wrap rounded-xl bg-muted p-1">
            {(["Day", "Date range", "Month"] as const).map((m) => (
              <Button
                type="button"
                key={m}
                size="sm"
                className="flex-1"
                variant={mode === m ? "secondary" : "ghost"}
                aria-pressed={mode === m}
                onClick={() => {
                  const start = validDay(draft.from) ? draft.from : today;
                  setMode(m);
                  setDraft(
                    m === "Month"
                      ? monthRange(start.slice(0, 7))!
                      : { from: start, to: m === "Day" || draft.to < start ? start : draft.to },
                  );
                }}
              >
                {m}
              </Button>
            ))}
          </div>
          {mode === "Month" ? (
            <label className="block space-y-1 text-xs">
              Month and year
              <Input
                type="month"
                value={draft.from.slice(0, 7)}
                onChange={(e) => setDraft(monthRange(e.target.value) ?? { from: "", to: "" })}
              />
            </label>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <label className="min-w-0 flex-1 basis-32 space-y-1 text-xs">
                  {mode === "Day" ? "Sale date" : "From"}
                  <Input
                    type="date"
                    className="min-w-0"
                    value={draft.from}
                    onChange={(e) =>
                      setDraft({
                        from: e.target.value,
                        to: mode === "Day" ? e.target.value : draft.to,
                      })
                    }
                  />
                </label>
                {mode === "Date range" && (
                  <label className="min-w-0 flex-1 basis-32 space-y-1 text-xs">
                    To
                    <Input
                      type="date"
                      className="min-w-0"
                      value={draft.to}
                      onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                    />
                  </label>
                )}
              </div>
              <HistoryDateNavigation {...draft} showToday={false} onChange={setDraft} />
            </>
          )}
          {valid ? (
            <p className="text-xs text-muted-foreground">{periodText(draft)}</p>
          ) : (
            <p role="alert" className="text-xs text-destructive">
              Choose valid dates with the start on or before the end.
            </p>
          )}
          <Button
            type="button"
            disabled={!valid}
            className="w-full"
            onClick={() => select("range", draft)}
          >
            Show bills
          </Button>
        </PopoverContent>
      </Popover>
    </div>
  );
}
