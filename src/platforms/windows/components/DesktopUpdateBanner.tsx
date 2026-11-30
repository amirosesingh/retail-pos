import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { NativeUpdateOrb } from "@/components/ui/native-update-orb";
import { canDownloadUpdate, updateBridge, useAppUpdates, type CloseProgress } from "@/lib/app-updates";
import { updateRestartSafe } from "@/lib/update-safety";
import { isElectron } from "@/platform-config/platform";

export function DesktopUpdateBanner() {
  const { state, supported, install, check, download, installing, installError } = useAppUpdates();
  useEffect(() => updateBridge()?.onUpdateSafety?.(updateRestartSafe), []);
  if (!supported || !isElectron() || !["available", "downloading", "ready"].includes(state.status) && !(state.available && ["error", "checking"].includes(state.status))) return null;
  const ready = state.status === "ready";
  const failed = state.status === "error";
  const downloading = state.status === "downloading";
  const verifying = downloading && state.stage === "verify";
  const checking = state.status === "checking";
  const canDownload = canDownloadUpdate(state);
  const retry = canDownload ? "Retry download." : "Check for updates again.";
  const detail = installing ? "Preparing to install the update" :
    checking ? "Checking for updates" :
    verifying ? "Verifying downloaded update" :
    downloading ? `Downloading update · ${state.percent}%` :
    failed ? `${state.error ?? "Update failed."} ${retry}` :
    ready ? (installError ? `${installError} Retry installation.` : "Downloaded. Restart and install.") : "Update available. Download update.";
  return <NativeUpdateOrb label={`Application update ${state.available ?? ""}`} detail={detail}
    progress={downloading && !verifying ? state.percent : undefined}
    busy={checking || downloading || installing} error={failed || (ready && !!installError && !installing)} ready={ready}
    onClick={() => void (ready ? install() : canDownload ? download() : check())} />;
}

export function DesktopCloseSyncStatus() {
  const [closing, setClosing] = useState<CloseProgress>({ active: false });
  useEffect(() => updateBridge()?.onClosingSync?.(setClosing), []);
  if (!closing.active) return null;
  const updating = closing.purpose === "update";
  return <div role="status" aria-live="polite" className="fixed inset-0 z-[100] flex items-center justify-center bg-background/80 p-6">
    <div className="flex max-w-md gap-4 rounded-xl border bg-card p-6 shadow-lg">
      <LoaderCircle aria-hidden="true" className="size-5 shrink-0 text-primary motion-safe:animate-spin" />
      <div>
        <p className="font-semibold">{updating ? "Installing update" : "Preparing to close"}</p>
        <p className="mt-2 text-sm text-muted-foreground">{closing.message}</p>
        <p className="mt-2 text-xs text-muted-foreground">{updating
          ? "Keep Retail open while it prepares to restart."
          : "The application will close after its required saving checks finish."}</p>
      </div>
    </div>
  </div>;
}
