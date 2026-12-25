import { effectiveDatabaseMode, subscribeDatabaseMode } from "@/core/local-db/db-mode";
import { refreshResumedQueries } from "@/lib/query-resume";
import { claimRestoredConnectionRetry } from "@/lib/restored-connection-retry";
import { IosOtaBoot, IosUpdateBanner } from "@/platform-config/ios-ota";
import { ApprovalTokenAgent } from "@/platform-config/approval-token";
import { VIEWPORT_FIT } from "@/platform-config/viewport";
import { RELEASE_CHANNEL } from "@/lib/release-channel";
import { BACKGROUND_REFRESH_EVENT } from "@/lib/background-refresh";
import { createLiveQueryRefresh } from "@/lib/live-query-refresh";
import { hasSignedInIdentity } from "@/lib/session-presence";
import { notifyError, showNotification } from "@/lib/notify";
import { subscribeDataChange, subscribeSalesChange } from "@/lib/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useLocation,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportAppReady } from "@/lib/app-health";
import { PosProvider } from "@/lib/pos-store";
import { usePosOptional } from "@/lib/pos-store";
import { PosRulesProvider } from "@/lib/pos-rules.tsx";
import { ManagerGateProvider } from "@/lib/manager-gate";
import { AuthProvider } from "@/lib/pos-auth";
import { PermissionsProvider } from "@/lib/pos-permissions";
import { Toaster } from "../components/ui/sonner";
import { PrivilegeGate } from "../platforms/windows/components/PrivilegeGate";

import { ErrorNotifier } from "@/platforms/web/components/pos/ErrorNotifier";
import { AuditTracker } from "@/platforms/web/components/pos/AuditTracker";
import { TelemetryAgent } from "@/platforms/web/components/pos/TelemetryAgent";
import { ConnectDatabaseScreen } from "@/platforms/web/components/pos/ConnectDatabaseScreen";
import { isTerminalApp } from "@/platform-config/platform";
import { FirstRunSetup } from "@/platforms/web/components/pos/FirstRunSetup";
import { LifeBuoy } from "lucide-react";
import { RECOVERY_PATH, isRecoveryPath } from "@/lib/recovery-route";
import { ThemeProvider, themeBootScript } from "../lib/theme";
import { NativeConnectionIndicator, OfflineLoginInterface, supportsOfflineLogin } from "@/platform-config/offline-interface";
import { publicConfigScript } from "../lib/public-config-script";
import { NativeBoot } from "@/platforms/mobile/components/NativeBoot";
import { NativeWindowFrame } from "@/components/shared/NativeWindowFrame";
import { zodCspBootScript } from "@/lib/csp-zod-boot";
import { AndroidPushAgent } from "@/platforms/mobile/components/AndroidPushAgent";
import { OfflineGate } from "@/platforms/mobile/components/OfflineGate";
import { OfflineGateSnapshot } from "@/components/shared/OfflineGateSnapshot";
import {
  APP_RESUME_EVENT,
  CONNECTIVITY_RESTORED_EVENT,
  connectivity,
  cloudVerdict,
  heartbeat,
  startConnectivityMonitor,
  subscribeConnectivity,
} from "@/core/activation/connection-health";
import { subscribeSyncConfig, syncConfig } from "@/lib/sync-config";
import { DesktopUpdateBanner, DesktopCloseSyncStatus } from "@/platforms/windows/components/DesktopUpdateBanner";
import { AndroidUpdateBanner } from "@/platforms/mobile/components/AndroidUpdateBanner";
import { usePublicHostLookup } from "@/lib/use-public-host-lookup";
import { PublicHostBoundary } from "@/platforms/web/components/pos/PublicHostBoundary";
import { AppShell } from "@/platforms/web/components/pos/AppShell";
import { bypassPersistentAppShell, isCustomerPublicRoute } from "@/lib/app-shell-routes";
import { useNativeBackNavigation } from "@/platforms/mobile/use-native-back";
import { hasRequiredPlatformConfig, subscribeConfigReady, type ConfigReadiness } from "@/lib/platform-config-ready";
import { hydrateConnectionProfile, isConnectionProfileHydrated, isRegistrationRestoreError, registrationRestoreMessage } from "@/lib/connection-profile";
import { EmergencyAccessLink } from "@/components/shared/EmergencyAccessLink";
import { TillLoader } from "@/components/shared/TillLoader";
import { staleAssetRecoveryScript } from "@/lib/stale-asset-recovery";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  const normalizedError = useMemo(
    () => (error instanceof Error ? error : new Error(String(error))),
    [error],
  );
  if (import.meta.env.DEV) console.error(normalizedError);
  const router = useRouter();
  const [connection, setConnection] = useState(connectivity);
  const [networkOnline, setNetworkOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => subscribeConnectivity(setConnection), []);
  useEffect(() => {
    if (!supportsOfflineLogin) return;
    void heartbeat();
    const refresh = () => {
      if (navigator.onLine === false) setNetworkOnline(false);
      void heartbeat().finally(() => setNetworkOnline(navigator.onLine !== false));
    };
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    return () => { window.removeEventListener("online", refresh); window.removeEventListener("offline", refresh); };
  }, []);
  useEffect(() => {
    if (!supportsOfflineLogin || (networkOnline && connection !== "offline")) return;
    void heartbeat();
    const timer = window.setInterval(() => { if (!document.hidden) void heartbeat(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [connection, networkOnline]);
  useEffect(() => {
    // Something on screen beats a blank window: the desktop shell must know the
    // build started, or its 60-second watchdog tears the till down.
    reportAppReady();
  }, [normalizedError]);

  const retryConnection = useCallback(() => { void router.invalidate(); reset(); }, [router, reset]);
  const notConfigured = normalizedError.name === "SupabaseConfigError";
  const offlineRecovery = supportsOfflineLogin && !notConfigured &&
    (!networkOnline || (connection === "offline" && cloudVerdict() === "unreachable"));
  const wasOffline = useRef(false);
  useEffect(() => {
    if (offlineRecovery) wasOffline.current = true;
    else if (wasOffline.current && connection === "online") {
      wasOffline.current = false;
      retryConnection();
    }
  }, [connection, offlineRecovery, retryConnection]);

  // A native app retains its packaged sign-in UI when connectivity fails.
  // Approval codes can be unlocked here without restoring an online session.
  if (offlineRecovery) return <OfflineLoginInterface recovery />;

  // Missing device configuration is step one of terminal setup, never a cue
  // to attempt activation. Reset the boundary after a successful save/probe
  // so the shared startup decision can proceed to activation or sign-in.
  if (notConfigured && isTerminalApp()) {
    return (
      <ConnectionErrorRecovery onRetry={retryConnection} />
    );
  }

  const clearAndRestart = async () => {
    try {
      window.localStorage.removeItem("pos.offline.snapshot.v1");
      window.localStorage.removeItem("pos-state-v2");
      window.sessionStorage.clear();
    } catch {
      /* nothing else we can do */
    }
    await window.pos?.clearAppCache?.().catch(() => undefined);
    window.location.reload();
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {notConfigured ? "Database not configured" : "This page didn't load"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {notConfigured
            ? "This server has not been told where the database lives. Set SUPABASE_URL and SUPABASE_ANON_KEY in the hosting variables (Cloudflare: Workers → Settings → Variables & Secrets), then reload."
            : "Something went wrong on our end. You can try refreshing or head back home."}
        </p>
        {import.meta.env.DEV && (
          <p className="mt-2 break-words text-xs text-muted-foreground/80">
            {normalizedError.message}
          </p>
        )}
        {import.meta.env.DEV && normalizedError.stack && (
          <details className="mt-3 text-left">
            <summary className="cursor-pointer text-xs text-muted-foreground">
              Technical details
            </summary>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 text-[10px] leading-snug text-muted-foreground">
              {normalizedError.stack}
            </pre>
          </details>
        )}
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              reset();
              void router.invalidate();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <button
            onClick={clearAndRestart}
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Clear local cache and restart
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
          {/* Connection repair must stay reachable from the failure screen. */}
          {/* A full load, not in-app navigation: whatever broke the app would
              otherwise break the repair screen on the way in too. */}
          {isTerminalApp() && (
            <button
              onClick={() => window.location.assign(RECOVERY_PATH)}
              className="inline-flex items-center justify-center gap-2 rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
            >
              <LifeBuoy className="size-4" aria-hidden />
              Emergency access
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content:
          `width=device-width, initial-scale=1.0, minimum-scale=0.5, maximum-scale=2.0, user-scalable=yes, viewport-fit=${VIEWPORT_FIT}`,
      },
      { title: "Retail — Register, Shifts & Inventory" },
      {
        name: "description",
        content:
          "Touch point of sale with shift open/close, inventory, central membership, cash drawer control and thermal receipt printing.",
      },
      { property: "og:title", content: "Retail" },
      {
        property: "og:description",
        content: "Point of sale with shifts, inventory, membership and receipt printing.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "icon", href: "/favicon.ico?v=retail", type: "image/x-icon" },
    ],
  }),
  shellComponent: RootShell,
  component: () => <IosOtaBoot><RootComponent /></IosOtaBoot>,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Zod's dependency chunk may initialize before the app's own Zod
            wrapper. Set its supported interpreter flag before module/preload
            scripts run, so strict CSP never sees its Function probe. */}
        <script dangerouslySetInnerHTML={{ __html: zodCspBootScript }} />
        <script dangerouslySetInnerHTML={{ __html: staleAssetRecoveryScript }} />
        <HeadContent />
        {/* The server owns this payload. In browsers and device renderers the
            same call intentionally resolves to an empty string after the
            server-emitted script has already populated window.__POS_CONFIG__.
            Suppress only this expected text difference during hydration. */}
        <script
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: publicConfigScript() }}
        />
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>
        {children}
        {RELEASE_CHANNEL === "beta" && <div className="pointer-events-none fixed bottom-0 left-0 z-[100] rounded-tr-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-black" role="note">Beta</div>}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  useNativeBackNavigation(router);
  const customerDisplay = pathname === "/display";
  const lookupHost = usePublicHostLookup(!customerDisplay && !isTerminalApp() && !isRecoveryPath(pathname));

  // One long-lived owner for connectivity on every platform. Platform-specific
  // configuration remains separate; this only owns the shared heartbeat
  // lifecycle so temporary screens can never stop it when they unmount.
  useEffect(() => {
    if (customerDisplay) return;
    let appliedHeartbeat = syncConfig().heartbeatMs;
    let stop = startConnectivityMonitor(appliedHeartbeat);
    const offConfig = subscribeSyncConfig(() => {
      const nextHeartbeat = syncConfig().heartbeatMs;
      if (nextHeartbeat === appliedHeartbeat) return;
      appliedHeartbeat = nextHeartbeat;
      stop();
      stop = startConnectivityMonitor(appliedHeartbeat);
    });
    return () => {
      offConfig();
      stop();
    };
  }, [customerDisplay]);

  // A confirmed reconnect or foreground resume wakes every data mechanism in
  // one place. The current URL stays intact while active queries and route
  // data refreshes quietly; queued mutations are allowed to continue automatically.
  useEffect(() => {
    if (customerDisplay) return;
    let refreshing = false;
    const recover = (event: Event) => {
      if (refreshing || connectivity() !== "online") return;
      refreshing = true;
      void Promise.allSettled([
        queryClient.resumePausedMutations(),
        // Foregrounding reuses fresh cached queries. A confirmed reconnect
        // still catches every active reader up after potentially missed events.
        refreshResumedQueries(queryClient, event.type === CONNECTIVITY_RESTORED_EVENT),
        import("@/lib/terminal-session").then(({ ensureTerminalSession }) =>
          ensureTerminalSession(),
        ),
      ]).finally(() => {
        refreshing = false;
      });
    };
    window.addEventListener(CONNECTIVITY_RESTORED_EVENT, recover);
    window.addEventListener(APP_RESUME_EVENT, recover);
    return () => {
      window.removeEventListener(CONNECTIVITY_RESTORED_EVENT, recover);
      window.removeEventListener(APP_RESUME_EVENT, recover);
    };
  }, [queryClient, customerDisplay]);

  // A SQL outage/recovery changes the source for every page, including cached
  // reports. Retire old reads, then invalidate; pending mutations stay intact.
  useEffect(() => {
    if (customerDisplay) return;
    let previous = effectiveDatabaseMode();
    let generation = 0;
    const off = subscribeDatabaseMode(() => {
      const next = effectiveDatabaseMode();
      if (next === previous) return;
      previous = next;
      const request = ++generation;
      void queryClient.cancelQueries().then(() => {
        if (request === generation) return queryClient.invalidateQueries({ refetchType: "active" });
      }).catch(cause => notifyError(cause, "Switching the database connection"));
    });
    return () => { generation++; off(); };
  }, [queryClient, customerDisplay]);

  // Coalesce a committed sync page into one active-query refresh.
  useEffect(() => {
    if (customerDisplay) return;
    const refresh = createLiveQueryRefresh(queryClient, {
      canRefresh: () => document.visibilityState !== "hidden" && hasSignedInIdentity(),
      online: () => navigator.onLine,
      onError: cause => notifyError(cause, "Refreshing live data"),
    });
    const off = subscribeDataChange(change => refresh.change(change));
    const offSales = subscribeSalesChange(change => refresh.salesChange(change));
    const resume = () => refresh.resume();
    const reconnect = () => refresh.resume(true);
    const requested = () => refresh.reconcile(true);
    for (const event of ["focus", "online", APP_RESUME_EVENT]) window.addEventListener(event, resume);
    window.addEventListener(CONNECTIVITY_RESTORED_EVENT, reconnect);
    window.addEventListener(BACKGROUND_REFRESH_EVENT, requested);
    document.addEventListener("visibilitychange", resume);
    return () => {
      off(); offSales(); refresh.stop();
      for (const event of ["focus", "online", APP_RESUME_EVENT]) window.removeEventListener(event, resume);
      window.removeEventListener(CONNECTIVITY_RESTORED_EVENT, reconnect);
      window.removeEventListener(BACKGROUND_REFRESH_EVENT, requested);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [queryClient, customerDisplay]);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <NativeWindowFrame>
        {customerDisplay ? <Outlet /> : <>
        <NativeConnectionIndicator />
        {/* Native updates stay available before setup and sign-in on either channel. */}
        <AppUpdateNotices />
        <NativeBoot>
          <ConnectionProfileBoot>
            <TerminalConnectionSetup>
            <OfflineGate>
              <PublicHostBoundary pathname={pathname} lookup={lookupHost}>
              {(isCustomerPublicRoute(pathname) || isRecoveryPath(pathname)) ? (
                <>
                  <Outlet />
                </>
              ) : (
                <TillRuntime />
              )}
              </PublicHostBoundary>
            </OfflineGate>
            </TerminalConnectionSetup>
          </ConnectionProfileBoot>
        </NativeBoot>
        <Toaster position="top-right" closeButton={false} />
        </>}
        </NativeWindowFrame>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

/** Local configuration is decided before network gating on terminal apps only. */
function TerminalConnectionSetup({ children }: { children: ReactNode }) {
  const pathname = useLocation({ select: location => location.pathname });
  const [profile, setProfile] = useState<ConfigReadiness | null>(null);
  useEffect(() => {
    if (!isTerminalApp()) return;
    return subscribeConfigReady(setProfile);
  }, []);
  if (!isTerminalApp() || isRecoveryPath(pathname)) return children;
  if (!profile) return <TillLoader message="Checking saved terminal settings…" />;
  if (profile.state === "missing" || profile.state === "incomplete") {
    return <ConnectDatabaseScreen cloudConfigured={profile.have.supabaseKey} onRetry={() => { void heartbeat(); }} />;
  }
  return children;
}

function AppUpdateNotices() {
  return <><AndroidUpdateBanner /><DesktopUpdateBanner /><IosUpdateBanner /><DesktopCloseSyncStatus /></>;
}

/** Till-only runtime. Never mount this on customer-facing URLs. */
function TillRuntime() {
  return (
    // Single mount point for staff auth. Customer authentication has its own
    // isolated client and storage key in external-client.ts.
    <AuthProvider>
      <PermissionsProvider>
        <PosProvider>
          <OfflineGateSnapshot />
          <RulesBridge>
            <AuditTracker />
            <AndroidPushAgent />
            <ApprovalTokenAgent />
            <TelemetryAgent />
            <FirstRunSetup>
              <PrivilegeGate>
                <PersistentRouteOutlet />
              </PrivilegeGate>
            </FirstRunSetup>

            <ErrorNotifier />
          </RulesBridge>
        </PosProvider>
      </PermissionsProvider>
    </AuthProvider>
  );
}

/** Only a completed local storage check may send a terminal to setup. */
function ConnectionErrorRecovery({ onRetry }: { onRetry: () => void }) {
  const [status, setStatus] = useState<ConfigReadiness | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setStatus(null);
    void hasRequiredPlatformConfig().then(result => {
      if (!current) return;
      if (claimRestoredConnectionRetry(result.ready)) {
        onRetry();
        return;
      }
      setStatus(result);
    });
    return () => { current = false; };
  }, [attempt, onRetry]);
  if (!status) return <TillLoader message="Restoring secure connection…" />;
  if (status.state === "missing" || status.state === "incomplete") {
    return <ConnectDatabaseScreen cloudConfigured={status.have.supabaseKey} onRetry={onRetry} />;
  }
  return <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center">
    <p>{status.ready ? "Your saved connection is available. Retry opening the app." : "Could not restore your saved connection. Your settings have not been removed."}</p>
    <button className="rounded-lg bg-primary px-5 py-2 text-primary-foreground" onClick={() => status.ready ? onRetry() : setAttempt(value => value + 1)}>Retry connection</button>
    <EmergencyAccessLink />
  </div>;
}

/** Do not resolve a cloud client before Electron restores its DPAPI values. */
function ConnectionProfileBoot({ children }: { children: ReactNode }) {
  const recovery = useLocation({ select: location => isRecoveryPath(location.pathname) });
  const [ready, setReady] = useState(isConnectionProfileHydrated);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [registrationIssue, setRegistrationIssue] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setRestoreFailed(false);
    setRegistrationIssue(null);
    void hydrateConnectionProfile().catch(cause => {
      const registration = isRegistrationRestoreError(cause);
      if (current) {
        if (registration) showNotification(registrationRestoreMessage(cause.registrationCode), "error");
        else notifyError(cause, "Restoring database connection");
        setRegistrationIssue(registration ? registrationRestoreMessage(cause.registrationCode) : null);
        setRestoreFailed(true);
      }
    }).then(() => {
      if (current && isConnectionProfileHydrated()) setReady(true);
    });
    return () => {
      current = false;
    };
  }, [attempt]);
  if (recovery) return children;
  if (restoreFailed) return <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center">
    <p>{registrationIssue ? `Your saved connection settings are available. ${registrationIssue}` : "Could not restore your saved connection. Your settings have not been removed."}</p>
    <button className="rounded-lg bg-primary px-5 py-2 text-primary-foreground" onClick={() => setAttempt(value => value + 1)}>{registrationIssue ? "Retry registration" : "Retry connection"}</button>
    <EmergencyAccessLink />
  </div>;
  if (!ready) return <TillLoader message="Restoring secure connection…" />;
  return children;
}

/** The shell survives every protected in-app route change. */
function PersistentRouteOutlet() {
  const pathname = useLocation({ select: (location) => location.pathname });
  if (bypassPersistentAppShell(pathname)) return <Outlet />;
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

/**
 * Rules are per-branch, so the provider needs the active store from the till.
 * Read the store optionally: during a hot reload the POS context can briefly be
 * missing, and that must degrade to "no branch yet" rather than blank the app.
 */
function RulesBridge({ children }: { children: ReactNode }) {
  const pos = usePosOptional();
  const storeId = pos?.currentStore?.id ?? "";
  return (
    <PosRulesProvider storeId={storeId}>
      <ManagerGateProvider storeId={storeId}>{children}</ManagerGateProvider>
    </PosRulesProvider>
  );
}
