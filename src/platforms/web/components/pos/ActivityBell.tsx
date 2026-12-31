import { mergeNotificationFeed, notificationArrivals } from "@/lib/notification-feed";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { formatDateTime as posDisplayDateTime } from "@/lib/time-zone";
import { visibleActivityRows } from "@/lib/notification-visibility";
import { activeBranchId } from "@/lib/active-branch";
/** Shared, durable notification acknowledgements; business records remain unchanged. */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Bell, Check, LoaderCircle, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AnimatedList } from "@/components/ui/animated-list";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/pos-auth";
import {
  flushActivityQueue,
  isActivityLogMissing,
  listActivityEvents,
  markActivitySeen,
  mergeRemoteActivityPreferences,
  unseenEvents,
  clearAllActivityEntries,
  clearActivityEntry,
  activityAcknowledgedBy,
  activityAcknowledgementIds,
  clearedIds,
  subscribeActivityEvents,
  type ActivityEvent,
} from "@/lib/activity-events";
import { usePosOptional } from "@/lib/pos-store";
import { createTextHumanizer } from "@/lib/human-readable";
import { hasStaffSession } from "@/core/api/sync-relay";
import { localDb } from "@/core/local-db/local-db";
import { APP_RESUME_EVENT } from "@/core/activation/connection-health";
import { subscribeDesktopPinActivityWake, subscribeMobilePinActivityWake } from "@/lib/pin-approval-wake";
import { loadRoleApprovalBadge, subscribeApprovals } from "@/lib/approval-centre";
import { subscribeNamedApprovalBadge } from "@/lib/named-approval-badge";

const PIN_POLL_MS = 15_000;
const AUTHENTICATED_POLL_MS = 60_000;
const activityKey = (row: ActivityEvent) => row.id;
/** Notifications expire from the live delivery feed after one week. The
 * underlying immutable activity/audit event remains available in Reports. */
const NOTIFICATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : posDisplayDateTime(d);
};

export function ActivityBell({ compact: _compact }: { compact?: boolean }) {
  const navigate = useNavigate();
  const { user, isAdmin, isSupervisor } = useAuth();
  const pos = usePosOptional();
  const refs = useMemo(
    () => ({
      stores: pos?.stores,
      products: pos?.state.products,
      members: pos?.state.members,
      sales: pos?.state.sales,
    }),
    [pos?.stores, pos?.state.products, pos?.state.members, pos?.state.sales],
  );
  const humanizer = useMemo(() => createTextHumanizer(refs), [refs]);
  const textFormatter = useRef(humanizer);
  textFormatter.current = humanizer;
  const eventText = useCallback((value: string) => textFormatter.current(value), []);

  // Everyone polls the feed. Server and local audience filters return general
  // branch activity to supervisors and private approval notices to recipients.
  const showActivity = true;
  const allowed = true;

  const meKey = user?.staffId ?? user?.name ?? "";
  const [search, setSearch] = useState("");
  const searchQuery = useDeferredValue(search.trim().toLocaleLowerCase());
  const [cleared, setCleared] = useState<string[]>(() => clearedIds(meKey));
  const [rows, setRows] = useState<ActivityEvent[]>([]);
  const [rowsScope, setRowsScope] = useState<string | null>(null);
  const [namedApprovals, setNamedApprovals] = useState<{ scope: string; ids: string[] }>();
  const [roleApprovals, setRoleApprovals] = useState<{ scope: string; ids: string[] }>();
  const [displayLimit, setDisplayLimit] = useState(30);
  const [, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [missing, setMissing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const lastReconciled = useRef(0);
  const initialReadThrough = useRef("");
  const branchId = activeBranchId(pos?.currentStore?.id);
  const preferenceScope = `${meKey}:${branchId ?? ""}`;
  const preferenceScopeRef = useRef(preferenceScope);
  preferenceScopeRef.current = preferenceScope;
  // Reuse the queue channel. A wake carries no authority and a previous
  // operator's or branch's response cannot repopulate the bell.
  const roleBadge = Boolean((isAdmin || isSupervisor) && user?.staffId &&
    user.permissions?.["page:approvals"] !== false);
  useEffect(() => {
    setRoleApprovals(undefined);
    if (!roleBadge) return;
    let stopped = false;
    // Poll without any branch subscription until the first verified response.
    // This also covers a background tab or an offline start.
    let subscribed = "";
    let off: () => void;
    const refreshBadge = async () => {
      if (stopped || document.visibilityState === "hidden" || navigator.onLine === false) return;
      const result = await loadRoleApprovalBadge(branchId).catch(() => null);
      if (stopped || preferenceScopeRef.current !== preferenceScope) return;
      const current = result?.staffId === meKey ? result : null;
      setRoleApprovals({ scope: preferenceScope, ids: current?.ids ?? [] });
      const next = current?.allBranches ? "*" : current?.branchId || "";
      if (next === subscribed) return;
      subscribed = next;
      off();
      off = subscribeApprovals(refreshBadge, {
        branchId: current?.branchId || null, allBranches: current?.allBranches === true,
      });
    };
    off = subscribeApprovals(refreshBadge, { branchId: null, refreshOnMount: true });
    return () => { stopped = true; off(); };
  }, [roleBadge, meKey, branchId, preferenceScope]);
  const [preferenceBusy, setPreferenceBusy] = useState<Set<string>>(() => new Set());
  const preferenceBusyRef = useRef(new Set<string>());
  const announcedIdsRef = useRef(new Set<string>());
  const activityInitializedRef = useRef(false);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const refreshPending = useRef<boolean | null>(null);
  const refreshGeneration = useRef(0);
  const mounted = useRef(false);
  const refreshLatest = useRef<(drainQueue?: boolean) => Promise<void>>(async () => undefined);

  const updatePreference = useCallback(
    async (ids: string[], action: () => Promise<boolean>, failure: string) => {
      const keys = ids.map(id => `${preferenceScope}:${id}`);
      if (!ids.length || keys.some(key => preferenceBusyRef.current.has(key))) return false;
      // Only the current displayed batch is hidden. New arrivals remain visible.
      keys.forEach(key => preferenceBusyRef.current.add(key));
      setPreferenceBusy(new Set(preferenceBusyRef.current));
      ids.forEach(id => toast.dismiss(`activity-${id}`));
      try {
        const saved = await action();
        if (!mounted.current || preferenceScopeRef.current !== preferenceScope) return saved;
        if (!saved) {
          toast.error(failure);
        } else {
          setRows(current => current.map(row => ids.includes(row.id)
            ? { ...row, clearedBy: [...new Set([...row.clearedBy, meKey])] }
            : row));
        }
        return saved;
      } catch {
        if (mounted.current && preferenceScopeRef.current === preferenceScope) toast.error(failure);
        return false;
      } finally {
        keys.forEach(key => preferenceBusyRef.current.delete(key));
        // Removing the temporary overlay restores failures; successful records
        // stay cleared through the existing durable acknowledgement pipeline.
        if (mounted.current) setPreferenceBusy(new Set(preferenceBusyRef.current));
      }
    },
    [meKey, preferenceScope],
  );

  const openActivity = useCallback(
    async (row: ActivityEvent) => {
      const configured = typeof row.meta["route"] === "string" ? row.meta["route"] : "";
      const route =
        configured ||
        (row.entityType === "authorization_request"
          ? "/approvals"
          : row.entityType === "stock_request" && row.entityId
            ? `/requests/${row.entityId}`
            : row.entityType === "stock_transfer" && row.entityId
              ? `/transfers/${row.entityId}`
              : row.entityType === "sale" || row.type.startsWith("sale_")
                ? "/receipts"
                : row.type.startsWith("shift_")
                  ? "/shifts"
                  : "/alerts");
      if (!route) return;
      const saved = await updatePreference([row.id], () => clearActivityEntry(meKey, row.id),
        "Could not clear notification. Check the connection and try again.");
      if (!saved || !mounted.current || preferenceScopeRef.current !== preferenceScope) {
        return;
      }
      setRows((current) => current.filter((item) => item.id !== row.id));
      toast.dismiss(`activity-${row.id}`);
      setOpen(false);
      void navigate({ to: route });
    },
    [meKey, navigate, updatePreference, preferenceScope],
  );

  const refresh = useCallback(async (drainQueue = true) => {
    if (!showActivity || !meKey || !mounted.current) return;
    if (refreshInFlight.current) {
      refreshPending.current = drainQueue || refreshPending.current === true;
      return refreshInFlight.current;
    }
    const generation = refreshGeneration.current;
    setRefreshing(true);
    setLoadError("");
    const run = (async () => {
      if (drainQueue) void flushActivityQueue().catch(() => undefined);
      const retentionFrom = new Date(Date.now() - NOTIFICATION_RETENTION_MS).toISOString();
      const reconcile = !activityInitializedRef.current || Date.now() - lastReconciled.current >= 300_000;
      const previous = rowsRef.current;
      const from = reconcile ? retentionFrom : previous[0]?.createdAt ?? retentionFrom;
      const to = new Date().toISOString();
      const incoming: ActivityEvent[] = [];
      // Reuse the authenticated/audience-filtered endpoint. Only a full first
      // snapshot or reconciliation rereads history; change hints fetch new rows.
      for (let offset = 0; ; offset += 200) {
        const batch = await listActivityEvents({
          limit: 200, offset, storeId: branchId ?? undefined,
          from, to, sortDirection: reconcile ? "desc" : "asc",
        }, { requireSuccess: true });
        if (generation !== refreshGeneration.current) return;
        incoming.push(...batch);
        if (reconcile || batch.length < 200) break;
      }
      const list = reconcile ? incoming : mergeNotificationFeed(previous, incoming, retentionFrom);
      if (reconcile) lastReconciled.current = Date.now();
      if (generation !== refreshGeneration.current) return;
      if (isActivityLogMissing()) {
        setMissing(true);
        return;
      }
      setRows((current) => (JSON.stringify(current) === JSON.stringify(list) ? current : list));
      setRowsScope(preferenceScope);
      mergeRemoteActivityPreferences(meKey, list);
      const hidden = new Set(clearedIds(meKey));
      const fresh = unseenEvents(list, meKey).filter(
        (row) => !hidden.has(row.id) && !activityAcknowledgedBy(row,meKey),
      );
      setUnread(fresh.length);
      const newlyArrived = activityInitializedRef.current
        ? notificationArrivals(list, announcedIdsRef.current, initialReadThrough.current).filter(
            (row) => !hidden.has(row.id) && !activityAcknowledgedBy(row,meKey),
          )
        : [];
      if (!activityInitializedRef.current) initialReadThrough.current = to;
      for (const row of list) announcedIdsRef.current.add(row.id);
      activityInitializedRef.current = true;
      // At most four compact cards are introduced at once. Sonner stacks them
      // at the right edge and animates both entry and dismissal.
      for (const row of newlyArrived.slice(0, 4).reverse()) {
        const show =
          row.severity === "critical"
            ? toast.error
            : row.severity === "warning"
              ? toast.warning
              : toast.info;
        show(eventText(row.title), {
          id: `activity-${row.id}`,
          description: row.message ? eventText(row.message) : undefined,
          closeButton: false,
          onDismiss: () => {
            if (!mounted.current || generation !== refreshGeneration.current || clearedIds(meKey).includes(row.id)) return;
            void updatePreference(
              [row.id],
              () => clearActivityEntry(meKey, row.id),
              "Could not clear notification. Your notification remains available in the bell.",
            );
          },
          duration: 4_000,
          position: "top-right",
          className: "activity-notification-toast",
          classNames: {
            title: "text-xs font-medium",
            description: "line-clamp-2 text-[11px] leading-4",
          },
        });
      }
    })();
    refreshInFlight.current = run;
    try {
      await run;
    } catch {
      if (mounted.current && generation === refreshGeneration.current)
        setLoadError("Notifications could not be loaded. Check the connection and try again.");
    } finally {
      if (mounted.current && generation === refreshGeneration.current) setRefreshing(false);
      refreshInFlight.current = null;
      const pending = refreshPending.current;
      refreshPending.current = null;
      if (pending !== null && mounted.current) {
        queueMicrotask(() => {
          void refreshLatest.current(pending).catch(() => undefined);
        });
      }
    }
  }, [branchId, eventText, meKey, showActivity, updatePreference, preferenceScope]);
  refreshLatest.current = refresh;

  useEffect(() => {
    if (!meKey) return;
    return subscribeNamedApprovalBadge(ids => setNamedApprovals({ scope: preferenceScope, ids }));
  }, [meKey, preferenceScope]);

  useEffect(() => {
    if (!showActivity || !meKey) return;
    const generation = refreshGeneration.current;
    mounted.current = true;
    setRows([]);
    setRowsScope(null);
    rowsRef.current = [];
    setLoadError("");
    setSearch("");
    lastReconciled.current = 0;
    initialReadThrough.current = "";
    announcedIdsRef.current.clear();
    activityInitializedRef.current = false;
    const onCleared = () =>
      setCleared((current) => {
        const next = clearedIds(meKey);
        return JSON.stringify(current) === JSON.stringify(next) ? current : next;
      });
    onCleared();
    const tick = (drainQueue = true) => {
      if (document.visibilityState !== "hidden") void refresh(drainQueue).catch(() => undefined);
    };
    let eventTimer: ReturnType<typeof setTimeout> | undefined;
    let scheduledDrain = false;
    const scheduleRead = (drainQueue: boolean) => {
      scheduledDrain ||= drainQueue;
      if (eventTimer !== undefined) return;
      eventTimer = setTimeout(() => {
        eventTimer = undefined;
        const drain = scheduledDrain;
        scheduledDrain = false;
        tick(drain);
      }, 150);
    };
    const schedule = () => scheduleRead(true);
    tick();
    const off = subscribeActivityEvents(schedule, branchId);
    const nativeWake = localDb()?.sync?.refreshApprovalActivity;
    const offPin = branchId
      ? (nativeWake
          ? subscribeDesktopPinActivityWake(branchId, () => { void nativeWake().catch(() => undefined); })
          : subscribeMobilePinActivityWake(branchId, () => scheduleRead(false)))
      : undefined;
    const t = setInterval(() => {
      // Stop polling a database that has no activity log.
      if (isActivityLogMissing()) {
        clearInterval(t);
        return;
      }
      tick();
    }, localDb()?.onBusinessChanged || hasStaffSession() ? AUTHENTICATED_POLL_MS : PIN_POLL_MS);
    const resumeEvents = ["focus", "online", APP_RESUME_EVENT];
    document.addEventListener("visibilitychange", schedule);
    for (const event of resumeEvents) window.addEventListener(event, schedule);
    window.addEventListener("pos:activity-cleared-changed", onCleared);
    window.addEventListener("storage", onCleared);
    return () => {
      refreshGeneration.current = generation + 1;
      mounted.current = false;
      if (eventTimer !== undefined) clearTimeout(eventTimer);
      off();
      offPin?.();
      clearInterval(t);
      document.removeEventListener("visibilitychange", schedule);
      for (const event of resumeEvents) window.removeEventListener(event, schedule);
      window.removeEventListener("pos:activity-cleared-changed", onCleared);
      window.removeEventListener("storage", onCleared);
    };
  }, [branchId, showActivity, refresh, meKey]);

  const visibleRows = useMemo(
    () => rowsScope === preferenceScope ? visibleActivityRows(rows, cleared, preferenceBusy, preferenceScope, activityAcknowledgementIds(meKey)) : [],
    [rows, rowsScope, cleared, preferenceBusy, preferenceScope, meKey],
  );
  const searchIndex = useMemo(() => visibleRows.map(row => ({
    row,
    text: [humanizer(row.title), humanizer(row.message), row.actorName,
      pos?.stores.find(store => store.id === row.storeId)?.name,
      row.meta["ticket_reference"], row.meta["reference"]].filter(Boolean).join(" ").toLocaleLowerCase(),
  })), [visibleRows, humanizer, pos?.stores]);
  const matchingRows = useMemo(() => searchIndex.filter(item => !searchQuery || item.text.includes(searchQuery)).map(item => item.row), [searchIndex, searchQuery]);
  const displayedRows = useMemo(() => matchingRows.slice(0, displayLimit), [matchingRows, displayLimit]);
  const unseen = unseenEvents(visibleRows, meKey);
  const unseenApprovalIds = new Set(unseen.filter(row => row.type === "approval_requested" &&
    row.entityType === "authorization_request").map(row => row.entityId));
  const assignedApprovals = [...new Set([
    ...(namedApprovals?.scope === preferenceScope ? namedApprovals.ids : []),
    ...(roleBadge && roleApprovals?.scope === preferenceScope ? roleApprovals.ids : []),
  ])];
  const badge = unseen.length + assignedApprovals.filter(id => !unseenApprovalIds.has(id)).length;
  const saving = [...preferenceBusy].some(key => key.startsWith(`${preferenceScope}:`));

  if (!allowed) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) {
          setDisplayLimit(30);
          if (!refreshInFlight.current) void refresh();
          markActivitySeen(rows[0]?.createdAt ?? new Date().toISOString(), meKey);
          setUnread(0);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={badge ? `Notifications: ${badge} new` : "Notifications"}
          className={cn(
            "relative shrink-0 rounded-full border border-primary/15 bg-primary/5 text-primary shadow-none hover:bg-primary/10",
          )}
        >
          <Bell className="size-4" />
          {badge > 0 && (
            <span className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-primary text-[9px] font-semibold text-primary-foreground">
              {badge > 9 ? "9+" : badge}
            </span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={true} overlayClassName="backdrop-blur-sm bg-black/20" aria-describedby={undefined} className="notification-panel flex max-w-lg translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:p-0">
        <div className="border-b border-border/60 px-4 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-base"><Bell className="size-4 text-primary" /> Notifications</DialogTitle>
        </div>
        {assignedApprovals.length > 0 && (
          <Button type="button" variant="ghost" className="mx-3 mt-2 justify-start text-sm" onClick={() => {
            setOpen(false);
            void navigate({ to: "/approvals" });
          }}>
            Approvals awaiting your decision ({assignedApprovals.length >= 10 ? "9+" : assignedApprovals.length})
          </Button>
        )}
        <div className="relative mx-3 mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Search notifications" placeholder="Search message, person, branch or bill…" value={search}
            onChange={event => { setSearch(event.target.value); setDisplayLimit(30); }} className="h-11 rounded-lg pl-9 text-sm" />
        </div>

        {refreshing && rowsScope === preferenceScope && <p role="status" className="px-4 pt-3 text-xs text-muted-foreground">Checking for new notifications…</p>}
        {loadError && <div role="alert" className="px-4 pt-3 text-xs text-destructive">{loadError}<Button size="sm" variant="ghost" disabled={refreshing} onClick={() => void refresh()}>Try again</Button></div>}
        {saving && <p role="status" className="px-4 pt-3 text-xs text-muted-foreground">Saving changes…</p>}
        <div className="min-h-0 max-h-[65dvh] flex-1 overflow-y-auto overscroll-contain p-3">
          {showActivity && matchingRows.length > 0 && (
            <div className="flex items-center justify-between border-b border-border/60 px-3 py-1.5">
              <span className="text-[10px] font-medium text-muted-foreground">
                {searchQuery ? `${matchingRows.length} matching notifications` : "Active notifications"}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-9 px-3 text-xs"
                onClick={() => void updatePreference(
                  matchingRows.map(row => row.id),
                  () => clearAllActivityEntries(meKey, matchingRows.map(row => row.id)),
                  "Some notifications could not be cleared. They have been restored; please try again.",
                )}
              >
                {searchQuery ? "Clear results" : "Clear all"}
              </Button>
            </div>
          )}
          {!showActivity ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              The branch activity feed is for supervisors.
            </p>
          ) : missing ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              The activity log needs a database update. Follow
              <span className="font-medium"> docs/database-upgrade.md</span> for an existing
              database.
            </p>
          ) : (
            <AnimatedList
              items={displayedRows}
              getKey={activityKey}
              empty={
                !saving && !loadError && rowsScope !== preferenceScope ?
                <LoadingSkeleton label="Loading notifications…" rows={3} /> :
                <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                  {saving ? "Notifications cleared from this view. Saving…" : loadError ? "Notifications are temporarily unavailable." : searchQuery ? "No notifications match your search." : "You’re all caught up."}
                </p>
              }
              renderItem={(r) => (
                <div
                  className={cn(
                    "activity-notification-row mb-2 rounded-xl border border-border/60 bg-muted/20 px-3 py-3 last:mb-0",
                    (typeof r.meta["route"] === "string" ||
                      r.entityType === "authorization_request" ||
                      r.entityType === "stock_request" ||
                      r.entityType === "stock_transfer") &&
                      "cursor-pointer hover:bg-muted/60",
                  )}
                  role="button"
                  tabIndex={0}
                  onClick={() => void openActivity(r)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      void openActivity(r);
                    }
                  }}
                >
                  <div className="flex items-start gap-2">
                    <p className="min-w-0 text-xs font-medium">{eventText(r.title)}</p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="ml-auto h-9 touch-manipulation gap-1 px-2 text-xs text-muted-foreground"
                      disabled={preferenceBusy.has(`${preferenceScope}:${r.id}`)}
                      aria-busy={preferenceBusy.has(`${preferenceScope}:${r.id}`)}
                      onClick={(event) => {
                        event.stopPropagation();
                        void updatePreference(
                          [r.id],
                          () => clearActivityEntry(meKey, r.id),
                          "Could not clear notification. Check the connection and try again.",
                        );
                      }}
                    >
                      {preferenceBusy.has(`${preferenceScope}:${r.id}`) ? (
                        <LoaderCircle className="size-3 animate-spin" />
                      ) : (
                        <Check className="size-3" />
                      )}
                      {preferenceBusy.has(`${preferenceScope}:${r.id}`) ? "Saving…" : "Clear"}
                    </Button>
                  </div>
                  {r.message && (
                    <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
                      {eventText(r.message)}
                    </p>
                  )}
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    {when(r.createdAt)}
                    {r.actorName ? ` · ${r.actorName}` : ""}
                    {r.storeId
                      ? ` · ${pos?.stores.find((store) => store.id === r.storeId)?.name ?? "Unknown branch"}`
                      : ""}
                    {r.whatsappStatus === "sent" ? " · WhatsApp sent" : ""}
                  </p>
                </div>
              )}
            />
          )}
          {displayedRows.length < matchingRows.length && <Button type="button" variant="outline" className="mt-2 w-full"
            onClick={() => setDisplayLimit(value => value + 30)}>
            Show more ({displayedRows.length} of {matchingRows.length})
          </Button>}
        </div>
        <p className="border-t border-border/60 px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
          Clear hides an alert only for you. The activity event and its approval record remain saved.
        </p>
      </DialogContent>
    </Dialog>
  );
}
