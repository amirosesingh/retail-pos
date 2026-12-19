/**
 * The one status indicator for the whole app (web, desktop till and Android).
 *
 * A single cloud icon reports whether the central database is connecting,
 * online, unavailable, or rejecting the configured credentials.
 */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Cloud, CloudAlert, CloudOff, RefreshCw, Settings2 } from "lucide-react";
import { StatusValue } from "./StatusValue";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { subject } from "@/lib/sync-subject";
import { sameBranchId } from "@/lib/branch-id";
import { useSystemStatus, type StatusTone, type SystemStatus } from "@/lib/system-status";
import { heartbeat } from "@/core/activation/connection-health";
import type { ServiceCheck } from "@/lib/system-health";

import { databaseMenuState, type MenuTone } from "./use-system-integration";
const TONE_TEXT: Record<MenuTone, string> = {
  warning: "text-warning",
  connecting: "text-muted-foreground",
  ok: "text-success",
  busy: "text-accent",
  offline: "text-destructive",
  error: "text-destructive",
};

const TONE_CHIP: Record<MenuTone, string> = {
  warning: "border-warning/40 bg-warning/10 text-warning",
  connecting: "border-border bg-surface-2 text-muted-foreground",
  ok: "border-success/40 bg-success/10 text-success",
  busy: "border-accent/40 bg-accent/10 text-accent",
  offline: "border-destructive/40 bg-destructive/10 text-destructive",
  error: "border-destructive/40 bg-destructive/10 text-destructive",
};

/** The cloud icon in the state the tone describes. */
export function CloudStateIcon({ tone, className }: { tone: MenuTone; className?: string }) {
  const Icon = tone === "offline" ? CloudOff : tone === "error" ? CloudAlert : Cloud;
  return (
    <Icon
      aria-hidden
      className={cn("size-4", TONE_TEXT[tone], tone === "connecting" && "animate-pulse", className)}
    />
  );
}


/** Start-up / full-screen version: just the cloud, nothing else. */
export function ConnectingCloud({ className }: { className?: string }) {
  const { tone, label } = useSystemStatus();
  return (
    <div
      className={cn("flex min-h-screen items-center justify-center", className)}
      role="status"
      aria-label={label}
    >
      <CloudStateIcon tone={tone} className="size-10" />
    </div>
  );
}

type MenuProps = {
  canConfigure: boolean;
  branchId: string;
  browserPending: number | null;
  databaseCheck?: ServiceCheck;
  refresh: () => void;
};

function statusRow(label: string, value: string, tone?: MenuTone) {
  const text = <span className={cn("ml-auto min-w-0 break-words text-right text-xs font-medium", tone ? TONE_TEXT[tone] : "text-muted-foreground")}>{value}</span>;
  return (
    <div className="flex min-h-8 items-center gap-2 px-2 py-1 text-xs">
      <span className="shrink-0">{label}</span>{text}
    </div>
  );
}

export function DatabaseDetails({ status, canConfigure, branchId, browserPending, databaseCheck, refresh, close }: MenuProps & {
  status: SystemStatus;
  close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { web, local, pending, cloud, cloudTone, state, tone, issue } = databaseMenuState(status, browserPending, databaseCheck);
  if (web) return (
    <div className="p-1.5" aria-live="polite">
      <StatusValue label="Central database" value={cloud} color={TONE_TEXT[cloudTone]} at={databaseCheck?.at} />
    </div>
  );
  const work = status.activeWork;
  const subjects = canConfigure && work && sameBranchId(branchId, work.branchId) ? work.tables.map(subject).join(", ") : "";
  const sql = !status.local.connected ? "Unavailable" : !status.local.ready ? "Preparing" : status.local.inUse ? "Ready" : "Standby";
  const errors = [
    status.failed ? `${status.failed} failed` : "",
    status.conflicts ? `${status.conflicts} conflicts` : "",
  ].filter(Boolean).join(" · ");
  return <>
    <div className="flex items-center gap-1 border-b py-1 pl-3 pr-1.5">
      <CloudStateIcon tone={tone} />
      <h2 className="mr-auto text-sm font-semibold">Database &amp; sync</h2>
      <Button size="icon" variant="ghost" className="size-8" disabled={busy}
        aria-label="Re-check connection" title="Re-check connection" onClick={() => {
          setBusy(true);
          refresh();
          void heartbeat().catch(() => undefined).finally(() => setBusy(false));
        }}>
        <RefreshCw className={cn("size-4", busy && "animate-spin")} />
      </Button>
      {canConfigure && <Button asChild size="icon" variant="ghost" className="size-8">
        <Link to="/settings/database" aria-label="Database settings" title="Database settings" onClick={close}>
          <Settings2 className="size-4" />
        </Link>
      </Button>}
    </div>
    <div className="p-1.5" aria-live="polite">
      <StatusValue label="Central database" value={cloud} color={TONE_TEXT[cloudTone]} at={status.checkedAt} />
      {local && <StatusValue label="Local SQL Server" value={sql} at={status.local.lastCheckedAt}
        color={TONE_TEXT[!status.local.connected ? "error" : status.local.ready ? "ok" : "connecting"]} />}
      {statusRow("Saving to", status.databaseMode)}
      {statusRow("Pending", pending?.toLocaleString() ?? "Unconfirmed", pending === 0 ? "ok" : "warning")}
      {local && browserPending !== 0 && statusRow("Browser queue", browserPending?.toLocaleString() ?? "Unconfirmed", "warning")}
      <StatusValue label="Sync" value={state} color={TONE_TEXT[tone]} at={status.lastSyncAt} timeLabel="Last sync" empty="No sync yet" />
      {subjects && work && statusRow(`${work.count.toLocaleString()} syncing`, subjects, "busy")}
    </div>
    {issue && <div className="flex items-center justify-between gap-2 border-t bg-destructive/5 px-3 py-1.5 text-xs text-destructive">
      <span>{errors || "Database errors"}</span>
      {canConfigure && <Button asChild size="sm" variant="outline" className="h-8 rounded-lg border-destructive/30 text-xs text-destructive">
        <Link to="/settings/database" onClick={close}>Check</Link>
      </Button>}
    </div>}
  </>;
}

export function SystemStatusBadge({ className, ...props }: MenuProps & { className?: string }) {
  const status = useSystemStatus();
  const [open, setOpen] = useState(false);
  const { web, cloud, tone, pending } = databaseMenuState(status, props.browserPending, props.databaseCheck);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Connection: ${web ? cloud : status.label}`} title={web ? "Central database" : "Database & sync"}
          className={cn("flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs", TONE_CHIP[tone], className)}>
          <CloudStateIcon tone={tone} className="size-3.5" />
          {pending != null && pending > 0 && <span className="text-xs font-semibold">{pending}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[var(--radix-popover-content-available-height)] w-[min(18.5rem,calc(100vw-1rem))] overflow-y-auto rounded-xl p-0">
        <DatabaseDetails {...props} status={status} close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
