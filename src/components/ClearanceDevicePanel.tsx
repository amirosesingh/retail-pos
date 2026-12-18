import { MonitorSmartphone, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { deviceFeatures, type DeviceFeature } from "@/lib/clearance-devices";
import { useClearanceDevices } from "@/lib/use-clearance-devices";
import { terminalStatus, TERMINAL_STATUS_LABEL } from "@/lib/terminal-status";
import { formatDateTime } from "@/lib/time-zone";

const labels = {
  ready: "Ready",
  update: "Update needed",
  unverified: "Not verified",
  not_required: "Not required",
};
const styles = {
  ready: "text-primary",
  update: "text-destructive",
  unverified: "text-muted-foreground",
  not_required: "text-muted-foreground",
};

export function ClearanceDevicePanel() {
  const { report, checking, retry } = useClearanceDevices("settings");
  return (
    <section
      className="min-w-0 space-y-4 rounded-2xl border bg-card p-4 text-sm sm:p-5"
      aria-label="Campaign compatibility"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <MonitorSmartphone className="size-5 shrink-0 text-primary" aria-hidden />
          <h2 className="text-base font-semibold">Campaign compatibility</h2>
        </div>
        <Button size="sm" variant="outline" onClick={retry} disabled={checking} type="button">
          <RefreshCw className="size-4" aria-hidden />
          {checking ? "Checking…" : "Check now"}
        </Button>
      </div>
      <div className="space-y-1 rounded-xl bg-primary/5 px-3 py-2">
        <p className="font-medium">Web access</p>
        <p className="text-xs text-muted-foreground">
          The web app checks your staff permissions and branch access. No browser registration is
          required.
        </p>
      </div>
      {!report ? (
        <p role="status">
          {checking
            ? "Checking registered devices…"
            : "Device reports are unavailable. Check your connection and access, then try again."}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground" role="status">
            {report.total} registered · {report.sellers} selling · Checked{" "}
            {formatDateTime(new Date(report.checkedAt))}
          </p>
          {report.total > 0 && (
            <div className="grid gap-2 lg:grid-cols-3">
              {(Object.keys(deviceFeatures) as DeviceFeature[]).map((key) => (
                <div
                  key={key}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 p-3 lg:block"
                >
                  <div>
                    <p className="font-medium">{deviceFeatures[key].label}</p>
                    <p className="my-1 text-xs text-muted-foreground">
                      {key === "large" ? "All devices" : "Selling devices"} · v
                      {deviceFeatures[key].version}+
                    </p>
                  </div>
                  <strong className={styles[report[key]]}>{labels[report[key]]}</strong>
                </div>
              ))}
            </div>
          )}
          {!report.total && (
            <p>
              No installed devices are registered. Authorized staff can manage campaigns on the web.
            </p>
          )}
          {report.devices.length > 0 && (
            <ul
              className="max-h-64 divide-y overflow-y-auto rounded-xl border"
              aria-label="Registered device versions"
            >
              {report.devices.map((d, index) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 [overflow-wrap:anywhere]"
                  key={index}
                >
                  <div className="min-w-0">
                    <p className="font-medium">
                      {d.name || "Unnamed device"} · {d.version || "Version unknown"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {d.selling ? d.location || "Selling device" : "Management"} ·{" "}
                      {d.platform === "mobile"
                        ? "Mobile"
                        : d.platform === "pc"
                          ? "PC"
                          : "Unknown platform"}{" "}
                      ·{" "}
                      {d.lastSeen ? (
                        <>
                          {
                            TERMINAL_STATUS_LABEL[
                              terminalStatus(
                                { status: "used", lastSeenAt: d.lastSeen },
                                Date.parse(report.checkedAt),
                              )
                            ]
                          }
                          {" · "}
                          {formatDateTime(new Date(d.lastSeen))}
                        </>
                      ) : (
                        "No check-in"
                      )}
                    </p>
                  </div>
                  {d.issue === "unverified" ? (
                    <span>Not verified</span>
                  ) : d.issue === "ready" ? (
                    <span className="text-xs font-medium text-primary">Ready</span>
                  ) : (
                    <span className="font-medium text-destructive">
                      Update for {deviceFeatures[d.issue].label.toLowerCase()}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {report.devices.length === 100 && report.total > 100 && (
            <p>Showing 100 devices. Totals include all registered devices.</p>
          )}
        </>
      )}
      <p className="text-xs text-muted-foreground">
        All locations are checked every minute while this page is open. Offline devices keep their
        last verified version. Unknown versions and preview builds stay unverified.
      </p>
    </section>
  );
}
