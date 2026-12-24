/** Web shows task progress only. Native terminals also show verified connectivity. */
import { isAndroid, isTerminalApp } from "@/platform-config/platform";
import { StartupRing } from "./StartupRing";
import type { StartupPresentation } from "@/lib/desktop-startup-progress";
import { useEffect, useState } from "react";
import { Cloud, Database, ReceiptText, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  connectivity,
  lastHealth,
  subscribeConnectivity,
  subscribeHealth,
  type Connectivity,
  type HealthReport,
} from "@/core/activation/connection-health";
import { cn } from "@/lib/utils";
import { isOnlineOnly } from "@/lib/live-mode";
import { observeLocalStartup, type LocalStartupState } from "@/lib/local-startup";
import { EmergencyAccessLink } from "@/components/shared/EmergencyAccessLink";

function DatabaseIndicator({ label, icon: Icon, connected }: {
  label: string;
  icon: typeof Database;
  connected?: boolean;
}) {
  const checking = connected === undefined;
  return (
    <Icon role="img" aria-label={`${label}, ${checking ? "Checking…" : connected ? "Connected" : "Disconnected"}`}
      strokeWidth={2.25} className={cn("size-5 motion-safe:transition-colors",
        checking ? "till-connecting text-primary" : connected ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400")} />
  );
}

/** How long the startup screen waits before offering recovery. */
const STALL_MS = 12000;

export function TillLoader({
  message = "Loading store data…",
  onContinueOffline,
  onRetry,
  compact = false,
  startup,
}: {
  message?: string;
  onContinueOffline?: () => void;
  onRetry?: () => void;
  compact?: boolean;
  startup?: StartupPresentation;
}) {
  const controlledStartup = Boolean(startup);
  const terminal = isTerminalApp();
  const localCapable = terminal && !isOnlineOnly();
  const [database, setDatabase] = useState<LocalStartupState | null>(null);
  const [health, setHealth] = useState<HealthReport | null>(() => terminal ? lastHealth() : null);
  const [state, setState] = useState<Connectivity>(() => terminal ? connectivity() : "connecting");
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    if (!localCapable || !window.pos?.database?.getState) return;
    // Existing Electron snapshot and events only. Never open a SQL connection here.
    return observeLocalStartup(window.pos.database, setDatabase);
  }, [localCapable]);

  useEffect(() => {
    if (!terminal) return;
    // SQL can change state even when the central connection stays online.
    const off = subscribeConnectivity(setState);
    const offHealth = subscribeHealth(setHealth);
    setHealth(lastHealth());
    setState(connectivity());
    return () => {
      off();
      offHealth();
    };
  }, [terminal]);

  // Recovery must remain available even if the first connection check is
  // stalled. Connectivity notifications must not restart this deadline.
  useEffect(() => {
    if (controlledStartup) return;
    const stall = window.setTimeout(() => setStalled(true), STALL_MS);
    return () => window.clearTimeout(stall);
  }, [controlledStartup]);

  const central = state === "connecting" ? undefined : state === "online" && health?.cloud;
  const showLocal = localCapable && database?.enabled !== false && database?.state !== "disabled";
  const sqlConnecting = database?.state === "enabled_connecting" || database?.state === "enabled_validating";
  const local = sqlConnecting ? undefined : database?.connected ?? health?.local;
  const active = !startup || startup.active;
  const heading = startup?.message ?? message;
  const fullPage = !compact && !startup;

  return (
    <div data-android={terminal && isAndroid() || undefined} data-terminal={terminal || undefined} className={cn("flex w-full items-center justify-center px-3 py-5 sm:px-6", !compact && "till-entry min-h-dvh")}>
      <div className={cn("w-full min-w-0 max-w-md space-y-5 rounded-3xl border border-border/75 bg-card p-5 text-card-foreground shadow-lg shadow-foreground/5 sm:p-7", fullPage && "till-panel till-loading")}>
        <div className={cn("flex items-center gap-3", fullPage && "flex-col text-center")}>
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground"><ReceiptText className="size-6" aria-hidden /></span>
          <div className="min-w-0 max-w-full flex-1">
            <p className="text-xl font-semibold tracking-tight">Retail</p>
            <p role="status" aria-live="polite" className="till-status text-sm text-muted-foreground [overflow-wrap:anywhere]">{heading}</p>
          </div>
          {active && <span role="progressbar" aria-label={heading} className="shrink-0">
            <StartupRing className={fullPage ? "size-12 text-primary" : "size-9 text-primary"} />
          </span>}
        </div>
        {(startup?.detail || startup?.notice) && <div className="space-y-3 [overflow-wrap:anywhere]">
          {startup?.detail && <p className="text-sm text-muted-foreground">{startup.detail}</p>}
          {startup?.notice && <p role="status" className="rounded-xl bg-warning/10 p-3 text-sm text-warning">{startup.notice}</p>}
        </div>}
        {terminal && <div className="space-y-3 border-t border-border/75 pt-4">
          <div role="status" aria-label="Database connections" className="flex items-center justify-center gap-4">
            <DatabaseIndicator icon={Cloud} label="Central database" connected={central} />
            {showLocal && <DatabaseIndicator icon={Database} label="Local SQL Server" connected={local} />}
          </div>
          {showLocal && state !== "connecting" && local === false && <EmergencyAccessLink />}
        </div>}

      {!startup && stalled && (
        <div className="flex flex-col items-center gap-3 pt-2">
          <p role="status" className="max-w-xs text-center text-xs text-muted-foreground">
            Still loading. You can retry without clearing your saved connection.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={onRetry ?? (() => window.location.reload())}
            >
              <RefreshCw className="mr-1.5 size-3.5" /> Try again
            </Button>
            {onContinueOffline && showLocal && local && health?.local && (
              <Button size="sm" onClick={onContinueOffline}>
                Continue on this terminal
              </Button>
            )}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
