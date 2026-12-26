import { screenTimings } from "@/lib/screen-timing";
import { useEffect, useState } from "react";
import { latencySnapshot } from "@/lib/local-api-latency";
import { sessionEpoch } from "@/lib/session-epoch";

export function ApiLatencyPanel() {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState(() => ({ epoch: sessionEpoch(), rows: latencySnapshot(), screens: screenTimings() }));
  useEffect(() => {
    if (!open) return;
    const update = () => setSnapshot({ epoch: sessionEpoch(), rows: latencySnapshot(), screens: screenTimings() });
    update();
    const timer = window.setInterval(update, 5_000);
    return () => window.clearInterval(timer);
  }, [open]);
  const screens = snapshot.epoch === sessionEpoch() ? snapshot.screens : [];
  const rows = snapshot.epoch === sessionEpoch() ? snapshot.rows : [];
  return (
    <details className="min-w-0 rounded-lg border border-border p-3" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-semibold">API response times · This session</summary>
      <p className="mt-2 text-xs text-muted-foreground">
        Last 200 requests per area on this device. P95 is the time within which 95% of successful requests returned. Web timings end at response headers. Windows bridge timings include the body.
      </p>
      {rows.length === 0 && <p className="mt-3 text-sm">No timed API requests in this session yet.</p>}
      {rows.map(row => (
        <div key={row.area} className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm">
          <span className="font-medium">{row.area}</span>
          <span className="tabular-nums">{row.p95 === null ? "No successful requests" : `P95 · ${row.p95} ms`}</span>
          <p className="w-full break-words text-xs text-muted-foreground">
            {row.samples} successful · {row.failed} failed · {row.timeout} timed out · {row.cancelled} cancelled
          </p>
        </div>
      ))}
      {screens.length > 0 && (
        <div className="mt-3 border-t pt-2 text-sm">
          <p className="font-medium">Screen readiness</p>
          <p className="text-xs text-muted-foreground">Last visit from screen render to ready. Excludes navigation and download of page code. Register readiness starts with an open shift. First barcode scan measures the initial lookup including index setup.</p>
          {screens.map(({ screen, ms }) => (
            <div key={screen} className="mt-1 flex flex-wrap justify-between gap-2">
              <span>{screen}</span><span className="tabular-nums">{ms} ms</span>
            </div>
          ))}
        </div>
      )}
    </details>
  );
}
