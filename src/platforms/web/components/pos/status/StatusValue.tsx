import { useState } from "react";
import { formatTime } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

/** Keep a single value slot so inspecting a check never moves the next row. */
export function StatusValue({ label, value, color, dot, at, timeLabel = "Last check", empty = "Not checked" }: {
  label: string;
  value: string;
  color: string;
  dot?: string;
  at?: string | null;
  timeLabel?: string;
  empty?: string;
}) {
  const [showTime, setShowTime] = useState(false);
  const timestamp = at ? formatTime(at, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : empty;
  return (
    <button
      type="button"
      aria-pressed={showTime}
      aria-label={showTime ? `${label}, ${timeLabel} ${timestamp}, ${value}` : `${label}, ${value}`}
      onClick={() => setShowTime(previous => !previous)}
      className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
    >
      {dot && <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />}
      <span className="mr-auto shrink-0 font-medium">{label}</span>
      <span className={cn("min-w-0 break-words text-right text-xs font-medium tabular-nums", color)}>
        {showTime ? timestamp : value}
      </span>
    </button>
  );
}
