import { subscribeOwnedPostgresChanges } from "./owned-postgres-subscription";
/**
 * The one place the till talks to the approvals queue.
 *
 * A live message from the database is only a notification: it tells the till
 * that a decision has arrived, never that the action is permitted. Permission
 * always comes from claiming the approval on the server, which checks the
 * owner, the ticket and that nobody has used it already. The visible-page poll
 * below is the safety net for a terminal that missed the live message.
 */
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { hasStaffSession } from "@/core/api/sync-relay";

import { claimAuthorizationRequest, listAuthorizationRequests } from "./authorization-client";
import { getPosCallerAuth } from "./pos-caller-auth";
import { heldOrderForRequest, markHeldReady } from "./held-orders";
import type { AuthorizationRequest } from "./authorization";
import type { AuthPayload } from "./authorization";
import { activeBranchId } from "./active-branch";
import { localDb } from "@/core/local-db/local-db";
import { subscribeCentralAuthSession } from "./session-presence";
import { subscribePinApprovalWake } from "./pin-approval-wake";
import { subscribeNamedApprovalWake } from "./named-approval-wake";

export const CENTRE_POLL_MS = 45_000;

export type CentreView = {
  /** requests this person may decide */
  toDecide: AuthorizationRequest[];
  /** requests this person sent that are still waiting */
  waiting: AuthorizationRequest[];
  /** decided requests this person sent that have not been used yet */
  ready: AuthorizationRequest[];
  /** everything else they sent, already decided and finished with */
  history: AuthorizationRequest[];
  me: string;
};

const empty: CentreView = { toDecide: [], waiting: [], ready: [], history: [], me: "" };

/** Split the queue into what this person is waiting for and what they must decide. */
export function splitRequests(rows: AuthorizationRequest[], meId: string): Omit<CentreView, "me"> {
  const me = meId.toLowerCase();
  const mine = rows.filter((r) => r.requestedBy.toLowerCase() === me);
  const others = rows.filter((r) => r.requestedBy.toLowerCase() !== me);
  return {
    toDecide: others.filter((r) => r.status === "pending"),
    waiting: mine.filter((r) => r.status === "pending"),
    ready: mine.filter((r) => r.status === "approved" && !r.consumedAt),
    history: mine.filter(
      (r) => r.status !== "pending" && !(r.status === "approved" && !r.consumedAt),
    ),
  };
}

export async function loadApprovalCentre(
  storeId?: string | null,
  requestId?: string,
): Promise<CentreView> {
  const auth = await getPosCallerAuth();
  const res = await listAuthorizationRequests({
    data: {
      ...auth,
      ...(storeId ? { storeId } : {}),
      allBranches: false,
      status: "all",
      ...(requestId ? { requestId } : {}),
    },
  });
  if (!res.ok || !Array.isArray(res.requests)) return empty;
  const meId = res.me?.id ?? "";
  const view = splitRequests(res.requests as AuthorizationRequest[], meId);
  // A ticket parked for a decision becomes pickable again the moment one lands.
  const readiness: Promise<unknown>[] = [];
  for (const r of [...view.ready, ...view.history]) {
    if (r.status === "pending" || r.consumedAt) continue;
    const heldId = r.heldOrderId ?? heldOrderForRequest(r.id)?.id;
    if (heldId) readiness.push(Promise.resolve(markHeldReady(heldId)).catch(() => undefined));
  }
  await Promise.all(readiness);
  return { ...view, me: meId };
}

/**
 * Turn a granted request into permission for the ticket in hand. The hash is
 * the ticket as it is right now; the server refuses if it is not the ticket
 * the approver reviewed.
 */
export async function claimApproval(id: string, snapshotHash?: string) {
  const auth = await getPosCallerAuth();
  return claimAuthorizationRequest({
    data: { ...auth, id, ...(snapshotHash ? { snapshotHash } : {}) },
  });
}

/** Reuse a granted asynchronous decision when the operator retries the exact
 * same business action. Payload matching prevents an approval for one bill or
 * transfer from authorising another. */
export async function claimMatchingApproval(input: {
  actionKey: string;
  storeId?: string | null;
  payload?: AuthPayload;
  snapshotHash?: string;
}) {
  const auth = await getPosCallerAuth();
  const listed = await listAuthorizationRequests({
    data: {
      ...auth,
      ...(input.storeId ? { storeId: input.storeId } : {}),
      allBranches: false,
      status: "all",
    },
  });
  if (!listed.ok || !Array.isArray(listed.requests)) return null;
  const expected = Object.entries(input.payload ?? {});
  const match = (listed.requests as AuthorizationRequest[]).find(
    (row) =>
      row.status === "approved" &&
      !row.consumedAt &&
      row.actionKey === input.actionKey &&
      (!input.snapshotHash || row.snapshotHash === input.snapshotHash) &&
      expected.every(([key, value]) => row.payload[key] === value),
  );
  if (!match) return null;
  const claimed = await claimAuthorizationRequest({
    data: {
      ...auth,
      id: match.id,
      ...(input.snapshotHash ? { snapshotHash: input.snapshotHash } : {}),
    },
  });
  return claimed.ok && claimed.status === "approved" ? claimed : null;
}

/** The server returns only IDs of live, routed requests the current operator can review. */
export async function loadRoleApprovalBadge(storeId: string | null | undefined) {
  const result = await listAuthorizationRequests({
    data: { ...(await getPosCallerAuth()), storeId: storeId || undefined,
      status: "pending", allBranches: false, badgeOnly: true },
  });
  if (!result.ok || !result.me || !result.badgeOnly) return null;
  // An empty array may be omitted on the wire. Keep the verified wake scope.
  const ids = Array.isArray(result.badgeIds) ? result.badgeIds : [];
  return { ids, staffId: result.me.id, allBranches: result.me.canAccessAllBranches,
    branchId: result.me.branchId };
}

/**
 * Live delivery of decisions and new requests. Falls back silently when the
 * database has no realtime — the poll still reconciles.
 */
export function subscribeApprovals(onChange: () => void | Promise<void>, {
  allBranches = false, branchId = activeBranchId(), namedWakeProject, refreshOnMount = false,
}: { allBranches?: boolean; branchId?: string | null; namedWakeProject?: string; refreshOnMount?: boolean } = {}): () => void {
  const cleanups: Array<() => void> = [];
  let stopped = false;
  let live = false;
  let namedLive = false;
  let lastRead = Date.now();
  const visible = () => document.visibilityState !== "hidden" && (Boolean(localDb()) || navigator.onLine);
  let running = false;
  let dirty = false;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    scheduled = undefined;
    if (stopped || running || !visible()) return;
    running = true;
    dirty = false;
    try {
      await onChange();
      lastRead = Date.now();
    } catch {
      // A failed background read must not become an unhandled rejection.
    } finally {
      running = false;
      if (dirty && !stopped && visible()) scheduled = setTimeout(() => void refresh(), 100);
    }
  };
  const changed = () => {
    if (stopped) return;
    dirty = true;
    if (visible() && !running && !scheduled) scheduled = setTimeout(() => void refresh(), 100);
  };
  cleanups.push(() => {
    stopped = true;
    if (scheduled) clearTimeout(scheduled);
  });
  const offLocal = localDb()?.onBusinessChanged?.((change) => {
    if (!change.tables?.length || change.tables.includes("authorization_requests")) changed();
  });
  if (offLocal) cleanups.push(offLocal);
  if (branchId && !allBranches) cleanups.push(subscribePinApprovalWake(branchId, changed));
  if (namedWakeProject) cleanups.push(subscribeNamedApprovalWake(namedWakeProject, changed, value => { namedLive = value; }));
  // Protected PIN sessions have no direct Postgres subscription. Reconcile
  // while visible so remote decisions still reach Holds without navigation.
  if (typeof window !== "undefined") {
    const timer = window.setInterval(() => {
      if (visible() && !running && Date.now() - lastRead >= (live && (!namedWakeProject || namedLive) ? 300_000 : 5_000)) changed();
    }, 5_000);
    cleanups.push(() => window.clearInterval(timer));
    window.addEventListener("focus", changed);
    window.addEventListener("online", changed);
    document.addEventListener("visibilitychange", changed);
    cleanups.push(() => {
      window.removeEventListener("focus", changed);
      window.removeEventListener("online", changed);
      document.removeEventListener("visibilitychange", changed);
    });
  }
  // PIN-only terminals use the protected relay and the visible-page
  // reconciliation poll. Without a Supabase staff JWT, a filtered Postgres
  // subscription is rejected before RLS as an "invalid column" error.
  if (branchId || allBranches) {
    let stopRealtime: (() => void) | undefined;
    const updateRealtime = () => {
      if (!hasStaffSession()) {
        stopRealtime?.();
        stopRealtime = undefined;
        live = false;
        return;
      }
      if (stopRealtime) return;
      stopRealtime = subscribeOwnedPostgresChanges(
        supabaseExternal,
        "pos-approval-centre",
        { event: "*", schema: "public", table: "authorization_requests", ...(allBranches ? {} : { filter: `store_id=eq.${branchId}` }) },
        changed,
        status => {
          const connected = status === "SUBSCRIBED";
          if (connected && !live) changed();
          live = connected;
        },
      );
    };
    cleanups.push(subscribeCentralAuthSession(updateRealtime));
    cleanups.push(() => stopRealtime?.());
    updateRealtime();
  }
  if (refreshOnMount) changed();
  return () => cleanups.forEach((cleanup) => cleanup());
}
