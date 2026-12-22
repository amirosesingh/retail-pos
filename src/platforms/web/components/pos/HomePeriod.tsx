import { useState } from "react";
import { CalendarCheck, CalendarRange, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { effectiveTimeZone, shiftCalendarDay } from "@/lib/time-zone";
import {
  fullDays,
  periodLabel,
  monthStart,
  monthToDate,
  periodOptions,
  windowBounds,
  wholeDays,
  type TradingWindow,
} from "@/lib/home-trading";

export function HomePeriod({
  today,
  value: selection,
  onChange,
}: {
  today: string;
  value: TradingWindow | null;
  onChange: (p: TradingWindow | null) => void;
}) {
  // Keep the default dynamic and distinct from an explicit Today or 30 days
  // selection when both happen to span the same dates.
  const value = selection ?? monthToDate(today);
  const [open, setOpen] = useState(false);
  const [draft, edit] = useState(value);
  const [error, setError] = useState("");
  const options = periodOptions(today);
  const preset = !selection ? "This month" : options.find(
    ({ value: p }) =>
      p.from === value.from && p.to === value.to && p.start === value.start && p.end === value.end,
  )?.label;
  const caption = !preset ? "Custom period" : /^\d/.test(preset) ? "Last " + preset : preset;
  function apply(p: TradingWindow, currentMonth = false) {
    try {
      windowBounds(p);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check your dates.");
      return;
    }
    onChange(currentMonth ? null : p);
    setOpen(false);
  }
  function shift(direction: number) {
    const days = 1 + (Date.parse(value.to) - Date.parse(value.from)) / 86400000;
    const month = !selection || (
      wholeDays(value) &&
      value.from.endsWith("-01") &&
      shiftCalendarDay(value.to, 1) === monthStart(value.from, 1));
    const from = month
      ? monthStart(value.from, direction)
      : shiftCalendarDay(value.from, days * direction);
    const to = month
      ? shiftCalendarDay(monthStart(from, 1), -1)
      : shiftCalendarDay(value.to, days * direction);
    const next = { ...value, from, to: to > today ? today : to };
    edit(next);
    setOpen(true);
    apply(next, month && from === monthStart(today));
  }
  return (
    <div className="home-period flex min-w-0 max-w-full flex-wrap items-center gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="home-today"
        title="Today"
        aria-label="Today"
        onClick={() => apply(fullDays(today, today))}
      >
        <CalendarCheck aria-hidden="true" /><span>Today</span>
      </Button>
      <div className="flex max-w-full min-w-0 items-center rounded-xl border bg-card p-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Previous period"
          onClick={() => shift(-1)}
        >
          <ChevronLeft />
        </Button>
        <Dialog
          open={open}
          onOpenChange={(v) => {
            setOpen(v);
            edit(value);
            setError("");
          }}
        >
          <DialogTrigger asChild>
            <Button
              variant="ghost"
              className="h-auto min-w-0 gap-2 px-1 py-1.5"
              aria-label={"Trading period · " + periodLabel(value)}
            >
              <CalendarRange className="size-4 text-primary" />
              <span className="grid min-w-0 gap-0.5 text-left">
                <strong className="text-xs leading-tight">{caption}</strong>
                <span className="whitespace-normal text-[11px] leading-tight text-muted-foreground">
                  {periodLabel(value)}
                </span>
              </span>
              <ChevronDown className="size-4" />
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-lg overflow-y-auto rounded-2xl">
            <DialogHeader>
              <DialogTitle>Trading period</DialogTitle>
              <DialogDescription>
                Use the store clock ({effectiveTimeZone()}). Both selected minutes are included.
              </DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
              {options.map((p) => (
                <Button
                  key={p.label}
                  type="button"
                  size="sm"
                  variant={p.label === preset ? "default" : "outline"}
                  aria-pressed={p.label === preset}
                  className="h-auto min-h-9 whitespace-normal rounded-xl px-1 text-xs"
                  onClick={() => apply(p.value, p.label === "This month")}
                >
                  {p.label}
                </Button>
              ))}
            </div>
            <label className="grid gap-1 text-xs">
              Whole month
              <Input
                type="month"
                value={
                  draft.from.endsWith("-01") &&
                  draft.to &&
                  shiftCalendarDay(draft.to, 1) === monthStart(draft.from, 1)
                    ? draft.from.slice(0, 7)
                    : ""
                }
                onChange={(e) => {
                  if (!/^\d{4}-\d\d$/.test(e.target.value)) return;
                  const from = e.target.value + "-01";
                  edit(fullDays(from, shiftCalendarDay(monthStart(from, 1), -1)));
                  setError("");
                }}
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(["from", "to", "start", "end"] as const).map((key, i) => (
                <label key={key} className="grid min-w-0 gap-1 text-xs">
                  {["From date", "Through date", "Start time", "End time"][i]}
                  <Input
                    className="min-w-0 rounded-xl px-2"
                    type={i < 2 ? "date" : "time"}
                    value={draft[key]}
                    onChange={(e) => {
                      edit({ ...draft, [key]: e.target.value });
                      setError("");
                    }}
                  />
                </label>
              ))}
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  edit(fullDays(draft.from, draft.to));
                  setError("");
                }}
              >
                All hours
              </Button>
              <Button onClick={() => apply(draft)}>Apply period</Button>
            </div>
          </DialogContent>
        </Dialog>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Next period"
          disabled={value.to >= today}
          onClick={() => shift(1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </div>
  );
}
