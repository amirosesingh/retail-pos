import { formatDate, formatTime } from "@/lib/time-zone";
import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";

/** Stop ticking while the app is hidden. */
function useVisibleClock() {
  // Rendered only after mount so the server and the browser never disagree.
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
      setNow(Date.now());
      if (document.visibilityState === "visible") {
        timer = window.setInterval(() => setNow(Date.now()), 1000);
      }
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => {
      if (timer !== undefined) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", start);
    };
  }, []);

  return now;
}

/** Mounted only while shift details are visible. Report completed minutes. */
export function ShiftRunningTime({ start }: { start: number }) {
  const now = useVisibleClock();
  if (now === null || now < start) return <>—</>;
  const minutes = Math.floor((now - start) / 60_000);
  return <>{minutes >= 60 && `${Math.floor(minutes / 60)}h `}{minutes % 60}m</>;
}

export function LiveClock({ className, compact }: { className?: string; compact?: boolean }) {
  const now = useVisibleClock();
  if (now === null) return null;
  const d = new Date(now);
  const date = formatDate(d);
  const time = formatTime(d);

  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1 rounded-md border border-border bg-surface-2 px-1.5 py-0.5",
        className,
      )}
      aria-label="Current date and time"
    >
      <Clock className="size-3 shrink-0 text-muted-foreground" />
      <span className="numeric text-[11px] leading-tight">
        {!compact && <span className="text-muted-foreground">{date} · </span>}
        <span className="font-semibold">{time}</span>
      </span>
    </div>
  );
}
