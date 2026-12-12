/**
 * Renderer view of the desktop auto-updater. In the browser build there is no
 * bridge, so the hook reports "unavailable" and the UI hides the card.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { APP_VERSION as GENERATED_VERSION } from "../version";
import {
  fetchManifest,
  isNewerVersion,
  resolvePlatformTarget,
  type UpdateManifest,
} from "./update-manifest";

/** Version baked in at build time — shown on web where there is no bridge. */
export const APP_VERSION: string = GENERATED_VERSION;

export type UpdateStatus =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "ready"
  | "error"
  | "unavailable";

export type UpdateStage = "check" | "download" | "verify" | "install";

export type UpdateState = {
  status: UpdateStatus;
  version: string;
  available?: string | null;
  percent: number;
  error: string | null;
  /** Where it went wrong, so the card can say more than "it failed". */
  stage?: UpdateStage | null;
  /** Raw message from the network layer, for the "Copy details" button. */
  detail?: string | null;
  code?: string | null;
  url?: string | null;
};

export function canDownloadUpdate(state: UpdateState) {
  return state.status === "available" ||
    (state.status === "error" && !!state.available && (state.stage === "download" || state.stage === "verify"));
}

export type CloseProgress = { active: boolean; purpose?: "update" | "close"; message?: string };

export type UpdateProbe = {
  ok: boolean;
  url: string;
  status?: number;
  ms?: number;
  code?: string | null;
  error?: string;
};

export type UpdateDiagnosis = {
  ok: boolean;
  version: string;
  feed: string | null;
  checks: UpdateProbe[];
};

type UpdateBridge = {
  onClosingSync?: (callback: (state: CloseProgress) => void) => () => void;
  updateHistory?: () => Promise<{ ok: boolean; error?: string; releases: Array<{ version: string; released: string; status: string; notes: string }> }>;
  onUpdateSafety?: (check: () => boolean) => () => void;
  appVersion: () => Promise<string>;
  updateStatus: () => Promise<UpdateState>;
  checkForUpdates: () => Promise<UpdateState>;
  downloadUpdate: () => Promise<UpdateState>;
  downloadAndInstallUpdate: () => Promise<{ ok: boolean; error?: string }>;
  installUpdate: () => Promise<{ ok: boolean; error?: string }>;
  diagnoseUpdates?: () => Promise<UpdateDiagnosis>;
  updateDownloadPage?: () => Promise<string | null>;
  onUpdateStatus: (cb: (s: UpdateState) => void) => () => void;
};

export const updateBridge = (): UpdateBridge | null => {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { pos?: Partial<UpdateBridge> }).pos;
  return api && typeof api.updateStatus === "function" ? (api as UpdateBridge) : null;
};


const INITIAL: UpdateState = { status: "idle", version: "", percent: 0, error: null };

export function useAppUpdates() {
  const [state, setState] = useState<UpdateState>(INITIAL);
  const [supported, setSupported] = useState(false);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [manifest, setManifest] = useState<UpdateManifest | null>(null);
  const [manifestChecking, setManifestChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);

  useEffect(() => {
    const bridge = updateBridge();
    if (!bridge) return;
    setSupported(true);
    let active = true;
    let received = false;
    const unsubscribe = bridge.onUpdateStatus((s) => {
      if (!active) return;
      received = true;
      setState(s);
      if (s.status === "current" || s.status === "ready" || s.status === "error")
        setLastChecked(new Date());
    });
    // A slow initial IPC reply must not overwrite a newer downloaded event.
    void bridge.updateStatus().then(s => {
      if (active && !received && s) setState(s);
    }).catch(error => {
      if (active && !received) setState(current => ({ ...current, status: "error", stage: "check", error: error instanceof Error ? error.message : String(error) }));
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  const check = useCallback(async () => {
    setInstallError(null);
    const bridge = updateBridge();
    const checkNative = async () => {
      if (!bridge) return;
      try {
        const next = await bridge.checkForUpdates();
        setLastChecked(new Date());
        if (next) setState(next);
      } catch (error) {
        setState(current => ({ ...current, status: "error", stage: "check", error: error instanceof Error ? error.message : String(error) }));
      }
    };
    const checking = checkNative();
    // The self-hosted manifest is read on every platform: it is the only
    // update source the web build has, and it gives the desktop card release
    // notes and a direct installer link even when the bridge stays quiet.
    setManifestChecking(true);
    try {
      const found = await fetchManifest();
      setManifest(found);
    } catch (error) {
      if (!bridge) setState(current => ({ ...current, status: "error", stage: "check", error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setManifestChecking(false);
      setLastChecked(new Date());
    }
    await checking;
  }, []);

  const runInstall = useCallback(async (downloadFirst: boolean) => {
    setInstalling(true);
    setInstallError(null);
    try {
      const bridge = updateBridge();
      if (!bridge) throw new Error("Restart and install is available in the Windows application.");
      const result = await (downloadFirst ? bridge.downloadAndInstallUpdate() : bridge.installUpdate());
      if (!result?.ok) throw new Error(result?.error || "Installation could not finish. Please retry.");
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setInstallError(message);
      toast.error("Update not installed", { description: message });
      return { ok: false, error: message };
    } finally {
      setInstalling(false);
    }
  }, []);
  const install = useCallback(() => runInstall(false), [runInstall]);

  const download = useCallback(async () => {
    setInstallError(null);
    try {
      const bridge = updateBridge();
      if (!bridge) throw new Error("Update downloads are available in the Windows application.");
      const next = await bridge.downloadUpdate();
      if (next) setState(next);
      return next;
    } catch (error) {
      setState(current => ({ ...current, status: "error", stage: "download", error: error instanceof Error ? error.message : String(error) }));
      return undefined;
    }
  }, []);

  const downloadAndInstall = useCallback(() => runInstall(true), [runInstall]);

  const [diagnosis, setDiagnosis] = useState<UpdateDiagnosis | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);

  /** One-tap connection test against the update folder. */
  const diagnose = useCallback(async () => {
    const bridge = updateBridge();
    if (!bridge?.diagnoseUpdates) return null;
    setDiagnosing(true);
    try {
      const result = await bridge.diagnoseUpdates();
      setDiagnosis(result ?? null);
      return result ?? null;
    } catch {
      setDiagnosis(null);
      return null;
    } finally {
      setDiagnosing(false);
    }
  }, []);

  const version = state.version || APP_VERSION;
  const manifestVersion = manifest?.version ?? null;
  const manifestNewer = Boolean(manifestVersion && isNewerVersion(manifestVersion, version));
  const downloadUrl = manifest && manifestNewer ? resolvePlatformTarget(manifest)?.url ?? null : null;

  /** Everything a counter would need to paste into a message to head office. */
  const failureReport = state.error
    ? [
        `Version ${version}`,
        manifestVersion ? `Published ${manifestVersion}` : null,
        state.stage ? `Stage: ${state.stage}` : null,
        state.percent ? `Progress: ${state.percent}%` : null,
        state.url ? `Address: ${state.url}` : null,
        state.code ? `Code: ${state.code}` : null,
        `Message: ${state.detail ?? state.error}`,
      ]
        .filter(Boolean)
        .join("\n")
    : null;

  return {
    state,
    installing,
    installError,
    supported,
    check,
    install,
    download,
    downloadAndInstall,
    diagnose,
    diagnosing,
    diagnosis,
    failureReport,
    lastChecked,
    manifest,
    manifestChecking,
    manifestVersion,
    manifestNewer,
    releaseNotes: manifest?.releaseNotes ?? null,
    downloadUrl,

  };
}
