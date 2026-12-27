import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Timer, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { shiftIsClosing } from "@/lib/branch-shift-state";
import { useAuth } from "@/lib/pos-auth";
import { money } from "@/lib/pos-store";
import { formatDate, formatTime } from "@/lib/time-zone";
import { useVisibility } from "@/lib/ui-visibility";
import { useViewedBranchShift } from "@/lib/use-viewed-branch-shift";
import { ShiftRunningTime } from "./LiveClock";
import { routePermissionForPath } from "./nav-config";

const manageShift = routePermissionForPath("/shifts");

/** Read-only status for the selected shop. ShiftGuard owns the trading lock. */
export function BranchShiftIndicator() {
  const { shift, checked, error, currentStore } = useViewedBranchShift();
  const { can } = useAuth();
  const { visibleRoute } = useVisibility();
  const [open, setOpen] = useState(false);
  if (!shift && checked && !error) return null;

  const branch = currentStore.name || "selected branch";
  const closing = shiftIsClosing(shift);
  const status = error ? (shift ? "Reconnecting" : "Shift status unavailable")
    : !shift ? "Checking the open shift" : closing ? "Shift closing" : "Shift open";
  const start = shift ? Date.parse(shift.openedAt) : NaN;
  const opened = Number.isFinite(start)
    ? `${formatDate(start)} · ${formatTime(start, { hour: "2-digit", minute: "2-digit" })}`
    : null;
  const label = [status, branch, opened && `Opened ${opened}`].filter(Boolean).join(" · ");
  const active = shift && !closing && !error;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} title={label}
          className="group grid size-9 shrink-0 place-items-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-[44px]">
          <span aria-hidden="true" className={`relative grid size-8 place-items-center rounded-[10px] transition-colors
            ${active ? "bg-success/10 text-success group-hover:bg-success/20 group-data-[state=open]:bg-success/20"
              : "bg-warning/10 text-warning group-hover:bg-warning/20 group-data-[state=open]:bg-warning/20"}`}>
            <Timer size={18} strokeWidth={1.9} />
            <span className="absolute bottom-1.5 right-1 size-1.5 rounded-full bg-current ring-2 ring-background" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} collisionPadding={10} aria-label="Shift details"
        className="w-[18.5rem] space-y-3 text-[13px] [overflow-wrap:anywhere]">
        <div className="flex items-center justify-between gap-2">
          <div>
            <strong role="status" className="text-base font-semibold">{status}</strong>
            <div className="text-muted-foreground">{[branch, shift?.terminalName].filter(Boolean).join(" · ")}</div>
          </div>
          <button type="button" aria-label="Close shift details" onClick={() => setOpen(false)}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
            <X className="size-4" />
          </button>
        </div>
        {error && <p role="status">{shift ? "Showing the last known status while reconnecting." : "Retrying automatically…"}</p>}
        {shift && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-2 border-t pt-3 tabular-nums [&>dt]:text-muted-foreground [&>dd]:text-right [&>dd]:font-medium">
            <dt>Opened</dt><dd>{opened ? <time dateTime={shift.openedAt}>{opened}</time> : "Unavailable"}</dd>
            {opened && <><dt>Running</dt><dd><ShiftRunningTime start={start} /></dd></>}
            {shift.cashier && <><dt>Opened by</dt><dd>{shift.cashier}</dd></>}
            {Number.isFinite(shift.openingFloat) && <><dt>Opening float</dt><dd>{money(shift.openingFloat)}</dd></>}
          </dl>
        )}
        {manageShift && can(manageShift) && visibleRoute("/shifts") && (
          <Link to="/shifts" onClick={() => setOpen(false)}
            className="flex items-center justify-between gap-2 rounded-lg bg-primary/10 px-3 py-2.5 font-semibold text-primary hover:bg-primary/15">
            Shift management <ArrowUpRight className="size-4" aria-hidden="true" />
          </Link>
        )}
      </PopoverContent>
    </Popover>
  );
}
