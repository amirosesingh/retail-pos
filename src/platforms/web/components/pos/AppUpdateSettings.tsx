import { displayReleaseVersion } from "@/lib/release-version";
import { toast } from "sonner";
import { copyText } from "@/platform-config/clipboard";
import { IosOtaSettings } from "@/platform-config/ios-ota";
import { formatDate as posDisplayDate, formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { MinimalUpdatePanel } from "./MinimalUpdatePanel";
import {
  CheckCircle2,
  ClipboardCopy,
  DownloadCloud,
  Globe,
  Loader2,
  Monitor,
  PlugZap,
  RefreshCw,
  Smartphone,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { APP_VERSION, canDownloadUpdate, useAppUpdates, updateBridge } from "@/lib/app-updates";
import { useAndroidUpdates } from "@/platforms/mobile/android-updates";
import { isAndroid, isIOS, isNative } from "@/platform-config/platform";
import { MANIFEST_URL } from "@/lib/update-manifest";


/* ── One UI style tiles ──────────────────────────────────────────────── */

export function TileGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      {title && (
        <h3 className="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
        </h3>
      )}
      <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
        {children}
      </div>
    </section>
  );
}

export function TileRow({
  label,
  value,
  hint,
  icon,
  children,
}: {
  label: string;
  value?: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-[56px] items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50">
      {icon && <span className="shrink-0 text-primary">{icon}</span>}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{label}</p>
        {hint && <p className="mt-0.5 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{hint}</p>}
        {children}
      </div>
      {value !== undefined && (
        <div className="shrink-0 text-right text-sm text-muted-foreground">{value}</div>
      )}
    </div>
  );
}

/* ── Update centre ───────────────────────────────────────────────────── */

const LABELS: Record<string, string> = {
  idle: "Not checked yet",
  checking: "Checking for updates…",
  available: "A newer version is available",
  current: "You are on the latest version",
  downloading: "Downloading update…",
  ready: "Update ready — restart to install",
  error: "Update needs attention",
  unavailable: "This build installs updates from the web server",
};

/**
 * One update card for every platform. All three shells read the same
 * self-hosted manifest; only the install action differs.
 */
export function AppUpdateSettings() {
  const [platform, setPlatform] = useState<"web" | "android" | "ios" | "windows">("web");

  useEffect(() => {
    setPlatform(isIOS() ? "ios" : isNative() && isAndroid() ? "android" : "web");
  }, []);

  if (platform === "ios") return <IosOtaSettings />;
  if (platform === "android") return <AndroidUpdateCard />;
  return <DesktopUpdateCard />;
}

/** Plain words for the point where an update gave up. */
const STAGE_LABELS: Record<string, string> = {
  check: "Could not reach the update folder",
  download: "The download did not finish",
  verify: "The downloaded file failed its safety check",
  install: "The installer could not start",
};

function DesktopUpdateCard() {
  const updates = useAppUpdates();
  const {
    state,
    supported,
    check,
    download,
    lastChecked,
    manifestChecking,
    manifestVersion,
    manifestNewer,
    releaseNotes,
    downloadUrl,
    diagnose,
    diagnosing,
    diagnosis,
    failureReport,
    installing,
    installError,
  } = updates;

  const [copied, setCopied] = useState(false);
  const [history, setHistory] = useState<Awaited<ReturnType<NonNullable<NonNullable<ReturnType<typeof updateBridge>>["updateHistory"]>>> | null>(null);
  useEffect(() => {
    if (!supported) return;
    let active = true;
    const read = updateBridge()?.updateHistory;
    if (read) void read().then(result => { if (active) setHistory(result); }).catch(() => {
      if (active) setHistory({ ok: false, releases: [], error: "Release history could not be loaded." });
    });
    return () => { active = false; };
  }, [supported]);

  const version = displayReleaseVersion(state.version || APP_VERSION);
  const busy = installing || manifestChecking || state.status === "checking" || state.status === "downloading";

  const verifying = state.status === "downloading" && state.stage === "verify";
  const status = supported
    ? verifying ? "Verifying downloaded update…" : LABELS[state.status]
    : manifestChecking
      ? LABELS["checking"]
      : manifestNewer
        ? "A newer version is published"
        : manifestVersion
          ? LABELS["current"]
          : LABELS["unavailable"];

  return (
    <div className="space-y-4">
      <MinimalUpdatePanel updates={updates} />
      <details className="rounded-2xl border bg-card p-4">
        <summary className="cursor-pointer text-sm font-medium">Advanced · release history and diagnostics</summary>
        <div className="mt-4 space-y-4">
      {supported && history && <TileGroup title="Retained Windows releases">
        {!history.ok && <TileRow label="History unavailable" hint={history.error} />}
        {history.ok && history.releases.length === 0 && <TileRow label="No retained releases listed yet" />}
        {history.releases.map(release => <TileRow key={release.version} label={`v${displayReleaseVersion(release.version)}`}
          hint={[release.released ? posDisplayDate(new Date(release.released)) : "", release.notes].filter(Boolean).join(" · ")}
          value={release.version === (state.version || APP_VERSION) ? "Installed" : "Retained"} />)}
      </TileGroup>}
      <TileGroup title="Version">
        <TileRow
          icon={supported ? <Monitor className="size-4" /> : <Globe className="size-4" />}
          label="Installed version"
          hint={supported ? "Windows till" : "Browser build"}
          value={<span className="numeric font-semibold text-foreground">v{version}</span>}
        />
        <TileRow
          label="Latest published"
          hint="From the update server"
          value={
            <span className="numeric font-semibold text-foreground">
              {manifestVersion ? `v${manifestVersion}` : "—"}
            </span>
          }
        />
        <TileRow label="Update source" hint={MANIFEST_URL} />
      </TileGroup>

      <TileGroup title="Status">
        <TileRow
          icon={
            busy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : manifestNewer || state.available ? (
              <DownloadCloud className="size-4" />
            ) : (
              <CheckCircle2 className="size-4" />
            )
          }
          label={status}
          hint={lastChecked ? `Last checked ${posDisplayDateTime(lastChecked)}` : "Not checked yet"}
          value={
            state.available && state.status !== "current" ? (
              <span className="numeric text-primary">→ v{displayReleaseVersion(state.available)}</span>
            ) : undefined
          }
        />
        {state.status === "downloading" && !verifying && (
          <div className="px-4 py-3">
            <Progress value={state.percent} className="h-2" aria-label="Update download progress" />
          </div>
        )}
        {releaseNotes && (
          <TileRow label="Release notes" hint={releaseNotes} />
        )}
        {state.error && (
          <>
            <TileRow
              label={STAGE_LABELS[state.stage ?? ""] ?? "Last error"}
              hint={<span className="text-destructive">{state.error}</span>}
            />
            {(state.url || state.code || state.detail) && (
              <TileRow
                label="Details"
                hint={
                  <span className="break-all">
                    {[state.url, state.code, state.detail].filter(Boolean).join(" · ")}
                  </span>
                }
              />
            )}
          </>
        )}
        {diagnosis && (
          <TileRow
            label={diagnosis.ok ? "Connection test passed" : "Connection test failed"}
            hint={
              <span className="space-y-1">
                {diagnosis.checks.map((c) => (
                  <span key={c.url} className="block break-all">
                    {c.ok ? "OK" : "Failed"} · {c.url}
                    {c.status ? ` · HTTP ${c.status}` : ""}
                    {c.error ? ` · ${c.error}` : ""}
                  </span>
                ))}
              </span>
            }
          />
        )}
      </TileGroup>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="touch-target"
          disabled={busy}
          onClick={() => void check()}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          Check for updates now
        </Button>
        {supported && state.status === "error" && canDownloadUpdate(state) && (
          <>
            <Button
              variant="outline"
              className="touch-target"
              disabled={busy}
              onClick={() => void download()}
            >
              Retry download
            </Button>

          </>
        )}
        {supported && (
          <Button
            variant="outline"
            className="touch-target"
            disabled={diagnosing}
            onClick={() => void diagnose()}
          >
            {diagnosing ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
            Test connection
          </Button>
        )}
        {failureReport && (
          <Button
            variant="outline"
            className="touch-target"
            onClick={() => {
              void copyText(failureReport).catch(() => toast.error("Could not copy. Please try again."));
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            }}
          >
            <ClipboardCopy className="size-4" />
            {copied ? "Copied" : "Copy details"}
          </Button>
        )}
        {downloadUrl && (
          <Button
            variant={supported ? "outline" : "default"}
            asChild
            className="touch-target"
          >
            <a href={downloadUrl} target="_blank" rel="noreferrer">
              {supported ? "Download in browser" : `Download v${manifestVersion}`}
            </a>
          </Button>
        )}
      </div>
      {installing && <p role="status" className="text-sm">Saving local changes before installation. Keep the application open.</p>}
      {installError && <p role="alert" className="text-sm text-destructive">{installError}</p>}
      <p className="px-1 text-xs text-muted-foreground">
        {supported
          ? "Updates download in the background. Choose Restart and install when ready. Records saved locally can remain queued for synchronization after the update."
          : "The browser build always serves the newest files. Downloads here are for the Windows till installer."}
      </p>
        </div>
      </details>
    </div>
  );
}

/** Android till: signed APK updates from the configured server, no store involved. */
function AndroidUpdateCard() {
  const { state, available, check, install, installDownloaded } = useAndroidUpdates();

  const status = state.checking
    ? "Checking for updates…"
    : state.downloading
      ? `Downloading update… ${state.percent}%`
      : available
        ? "Update ready to install"
        : state.latest
          ? "You are on the latest version"
          : "Not checked yet";

  return (
    <div className="space-y-4">
      <section className="space-y-4 rounded-2xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="font-medium">{status}</p><p className="text-sm text-muted-foreground">Installed v{state.installed}{state.latest ? ` · Latest v${state.latest}` : ""}</p></div>
          {state.readyUri ? <Button disabled={state.downloading} onClick={() => void installDownloaded()}>Install update</Button>
            : available ? <Button disabled={state.downloading || state.checking} onClick={() => void install()}>{state.downloading ? "Downloading…" : "Download update"}</Button>
            : <Button variant="outline" disabled={state.checking || state.downloading} onClick={() => void check()}>Check for updates</Button>}
        </div>
        {state.downloading && <Progress value={state.percent} aria-label="Update download progress" />}
        {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
        {state.notes && <details><summary className="cursor-pointer text-sm">What’s new</summary><p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{state.notes}</p></details>}
        <p className="text-xs text-muted-foreground">Android will ask you to confirm installation.</p>
      </section>
      <details className="rounded-2xl border bg-card p-4"><summary className="cursor-pointer text-sm font-medium">Advanced · version and update source</summary><div className="mt-4 space-y-4">
      <TileGroup title="Version">
        <TileRow
          icon={<Smartphone className="size-4" />}
          label="Installed version"
          hint="Android till"
          value={<span className="numeric font-semibold text-foreground">v{state.installed}</span>}
        />
        <TileRow
          label="Latest published"
          hint="From the update server"
          value={
            <span className="numeric font-semibold text-foreground">
              {state.latest ? `v${state.latest}` : "—"}
            </span>
          }
        />
        <TileRow label="Update source" hint={MANIFEST_URL} />
      </TileGroup>

      <TileGroup title="Status">
        <TileRow
          icon={
            state.checking || state.downloading ? (
              <Loader2 className="size-4 animate-spin" />
            ) : available ? (
              <DownloadCloud className="size-4" />
            ) : (
              <CheckCircle2 className="size-4" />
            )
          }
          label={status}
          hint={
            state.lastChecked ? `Last checked ${posDisplayDateTime(state.lastChecked)}` : "Not checked yet"
          }
          value={
            available && state.latest ? (
              <span className="numeric text-primary">&rarr; v{state.latest}</span>
            ) : undefined
          }
        />
        {state.downloading && (
          <div className="px-4 py-3">
            <Progress value={state.percent} className="h-2" aria-label="Update download progress" />
          </div>
        )}
        {state.notes && <TileRow label="Release notes" hint={state.notes} />}
        {state.error && (
          <TileRow label="Last error" hint={<span className="text-destructive">{state.error}</span>} />
        )}
      </TileGroup>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="touch-target"
          disabled={state.checking || state.downloading}
          onClick={() => void check()}
        >
          {state.checking ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <RefreshCw className="size-4" />
          )}
          Check for updates now
        </Button>
        {available && !state.readyUri && (
          <Button className="touch-target" disabled={state.downloading} onClick={() => void install()}>
            {state.downloading ? "Downloading…" : "Download and install"}
          </Button>
        )}
        {state.readyUri && (
          <Button className="touch-target" onClick={() => void installDownloaded()}>
            Update downloaded — tap to install
          </Button>
        )}
      </div>

      <p className="px-1 text-xs text-muted-foreground">
        Updates are delivered as Android-signed APK files. The app downloads the APK from your own
        server and opens Android&rsquo;s installer — no app store needed.
      </p>
      </div></details>
    </div>
  );
}
