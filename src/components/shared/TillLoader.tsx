/** Web shows task progress only. Native terminals also show verified connectivity. */
import { isAndroid, isTerminalApp } from "@/platform-config/platform";
import { StartupRing } from "./StartupRing";
import type { StartupPresentation } from "@/lib/desktop-startup-progress";
import { useEffect, useState } from "react";
import { Cloud, Database, ReceiptText } from "lucide-react";
import { WebStartupProgress, WorkspaceRetry, WorkspaceScreen } from "./WorkspaceScreen";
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
    <Icon role="img" data-connected={connected || undefined} aria-label={`${label}, ${checking ? "Checking…" : connected ? "Connected" : "Disconnected"}`}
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
  startupDatabase,
  waitForResult = false,
}: {
  message?: string;
  onContinueOffline?: () => void;
  onRetry?: () => void;
  compact?: boolean;
  startup?: StartupPresentation;
  /** NativeBoot supplies its own snapshot. Null means the first read is pending. */
  startupDatabase?: LocalStartupState | null;
  /** The workspace owns a progress-aware deadline and renders its own failure. */
  waitForResult?: boolean;
}) {
  const controlledStartup = Boolean(startup) || waitForResult;
  // Desktop SSR cannot see the preload bridge. Keep the initial boot markup
  // identical on both sides until NativeBoot receives its first snapshot.
  const terminal = startupDatabase !== null && isTerminalApp();
  const localCapable = terminal && !isOnlineOnly();
  const [observed, setDatabase] = useState<LocalStartupState | null>(null);
  const database = startupDatabase === undefined ? observed : startupDatabase;
  const observeDatabase = localCapable && startupDatabase === undefined;
  const [health, setHealth] = useState<HealthReport | null>(() => terminal ? lastHealth() : null);
  const [state, setState] = useState<Connectivity>(() => terminal ? connectivity() : "connecting");
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    if (!observeDatabase || !window.pos?.database?.getState) return;
    // Existing Electron snapshot and events only. Never open a SQL connection here.
    return observeLocalStartup(window.pos.database, setDatabase);
  }, [observeDatabase]);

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
    if (controlledStartup || stalled) return;
    const stall = window.setTimeout(() => setStalled(true), STALL_MS);
    return () => window.clearTimeout(stall);
  }, [controlledStartup, stalled]);

  const central = state === "connecting" ? undefined : state === "online" && health?.cloud;
  const showLocal = localCapable && database?.enabled !== false && database?.state !== "disabled";
  const sqlConnecting = database?.state === "enabled_connecting" || database?.state === "enabled_validating";
  const local = sqlConnecting ? undefined : database?.connected ?? health?.local;
  const active = !startup || startup.active;
  const heading = startup?.message ?? message;
  const emergency = showLocal && state !== "connecting" && local === false;
  const signals = terminal && (
    <div role="status" aria-label="Database connections" className="flex items-center justify-center gap-4">
      <DatabaseIndicator icon={Cloud} label="Central database" connected={central} />
      {showLocal && <DatabaseIndicator icon={Database} label="Local SQL Server" connected={local} />}
    </div>
  );

  if (!controlledStartup && stalled) {
    return (
      <WorkspaceRetry onRetry={() => {
        setStalled(false);
        if (onRetry) onRetry();
        else window.location.reload();
      }}>
        {emergency && <EmergencyAccessLink className="mt-4" />}
        {onContinueOffline && showLocal && local && health?.local && (
          <Button className="mt-4" variant="outline" onClick={onContinueOffline}>
            Continue on this terminal
          </Button>
        )}
      </WorkspaceRetry>
    );
  }

  if (!compact && !startup) {
    if (!terminal) return <WebStartupProgress />;
    return (
      <WorkspaceScreen>
        <span className="till-receipt-tile"><ReceiptText aria-hidden /></span>
        <h1>Retail</h1>
        <p role="status" aria-live="polite">{heading}</p>
        <div role="progressbar" aria-label={heading} className="till-progress-track"><span /></div>
        {signals}
        {emergency && <EmergencyAccessLink className="mt-4" />}
      </WorkspaceScreen>
    );
  }

  return (
    <div data-android={terminal && isAndroid() || undefined} data-terminal={terminal || undefined} className={cn("flex w-full items-center justify-center px-3 py-5 sm:px-6", !compact && "till-entry min-h-dvh")}>
      <div className="w-full min-w-0 max-w-md space-y-5 rounded-3xl border border-border/75 bg-card p-5 text-card-foreground shadow-lg shadow-foreground/5 sm:p-7">
        <div className="flex items-center gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground"><ReceiptText className="size-6" aria-hidden /></span>
          <div className="min-w-0 max-w-full flex-1">
            <p className="text-xl font-semibold tracking-tight">Retail</p>
            <p role="status" aria-live="polite" className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{heading}</p>
          </div>
          {active && <span role="progressbar" aria-label={heading} className="shrink-0">
            <StartupRing className="size-9 text-primary" />
          </span>}
        </div>
        {(startup?.detail || startup?.notice) && <div className="space-y-3 [overflow-wrap:anywhere]">
          {startup?.detail && <p className="text-sm text-muted-foreground">{startup.detail}</p>}
          {startup?.notice && <p role="status" className="rounded-xl bg-warning/10 p-3 text-sm text-warning">{startup.notice}</p>}
        </div>}
        {terminal && <div className="space-y-3 border-t border-border/75 pt-4">
          {signals}
          {emergency && <EmergencyAccessLink />}
        </div>}
      </div>
    </div>
  );
}
