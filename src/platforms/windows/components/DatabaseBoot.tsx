import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { isRecoveryPath } from "@/lib/recovery-route";
import { TillLoader } from "@/components/shared/TillLoader";
import { desktopStorageRoute } from "@/lib/desktop-storage-route";
import { type LocalStartupState } from "@/lib/local-startup";
import { setStartupOnlineMode } from "@/core/local-db/db-mode";
import { observeDesktopStartup, startupPresentation, type StartupActivity } from "@/lib/desktop-startup-progress";
import { toast } from "sonner";

/** Resolve storage before any page/provider starts querying the desktop bridge. */
export function NativeBoot({ children }: { children: ReactNode }) {
  const path = useLocation({ select: location => location.pathname });
  const [recoveryMounted, setRecoveryMounted] = useState(false);
  // Recovery still opens without waiting for IPC. On its first render keep
  // the server and preload client on the same side of the profile gate.
  const recovery = (path === "/database-startup" && recoveryMounted) || isRecoveryPath(path);
  const [ready, setReady] = useState(false);
  const [syncPaused, setSyncPaused] = useState(false);
  const [activity, setActivity] = useState<StartupActivity | null>(null);
  const [error, setError] = useState("");
  const [database, setDatabase] = useState<LocalStartupState | null>(null);
  useEffect(() => {
    const api = window.pos?.database;
    if (!api) { setError("The desktop database bridge is unavailable. Restart the app."); return; }
    return observeDesktopStartup(api, state => {
      setDatabase(state);
      const route = desktopStorageRoute(state);
      if (route === "local" || route === "online") toast.dismiss("pos-local-database-disconnected");
      if (route === "online") setStartupOnlineMode(true);
      if (route === "local") setStartupOnlineMode(false);
      // Use the saved cloud connection during a SQL outage. Return to SQL only
      // after its schema/bootstrap is trading-ready; leave its pending outbox intact.
      if (route !== "pending") setReady(true);
      if (!state) setError("Could not read the local database status. Open database recovery.");
    }, setActivity, window.pos?.sync, setSyncPaused);
  }, []);
  useEffect(() => {
    if (path === "/database-startup") setRecoveryMounted(true);
  }, [path]);
  if (ready || recovery) return children;
  const message = database?.state === "enabled_bootstrapping" ? "Preparing local store data…"
    : database?.state === "enabled_connecting" ? "Connecting to local SQL Server…" : "Checking the local SQL Server connection…";
  return <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4"><TillLoader compact message={error || message} startupDatabase={database} startup={startupPresentation(activity, error || message, syncPaused)} /><a className="text-sm underline" href="/database-startup">Open database recovery</a></main>;
}
