import { createContext, useContext } from "react";
import { usePos } from "@/lib/pos-store";
import { isTerminalApp } from "@/platform-config/platform";
import { useSettingsNav } from "../settings/use-settings-nav";
import type { ServiceCheck } from "@/lib/system-health";
import type { StatusTone, SystemStatus } from "@/lib/system-status";

export type MenuTone = StatusTone | "warning";

type IntegrationState = {
  checks: ServiceCheck[];
  busy: boolean;
  alertCount: number | null;
  canOpenSystem: boolean;
  refresh: () => void;
  watch: (active: boolean) => void;
};
export const IntegrationContext = createContext<IntegrationState | null>(null);
export function useSystemIntegration() {
  const value = useContext(IntegrationContext);
  if (!value) throw new Error("System integration needs the signed-in app shell.");
  return value;
}

export function useDatabaseMenu() {
  const { cards } = useSettingsNav();
  const { currentStore } = usePos();
  const { checks, refresh } = useSystemIntegration();
  return {
    canConfigure: cards.some(card => card.id === "database"),
    branchId: currentStore.id,
    browserPending: checks.find(c => c.id === "sync")?.browserPending ?? null,
    databaseCheck: checks.find(c => c.id === "database"),
    refresh,
  };
}

export function databaseMenuState(status: SystemStatus, browserPending: number | null, databaseCheck?: ServiceCheck) {
  const web = !isTerminalApp();
  const local = status.local.enabled;
  const cloud = !status.cloudConfigured ? "Not configured" : status.credentialsInvalid ? "Check credentials" :
    status.connectivity === "offline" || (web && databaseCheck?.state === "down") ? "Unavailable" :
    web && databaseCheck?.state === "degraded" ? "Unconfirmed" :
    status.connectivity !== "online" || (web && databaseCheck?.state !== "ok") ? "Checking…" : "Connected";
  const cloudTone: StatusTone = cloud === "Connected" ? "ok" : cloud === "Checking…" ? "connecting" : "error";
  if (web) return { web, local: false, pending: null, cloud, cloudTone, state: cloud, tone: cloudTone, issue: false };
  const issue = Boolean(status.failed || status.conflicts || status.lastError);
  const pending = local ? status.pendingKnown ? status.pending + status.failed : null : browserPending;
  const sending = status.activeWork?.direction === "push" ? "Uploading" : status.activeWork?.direction === "pull" ? "Downloading" : "Syncing";
  const state = issue ? "Needs attention" : status.syncing ? sending : status.queueLabel ||
    (pending == null || browserPending == null ? "Unconfirmed" : pending || browserPending ? "Waiting to upload" : "Queue clear");
  const tone: MenuTone = issue || cloudTone === "error" || (local && !status.local.connected) ? "error"
    : status.syncing ? "busy" : cloudTone === "connecting" ? "connecting" : state !== "Queue clear" ? "warning" : "ok";
  return { web, local, pending, cloud, cloudTone, state, tone, issue };
}
