/**
 * Consolidated header status controls.
 *
 * Two buttons replace four pills:
 *  - SystemAlertsButton   = system integration health + security alerts
 *  - ConnectionStatusButton = online sync + offline/local SQL database
 *
 * Each shows a single icon normally. When both halves are "active" at the same
 * time (a service is degraded/down *and* alerts are open, or sync needs
 * attention *and* the local database is in use), the button splits in half:
 * left half = first signal, right half = second signal.
 *
 * No database path, instance or table name is ever printed inline — that
 * detail lives in the popover only.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { isTerminalApp } from "@/platform-config/platform";
import {
  Activity,
  Settings2,
  ShieldAlert,
  RefreshCw,
} from "lucide-react";
import { StatusValue } from "./status/StatusValue";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { usePos } from "@/lib/pos-store";
import { useAuth } from "@/lib/pos-auth";
import {
  overallState,
  checkServices,
  checkSync,
  STATE_LABEL,
  type ServiceCheck,
  type ServiceState,
} from "@/lib/system-health";
import { countOpenFindings, SECURITY_FINDINGS_CHANGED } from "@/lib/security-alerts";
import { IntegrationContext, useDatabaseMenu, useSystemIntegration } from "./status/use-system-integration";
import { useSettingsNav } from "./settings/use-settings-nav";
import { subscribeExternalClientReset } from "@/integrations/supabase/external-client";
import { APP_RESUME_EVENT, connectivity, subscribeConnectivity } from "@/core/activation/connection-health";
import { hasCentralAuthSession, subscribeCentralAuthSession } from "@/lib/session-presence";
import { createRefreshQueue } from "@/lib/background-refresh";
import { subscribeDataChange } from "@/lib/sync-engine";
import { SystemStatusBadge } from "@/platforms/web/components/pos/status/SystemStatus";
import { loadPublicFlags, usePublicFlags } from "@/lib/public-flags";
import { releasePublicHosts } from "@/lib/release-public-hosts";

const DOT: Record<ServiceState, string> = {
  ok: "bg-success",
  degraded: "bg-warning",
  down: "bg-destructive",
  checking: "bg-muted-foreground",
};

type Tone = "ok" | "warn" | "bad" | "idle";

const TONE_CLASS: Record<Tone, string> = {
  ok: "border-success/40 bg-success/10 text-success",
  warn: "border-warning/40 bg-warning/10 text-warning",
  bad: "border-destructive/40 bg-destructive/10 text-destructive",
  idle: "border-border bg-surface-2 text-muted-foreground",
};

const TONE_TEXT: Record<Tone, string> = {
  ok: "text-success",
  warn: "text-warning",
  bad: "text-destructive",
  idle: "text-muted-foreground",
};

/** One icon, or two halves separated by a hairline when both sides are active. */
function SplitTrigger({
  left,
  right,
  leftTone,
  rightTone,
  split,
  label,
  className,
}: {
  left: ReactNode;
  right: ReactNode;
  leftTone: Tone;
  rightTone: Tone;
  split: boolean;
  label: string;
  className?: string;
}) {
  const tone: Tone = split ? "bad" : rightTone !== "idle" && rightTone !== "ok" ? rightTone : leftTone;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "relative flex h-8 shrink-0 items-center justify-center rounded-md border px-2",
        split ? "gap-0 border-border bg-surface-2 text-foreground" : TONE_CLASS[tone],
        className,
      )}
    >
      {split ? (
        <>
          <span className={cn("flex items-center pr-1.5", TONE_TEXT[leftTone])}>{left}</span>
          <span className="h-4 w-px bg-border" />
          <span className={cn("flex items-center pl-1.5", TONE_TEXT[rightTone])}>{right}</span>
        </>
      ) : (
        <span className="flex items-center">{rightTone !== "idle" && rightTone !== "ok" ? right : left}</span>
      )}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* System integration + security alerts                                */
/* ------------------------------------------------------------------ */

const unavailable = (id: string, label: string): ServiceCheck => ({
  id, label, state: "degraded", detail: "Status unavailable. Retrying automatically.", at: new Date().toISOString(),
});

/** One observer for the desktop header, mobile sheet and Settings dashboard. */
export function SystemIntegrationProvider({ children }: { children: ReactNode }) {
  const { state, currentStore } = usePos();
  const { user, authUserId, isAdmin } = useAuth();
  const { cards } = useSettingsNav();
  const canOpenSystem = cards.some(card => card.id === "system");
  const session = useSyncExternalStore(subscribeCentralAuthSession, hasCentralAuthSession, () => false);
  const readAlerts = isAdmin && session && cards.some(card => card.id === "security-alerts");
  const { member: memberDomain, redeem: redeemDomain } = releasePublicHosts({
    member: state.settings.integrations.memberDomain,
    redeem: state.settings.integrations.redeemDomain,
  });
  const { flags: { member, redeem }, ready } = usePublicFlags();
  const [project, setProject] = useState(0);
  useEffect(() => subscribeExternalClientReset(() => setProject(value => value + 1)), []);
  const scope = JSON.stringify([project, authUserId, user?.staffId, currentStore.id, readAlerts, ready, member, memberDomain, redeem, redeemDomain]);
  const [snapshot, setSnapshot] = useState<{ scope: string; services: ServiceCheck[]; sync?: ServiceCheck; alerts?: ServiceCheck; count: number | null; busy: boolean }>();
  const [watching, watch] = useState(false);
  const systemPage = useLocation().pathname === "/settings/system";
  const detailed = watching || systemPage;
  const refreshRef = useRef<() => void>(() => {});
  const refresh = useCallback(() => refreshRef.current(), []);
  useEffect(() => {
    let live = true;
    const visible = () => live && document.visibilityState !== "hidden";
    const patch = (changes: Partial<NonNullable<typeof snapshot>>) => {
      if (live) setSnapshot(previous => ({
        ...(previous?.scope === scope ? previous : { scope, services: [], count: null, busy: false }),
        ...changes,
      }));
    };
    const services = createRefreshQueue(async () => {
      if (!visible()) return;
      patch({ busy: true });
      const domains = [
        { enabled: member, url: memberDomain, label: "Member domain" },
        { enabled: redeem, url: redeemDomain, label: "Redeem domain" },
      ];
      const results = await checkServices(ready ? domains.filter(d => d.enabled) : []);
      for (const domain of domains) {
        if (ready && domain.enabled) continue;
        const id = "domain:" + domain.label;
        results.push(ready
          ? { id, label: domain.label, state: "ok", disabled: true, detail: "Switched off in settings.", at: new Date().toISOString() }
          : unavailable(id, domain.label));
      }
      patch({ services: results, busy: false });
    }, () => patch({ busy: false, services: [unavailable("services", "Service connection")] }));
    // Browser status reports the central connection alone. The normal
    // outbox worker and its delivery/error handling run independently.
    const sync = isTerminalApp() ? createRefreshQueue(async () => {
      if (visible()) patch({ sync: await checkSync() });
    }, () => patch({ sync: unavailable("sync", "POS sync queue") })) : null;
    const alertResult = (count: number | null) => patch({
      count, alerts: count === null ? unavailable("security", "Security check") : undefined,
    });
    const alerts = createRefreshQueue(async () => {
      if (readAlerts && visible()) alertResult(await countOpenFindings());
    }, () => alertResult(null));
    const checkAll = () => {
      if (!visible()) return;
      void services.retry();
      void sync?.retry();
      void alerts.retry();
    };
    refreshRef.current = checkAll;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    let syncTimer: ReturnType<typeof setTimeout> | undefined;
    const resume = () => {
      if (!visible() || resumeTimer !== undefined) return;
      resumeTimer = setTimeout(() => {
        resumeTimer = undefined;
        if (!visible()) return;
        void services.refresh();
        void sync?.refresh();
        void alerts.refresh();
      }, 150);
    };
    // A journal update does not need another database, websocket or domain probe.
    const queueChanged = () => {
      if (!visible() || syncTimer !== undefined) return;
      syncTimer = setTimeout(() => { syncTimer = undefined; void sync?.refresh(); }, 250);
    };
    const findingChanged = () => { if (readAlerts && visible()) void alerts.refresh(); };
    let previous = connectivity();
    const offNetwork = subscribeConnectivity(next => {
      if (previous === next) return;
      previous = next;
      resume();
    });
    const offData = subscribeDataChange(change => {
      if (change.table === "security_findings") findingChanged();
      if (change.table === "public_flags" && visible()) void loadPublicFlags(true);
    });
    const offSync = window.pos?.sync?.subscribe?.(queueChanged);
    const offDatabase = window.pos?.database?.subscribe?.(queueChanged);
    if (sync) window.addEventListener("pos:browser-outbox-changed", queueChanged);
    window.addEventListener(SECURITY_FINDINGS_CHANGED, findingChanged);
    window.addEventListener("online", resume);
    window.addEventListener("offline", resume);
    window.addEventListener(APP_RESUME_EVENT, resume);
    document.addEventListener("visibilitychange", resume);
    checkAll();
    return () => {
      live = false;
      refreshRef.current = () => {};
      services.stop(); sync?.stop(); alerts.stop();
      clearTimeout(resumeTimer); clearTimeout(syncTimer);
      offNetwork(); offData(); offSync?.(); offDatabase?.();
      window.removeEventListener("pos:browser-outbox-changed", queueChanged);
      window.removeEventListener(SECURITY_FINDINGS_CHANGED, findingChanged);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
      window.removeEventListener(APP_RESUME_EVENT, resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [scope, member, memberDomain, redeem, redeemDomain, ready, readAlerts]);

  useEffect(() => {
    if (detailed) refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      if (detailed || !ready) void loadPublicFlags(true);
      refresh();
    }, detailed ? 20_000 : 90_000);
    return () => window.clearInterval(timer);
  }, [detailed, refresh, ready]);

  const value = useMemo(() => {
    const active = snapshot?.scope === scope ? snapshot : undefined;
    const checks = [...(active?.services ?? [])];
    if (active?.sync) checks.push(active.sync);
    if (readAlerts && active?.alerts) checks.push(active.alerts);
    if (active?.busy && !active.services.length && active.sync) {
      checks.unshift({ id: "checking", label: "Services", state: "checking", detail: "Checking connections…", at: "" });
    }
    return { checks, busy: active?.busy ?? true, alertCount: readAlerts ? active?.count ?? null : null, canOpenSystem, refresh, watch };
  }, [scope, snapshot, readAlerts, canOpenSystem, refresh]);
  return <IntegrationContext.Provider value={value}>{children}</IntegrationContext.Provider>;
}

function serviceLabel(check: ServiceCheck) {
  if (check.disabled) return "Off";
  if (check.state === "checking") return "Checking";
  if (check.state === "down") return "Unavailable";
  if (check.state === "degraded") return "Check status";
  if (check.id === "sync") return "Ready";
  return "Online";
}

export function IntegrationDetails({ onNavigate }: { onNavigate: () => void }) {
  const { checks, busy, alertCount, canOpenSystem, refresh, watch } = useSystemIntegration();
  const alertsActive = (alertCount ?? 0) > 0;
  useEffect(() => {
    watch(true);
    return () => watch(false);
  }, [watch]);
  return <>
    <div className="flex items-center gap-1.5 border-b py-1 pl-3 pr-1.5">
      <Activity className="size-4 shrink-0 text-primary" />
      <h2 className="mr-auto text-sm font-semibold">System integration</h2>
      <Button aria-label="Test again" title="Test again" size="icon" className="size-8" variant="ghost" disabled={busy} onClick={refresh}>
        <RefreshCw className={cn("size-4", busy && "animate-spin")} />
      </Button>
      {canOpenSystem && <Button asChild size="icon" className="size-8" variant="ghost">
        <Link to="/settings/system" aria-label="Open settings" title="Open settings" onClick={onNavigate}>
          <Settings2 className="size-4" />
        </Link>
      </Button>}
    </div>
    <ul className="p-1.5" aria-live="polite">
      {checks.map(c => (
        <li key={c.id}>
          <StatusValue
            label={c.label}
            value={serviceLabel(c)}
            at={c.disabled ? null : c.at}
            dot={c.disabled ? "bg-muted-foreground/50" : DOT[c.state]}
            color={c.disabled || c.state === "checking" ? "text-muted-foreground" :
              c.state === "down" ? "text-destructive" : c.state === "degraded" ? "text-warning" : "text-success"}
          />
        </li>
      ))}
      {!checks.length && <li className="py-3 text-xs text-muted-foreground">Checking services…</li>}
    </ul>
    {alertsActive && (
      <div className="flex items-center gap-2 border-t bg-destructive/5 px-3 py-1.5 text-destructive">
        <ShieldAlert className="size-4" />
        <p className="text-xs font-medium">Security alerts</p>
        <Button asChild size="sm" variant="outline" className="ml-auto h-8 rounded-lg border-destructive/30 text-xs text-destructive">
          <Link to="/settings/system" search={{ tab: "security-alerts" }} onClick={onNavigate}>Check</Link>
        </Button>
      </div>
    )}
  </>;
}

export function SystemAlertsButton({ className }: { className?: string }) {
  const { checks, alertCount } = useSystemIntegration();
  const [open, setOpen] = useState(false);
  const serviceState = overallState(checks);
  const serviceTone: Tone =
    serviceState === "ok" ? "ok" : serviceState === "degraded" ? "warn" : serviceState === "down" ? "bad" : "idle";
  const alertsActive = (alertCount ?? 0) > 0;
  const split = alertsActive && (serviceTone === "warn" || serviceTone === "bad");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <span className={cn("inline-flex", className)}>
          <SplitTrigger
            split={split}
            leftTone={serviceTone}
            rightTone={alertsActive ? "bad" : "idle"}
            label={`System integration · ${STATE_LABEL[serviceState]}${alertsActive ? " · Security alerts" : ""}`}
            left={<Activity className="size-3.5" />}
            right={<ShieldAlert className="size-3.5" />}
          />
        </span>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[var(--radix-popover-content-available-height)] w-[min(18.5rem,calc(100vw-1rem))] overflow-y-auto rounded-xl p-0">
        <IntegrationDetails onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------------------------------------------ */
/* Online sync + local SQL database                                    */
/* ------------------------------------------------------------------ */

export function ConnectionStatusButton({ className }: { className?: string }) {
  const menu = useDatabaseMenu();
  return <SystemStatusBadge className={className} {...menu} />;
}
