import { useMemo, useState } from "react";
import type { Shift } from "@/core/types/pos-types";
import { money } from "@/lib/pos-store";
import { reconcileShifts } from "@/lib/shift-reconciliation";
import { formatDate, formatDateTime } from "@/lib/time-zone";

type Props = {
  shifts: readonly Shift[];
  branch: string;
  zone: string;
};

const display = (value: number | null) => value === null ? "—" : money(value / 100);

export function ShiftReconciliation({ shifts, branch, zone }: Props) {
  const [open, setOpen] = useState(false);
  const data = useMemo(() => open ? reconcileShifts(shifts, branch, zone) : null, [open, shifts, branch, zone]);
  return <details className="rounded-xl border bg-card" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-semibold focus-visible:ring-2">
      Daily reconciliation
    </summary>
    {data && <div className="space-y-3 px-4 pb-4 text-sm">
      <p className="text-muted-foreground">Filtered shifts by opening date · {zone}. Amounts are from saved closings.
        Cash includes the float. Card and digital counts are independent of bank deposits.</p>
      {data.pending > 0 && <p role="status">{data.pending} open or unconfirmed shifts excluded.</p>}
      {data.conflicts > 0 ? <p role="alert">Shift identities or dates need review. Totals are unavailable.</p>
        : data.dates.length === 0 ? <p>No completed shifts in this selection.</p>
        : <p className="text-xs text-muted-foreground">A dash means a figure is missing. Open a day to see the individual shifts.</p>}
      {data.dates.map(({ day, rows, totals, review, incomplete, unavailable }) =>
        <details key={day} className="rounded-lg border">
          <summary className="cursor-pointer p-3">
            <strong>{formatDate(day)}</strong> · {rows.length} {rows.length === 1 ? "shift" : "shifts"}
            {review > 0 && <span className="font-semibold text-destructive"> · {review} to review</span>}
            {incomplete > 0 && <span> · {incomplete} with missing counts or totals</span>}
            {unavailable && !incomplete && <span> · Day totals unavailable</span>}
            {!review && !unavailable && <span> · Counts match</span>}
          </summary>
          <div className="space-y-3 px-3 pb-3">
            <Figures entries={totals} title="Day totals" />
            {rows.map(({ shift, entries, mismatch }) =>
              <Figures key={shift.id} entries={entries}
                title={shift.cashier + " · " + formatDateTime(shift.openedAt, { timeZone: zone }) + (mismatch ? " · Review" : "")} />)}
          </div>
        </details>)}
    </div>}
  </details>;
}

type Entry = ReturnType<typeof reconcileShifts>["dates"][number]["totals"][number];

function Figures({ entries, title }: { entries: Entry[]; title: string }) {
  return <div className="overflow-x-auto">
    <table className="w-full min-w-[21rem] text-right text-xs tabular-nums">
      <caption className="py-2 text-left font-semibold">{title}</caption>
      <thead><tr>{["Method", "Expected", "Counted", "Over / short"].map(label =>
        <th key={label} scope="col" className="px-1 py-2 first:text-left">{label}</th>)}</tr></thead>
      <tbody>{entries.map(e => <tr key={e.label} className="border-t">
        <th scope="row" className="px-1 py-2 text-left">{e.label}</th>
        <td className="px-1">{display(e.target)}</td><td className="px-1">{display(e.actual)}</td>
        <td className={e.conflict || e.difference ? "px-1 font-semibold text-destructive" : "px-1"}>
          {e.conflict ? "Check saved variance" : display(e.difference)}
        </td>
      </tr>)}</tbody>
    </table>
  </div>;
}
