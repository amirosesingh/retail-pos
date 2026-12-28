import { localDb } from "@/core/local-db/local-db";
import { isConnectionError } from "@/core/local-db/db-mode";
import { createRefreshQueue, subscribeBackgroundRefresh } from "./background-refresh";
import { normalizeUuidFields } from "./uuid-fields";
import { sameRecordId } from "./sale-identity";
import { subscribeDataChange } from "./sync-engine";
/**
 * Held orders shared across routes.
 *
 * The register used to keep parked tickets in component state, so a bill
 * cancelled from the receipt vault had nowhere to land. Keeping them in one
 * small platform store lets the receipts screen push a cancelled
 * bill straight back onto the register's hold list.
 */
import { useEffect, useMemo, useState } from "react";

import { lineDiscountTotal, r2, type CartLine, type Sale } from "@/core/types/pos-types";
import { db } from "@/core/api/pos-db";
import { readBusinessValue, writeBusinessValue } from "./business-storage";
import { clearDeviceSecret, getDeviceSecret, setDeviceSecret } from "./device-secrets";

export type HeldOrder = {
  id: string;
  label: string;
  total: number;
  lines: CartLine[];
  heldAt: string;
  /** set when the entry came from a cancelled bill */
  cancelledFrom?: string;
  /** branch the ticket was parked at */
  storeId?: string;
  shiftId?: string | null;
  /** bill number reserved when the ticket was started */
  billNo?: string;
  /** who parked it */
  heldBy?: string;
  /** full ticket context so a reopened draft is identical to the parked one */
  cartDiscount?: number;
  cartDiscountType?: "amount" | "percent";
  exchangeRef?: string | null;
  memberId?: string | null;
  memberName?: string | null;
  coupon?: unknown;
  note?: string;
  /**
   * "held" is an ordinary parked ticket; "waiting" means it is parked because
   * it is waiting for a manager's decision, and "ready" means the decision has
   * arrived and the ticket can be resumed.
   */
  status?: "draft" | "held" | "waiting" | "ready" | "completed" | "cancelled";
  /** the approval request this ticket is bound to, when it is waiting */
  pendingRequestId?: string | null;
  /** fingerprint of the exact ticket reviewed by the approver */
  approvalSnapshotHash?: string | null;
};

const KEY = "pos.held.orders";
const EVENT = "pos:held-orders-changed";
const CORRECTION_RETRY_KEY = "pending-correction-holds";
const isElectronRenderer = () =>
  typeof window !== "undefined" && !!(window as unknown as { pos?: unknown }).pos;
let electronOrders: HeldOrder[] = [];
let electronReadSequence = 0;
let heldListRevision = 0;
let correctionRetryWrite = Promise.resolve();

function serializeCorrectionRetryWrite(work: () => Promise<void>): Promise<void> {
  const next = correctionRetryWrite.then(work, work);
  correctionRetryWrite = next.catch(() => undefined);
  return next;
}

const parseJson = <T>(value: unknown, fallback: T): T => {
  if (value == null) return fallback;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

export function rowToHeldOrder(row: Record<string, unknown>): HeldOrder {
  return normalizeUuidFields({
    id: String(row.id ?? ""),
    label: String(row.label ?? "Held ticket"),
    total: Number(row.total ?? 0),
    lines: parseJson<CartLine[]>(row.lines, []),
    heldAt: String(row.held_at ?? new Date().toISOString()),
    storeId: row.store_id == null ? undefined : String(row.store_id),
    shiftId: row.shift_id == null ? null : String(row.shift_id),
    heldBy: row.held_by == null ? undefined : String(row.held_by),
    billNo: row.bill_no == null ? undefined : String(row.bill_no),
    cartDiscount: Number(row.cart_discount ?? 0),
    cartDiscountType: row.cart_discount_type === "percent" ? "percent" : "amount",
    exchangeRef: row.exchange_ref == null ? null : String(row.exchange_ref),
    memberId: row.member_id == null ? null : String(row.member_id),
    memberName: row.member_name == null ? null : String(row.member_name),
    coupon: parseJson(row.coupon, null),
    note: String(row.note ?? ""),
    cancelledFrom: row.cancelled_from == null ? undefined : String(row.cancelled_from),
    status: row.status === "draft" || row.status === "completed" || row.status === "cancelled" || row.status === "waiting" || row.status === "ready" ? row.status : "held",
    pendingRequestId: row.pending_request_id == null ? null : String(row.pending_request_id),
    approvalSnapshotHash:
      row.approval_snapshot_hash == null ? null : String(row.approval_snapshot_hash),
  });
}

export function readHeldOrders(): HeldOrder[] {
  if (typeof window === "undefined") return [];
  if (isElectronRenderer()) return electronOrders;
  try {
    const raw = readBusinessValue(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? normalizeUuidFields(parsed as HeldOrder[]) : [];
  } catch {
    return [];
  }
}

// Browser storage remembers local edits, not cancellations from other sessions.
// A connected register must wait for its authorized branch read. The SQL till
// and offline fallback keep their existing sources.
function isOnlineBrowser() {
  return typeof window !== "undefined" && !isElectronRenderer() && window.navigator?.onLine === true;
}

function heldReadLostConnection(error: unknown) {
  const failure = error as { status?: number; code?: string };
  // A permission response can mention the network. Its code takes priority.
  if ([failure?.status, failure?.code].some(value => ["401", "403", "42501"].includes(String(value)))) return false;
  return isConnectionError(error);
}

/** Deep links may arrive before the Holds hook's first database read finishes. */
export async function loadHeldOrder(id: string, storeId?: string): Promise<HeldOrder | undefined> {
  if (storeId && isOnlineBrowser()) {
    let row;
    try {
      row = await db.getHeldOrder(id, storeId);
    } catch (error) {
      if (!heldReadLostConnection(error)) throw error;
      const cached = readHeldOrders().find(order => sameRecordId(order.id, id) && order.storeId === storeId);
      if (!cached || cached.status === "completed" || cached.status === "cancelled") throw error;
      return cached;
    }
    if (!row) return undefined;
    const order = rowToHeldOrder(row);
    return sameRecordId(order.id, id) && order.storeId === storeId &&
      order.status !== "completed" && order.status !== "cancelled" ? order : undefined;
  }
  const cached = readHeldOrders().find(order => sameRecordId(order.id, id));
  const order = cached ?? (await db.listHeldOrders()).map(row => rowToHeldOrder(row as Record<string, unknown>)).find(order => sameRecordId(order.id, id));
  return order && !["completed", "cancelled"].includes(order.status ?? "held") ? order : undefined;
}

function write(orders: HeldOrder[], cancelledId?: string) {
  if (typeof window === "undefined") return;
  if (isElectronRenderer()) electronOrders = orders;
  try {
    writeBusinessValue(KEY, JSON.stringify(orders));
  } catch {
    /* storage full or blocked — the in-memory event still updates the UI */
  }
  refreshHeldOrders(cancelledId);
}

export function refreshHeldOrders(cancelledId?: string) {
  heldListRevision++;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVENT, { detail: cancelledId }));
}

export function setHeldOrders(update: (current: HeldOrder[]) => HeldOrder[]) {
  write(update(readHeldOrders()));
}

export async function addHeldOrder(order: HeldOrder) {
  await persistHeldOrder(order);
  setHeldOrders((hs) => [...hs.filter((held) => held.id !== order.id), order]);
}

export async function removeHeldOrder(id: string, scope?: { storeId: string; status?: HeldOrder["status"] }) {
  const target = await db.removeHeldOrder(id, scope);
  if (scope?.status && target !== "offline") {
    // A conditional update can succeed with zero matches if another till got there first.
    const confirmed = await db.getHeldOrder(id, scope.storeId).catch(error => {
      refreshHeldOrders();
      throw error;
    });
    if (confirmed?.status !== "cancelled") {
      refreshHeldOrders();
      throw new Error("Cancellation could not be confirmed. Check the saved bills again.");
    }
  }
  write(readHeldOrders().filter(order => !sameRecordId(order.id, id)), id);
  return target;
}

/**
 * Store the parked ticket in the database (cloud, local SQL Server or the
 * on-disk outbox) and only resolve once it is safe somewhere, so the till can
 * wait before clearing the cart.
 */
export function persistHeldOrder(order: HeldOrder) {
  return db.commitHeldOrder({
    id: order.id,
    label: order.label,
    storeId: order.storeId ?? null,
    shiftId: order.shiftId ?? null,
    heldBy: order.heldBy ?? null,
    billNo: order.billNo ?? null,
    total: order.total,
    lines: order.lines,
    cartDiscount: order.cartDiscount ?? 0,
    cartDiscountType: order.cartDiscountType ?? "amount",
    exchangeRef: order.exchangeRef ?? null,
    memberId: order.memberId ?? null,
    memberName: order.memberName ?? null,
    coupon: order.coupon ?? null,
    note: order.note ?? "",
    cancelledFrom: order.cancelledFrom ?? null,
    heldAt: order.heldAt,
    status: order.status ?? "held",
    pendingRequestId: order.pendingRequestId ?? null,
    approvalSnapshotHash: order.approvalSnapshotHash ?? null,
  });
}

export async function updateHeldOrder(id: string, patch: Partial<HeldOrder>) {
  let current = readHeldOrders().find((held) => held.id === id);
  if (!current) {
    // Electron starts with an empty renderer cache. Approval decisions can
    // arrive before the holds screen has hydrated it, so recover the durable
    // row instead of dropping the state transition.
    current = await loadHeldOrder(id);
  }
  if (!current) return;
  // Approval polling may repeat a decision long after payment. Only a
  // waiting ticket can become ready; never reopen a completed/cancelled bill.
  if (patch.status === "ready" && current.status !== "waiting") return;
  if (Object.entries(patch).every(([key,value]) => Object.is(current[key as keyof HeldOrder],value))) return;
  const updated = { ...current, ...patch };
  await persistHeldOrder(updated);
  setHeldOrders((orders) =>
    orders.some((held) => held.id === id)
      ? orders.map((held) => (held.id === id ? updated : held))
      : [...orders, updated],
  );
}

/** Park a cancelled bill so the till can correct and re-ring it. */
export function saleCorrectionContext(sale: Sale) {
  const lineDiscount = sale.lines.reduce((sum,line) => sum + lineDiscountTotal(line) * (line.qty < 0 ? -1 : 1),0);
  const billCoupon = sale.couponScope === "bill" ? sale.couponDiscount ?? 0 : 0;
  return {
    cartDiscount: r2(Math.max(0,sale.discount-lineDiscount-billCoupon)),
    cartDiscountType: "amount" as const,
    memberId: sale.memberId,
    coupon: sale.couponCode ? {
      code:sale.couponCode,promoId:sale.couponPromoId ?? "",scope:sale.couponScope ?? "bill",
      discount:sale.couponDiscount ?? 0,appliedAt:sale.createdAt,name:sale.couponName,remaining:sale.couponRemaining,
      productId:sale.couponScope === "item" ? sale.lines.find(line => line.couponCode === sale.couponCode)?.productId : undefined,
    } : null,
  };
}

export function holdCancelledBill(input: {
  id?: string;
  receiptNo: string;
  total: number;
  lines: CartLine[];
  storeId: string;
  cartDiscount?: number;
  cartDiscountType?: "amount" | "percent";
  memberId?: string | null;
  coupon?: unknown;
}): Promise<HeldOrder> {
  const order: HeldOrder = {
    id: input.id ?? `C${crypto.randomUUID()}`,
    label: `Cancelled ${input.receiptNo} · ${input.lines.length} item(s)`,
    total: input.total,
    lines: input.lines.filter((l) => !l.credit),
    heldAt: new Date().toISOString(),
    cancelledFrom: input.receiptNo,
    storeId: input.storeId,
    cartDiscount: input.cartDiscount ?? 0,
    cartDiscountType: input.cartDiscountType ?? "amount",
    memberId: input.memberId ?? null,
    coupon: input.coupon ?? null,
  };
  return addHeldOrder(order).then(() => order);
}

export type PendingCorrectionHold = Parameters<typeof holdCancelledBill>[0] & { saleId: string };

export async function rememberPendingCorrectionHold(input: PendingCorrectionHold) {
  return serializeCorrectionRetryWrite(async () => {
    const pending =
      (await getDeviceSecret<Record<string, PendingCorrectionHold>>(CORRECTION_RETRY_KEY)) ?? {};
    pending[input.saleId] = input;
    await setDeviceSecret(CORRECTION_RETRY_KEY, pending);
  });
}

export async function loadPendingCorrectionHold(
  saleId: string,
): Promise<PendingCorrectionHold | null> {
  const pending =
    await getDeviceSecret<Record<string, PendingCorrectionHold>>(CORRECTION_RETRY_KEY);
  return pending?.[saleId] ?? null;
}

export async function clearPendingCorrectionHold(saleId: string) {
  return serializeCorrectionRetryWrite(async () => {
    const pending =
      await getDeviceSecret<Record<string, PendingCorrectionHold>>(CORRECTION_RETRY_KEY);
    if (!pending?.[saleId]) return;
    delete pending[saleId];
    if (Object.keys(pending).length) await setDeviceSecret(CORRECTION_RETRY_KEY, pending);
    else clearDeviceSecret(CORRECTION_RETRY_KEY);
  });
}

export function useHeldOrders(storeId?: string): HeldOrder[] {
  const [orders, setOrders] = useState<HeldOrder[]>(() =>
    storeId && isOnlineBrowser() ? [] : readHeldOrders().filter((order) => !storeId || order.storeId === storeId),
  );
  useEffect(() => {
    let active = true;
    const queue = createRefreshQueue(async () => {
      const beforeRead = heldListRevision;
      let loaded: HeldOrder[] | null = null;
      {
        const requestSequence = ++electronReadSequence;
        try {
          // Keep the process-wide cache complete. Branch-filtered reads from
          // two mounted screens must never replace each other's tickets.
          const rows = await db.listHeldOrders();
          if (!active || beforeRead !== heldListRevision) return;
          loaded = rows.map((row) => rowToHeldOrder(row as Record<string, unknown>));
          if (requestSequence === electronReadSequence) electronOrders = loaded;
        } catch (error) {
          // An online refusal must not cause a fallback to stale browser tickets.
          if (storeId && isOnlineBrowser() && !heldReadLostConnection(error)) return;
          // Preserve the local fallback during connection recovery.
        }
      }
      if (active && beforeRead === heldListRevision) {
        // Even if another hook issued a newer shared-cache request, this hook
        // can still render the durable rows it just loaded.
        const current = loaded ?? readHeldOrders();
        setOrders(storeId ? current.filter((order) => order.storeId === storeId) : current);
      }
    });
    const refresh = () => void queue.refresh();
    refresh();
    const offCatchup = subscribeBackgroundRefresh(refresh, 60_000, Boolean(localDb()));
    const offData = subscribeDataChange(change => { if (change.table === "held_orders") refresh(); });
    const changed = (event: Event) => {
      const id = (event as CustomEvent<string | undefined>).detail;
      // Don't leave a cancelled ticket clickable during a slow list refresh.
      if (id) setOrders(previous => previous.filter(order => !sameRecordId(order.id, id)));
      refresh();
    };
    window.addEventListener(EVENT, changed);
    window.addEventListener("storage", refresh);
    return () => {
      active = false;
      queue.stop();
      offCatchup();
      offData();
      window.removeEventListener(EVENT, changed);
      window.removeEventListener("storage", refresh);
    };
  }, [storeId]);
  // Consumers use this snapshot in effects; keep its identity until data or scope changes.
  return useMemo(() => orders.filter(order => !["completed", "cancelled"].includes(order.status ?? "held") && (!storeId || order.storeId === storeId)), [orders, storeId]);
}

/**
 * Park a ticket because it is waiting for a manager's decision.
 *
 * The cashier can then serve the next customer; the ticket stays exactly as
 * the approver saw it, bound to the request that will decide it.
 */
export function markHeldWaiting(id: string, requestId: string, snapshotHash?: string) {
  return updateHeldOrder(id, {
    status: "waiting",
    pendingRequestId: requestId,
    approvalSnapshotHash: snapshotHash ?? null,
  });
}

/** The decision has arrived — the ticket can be picked up again. */
export function markHeldReady(id: string) {
  return updateHeldOrder(id, { status: "ready" });
}

/** Back to an ordinary parked ticket, with no request attached. */
export function clearHeldPending(id: string) {
  return updateHeldOrder(id, {
    status: "held",
    pendingRequestId: null,
    approvalSnapshotHash: null,
  });
}

/** The parked ticket bound to a given approval request, if it is still here. */
export const heldOrderForRequest = (requestId: string): HeldOrder | undefined =>
  readHeldOrders().find((h) => h.pendingRequestId === requestId);
