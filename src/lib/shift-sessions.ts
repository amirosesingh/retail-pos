import { normalizeUuidFields } from "./uuid-fields";
import { recordId } from "./sale-identity";
/**
 * Per-shift sign-in sessions.
 *
 * Every time a cashier signs in while a shift is open we record the exact
 * moment centrally, and stamp the sign-out time when they lock, sign out or
 * the shift is closed. The local copy is the offline cache; the database row
 * is the record of truth and is written through the usual outbox, so the till
 * keeps working without a connection.
 */
import { db } from "@/core/api/pos-db";
import type { ShiftSession } from "@/core/types/pos-types";
import { recordDiagnostic, reasonCode } from "./diagnostics";
import { readBusinessValue, writeBusinessValue } from "./business-storage";

const KEY = "pos-shift-sessions-v1";
// The local writer checks the opening under lock. A quick sign-out must
// wait for that particular write, even when shift sign-in is best effort.
const openingWrites = new Map<string, {pending: Promise<void>; refused: () => boolean}>();

function read(): ShiftSession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = readBusinessValue(KEY);
    const list = raw ? (JSON.parse(raw) as ShiftSession[]) : [];
    return Array.isArray(list) ? normalizeUuidFields(list) : [];
  } catch {
    return [];
  }
}

function write(list: ShiftSession[]) {
  if (typeof window === "undefined") return;
  try {
    // Keep the most recent 200 sessions on the terminal.
    writeBusinessValue(KEY, JSON.stringify(list.slice(-200)));
  } catch {
    /* storage full — the database row still carries the truth */
  }
}

export type SessionContext = {
  shiftId: string;
  storeId: string;
  terminalId?: string | null;
  terminalName?: string | null;
  staffId?: string | null;
  staffName: string;
  role?: string | null;
};

/** Open (or refresh) the current user's session on this shift. Idempotent. */
export function beginShiftSession(ctx: SessionContext, onRefused?: () => void): ShiftSession | null {
  ctx = normalizeUuidFields(ctx);
  if (!ctx.shiftId || !ctx.staffName) return null;
  const id = ctx.staffId || ctx.staffName;
  const list = read();
  const existing = list.find(
    (s) => s.shiftId === ctx.shiftId && (s.staffId || s.staffName) === id && !s.signedOutAt,
  );
  if (existing) return existing;

  const session: ShiftSession = {
    id: crypto.randomUUID(),
    shiftId: ctx.shiftId,
    storeId: ctx.storeId,
    terminalId: ctx.terminalId ?? null,
    terminalName: ctx.terminalName ?? null,
    staffId: ctx.staffId ?? null,
    staffName: ctx.staffName,
    role: ctx.role ?? null,
    signedInAt: new Date().toISOString(),
    signedOutAt: null,
  };
  write([...list, session]);
  let refused = false;
  const pending = db.upsertShiftSession(session, () => {
    refused = true;
    const current = read();
    if (current.some(entry => entry.id === session.id))
      write(current.filter(entry => entry.id !== session.id));
    onRefused?.();
  });
  openingWrites.set(session.id, { pending, refused: () => refused });
  void pending.finally(() => openingWrites.delete(session.id));
  return session;
}

/**
 * Stamp the sign-out time on open sessions. Pass a shift id to close only that
 * shift's sessions (used when the shift itself is closed), or a staff id to
 * close just that person's.
 */
export async function endShiftSessions(opts: { shiftId?: string; staffId?: string; awaitWrites?: boolean; persist?: boolean } = {}) {
  opts = normalizeUuidFields(opts);
  const writes: Promise<unknown>[] = [];
  const list = read();
  const now = new Date().toISOString();
  let changed = false;
  const next = list.map((s) => {
    if (s.signedOutAt) return s;
    if (opts.shiftId && s.shiftId !== opts.shiftId) return s;
    if (opts.staffId && (s.staffId || s.staffName) !== opts.staffId) return s;
    changed = true;
    const closed = { ...s, signedOutAt: now };
    if (opts.persist !== false) {
      const save = async () => {
        const opening = openingWrites.get(s.id);
        if (opening) {
          await opening.pending;
          if (opening.refused()) return;
        }
        if (opts.awaitWrites) await db.commitShiftSession(closed);
        else await db.upsertShiftSession(closed);
      };
      const pending = save().catch(error => {
        recordDiagnostic({kind: "soft_write_failed", entity: "shift_sessions", code: reasonCode(error)});
      });
      if (opts.awaitWrites) writes.push(pending);
    }
    return closed;
  });
  if (changed) write(next);
  await Promise.all(writes);
}

/** Locally cached sessions, newest first, optionally for one shift. */
export function localShiftSessions(shiftId?: string): ShiftSession[] {
  return read()
    .filter((s) => !shiftId || s.shiftId === recordId(shiftId))
    .sort((a, b) => b.signedInAt.localeCompare(a.signedInAt));
}

/** Merge database rows with the local cache, de-duplicated by id. */
export function mergeSessions(remote: ShiftSession[], local: ShiftSession[]): ShiftSession[] {
  const byId = new Map<string, ShiftSession>();
  for (const s of normalizeUuidFields(local)) byId.set(s.id, s);
  for (const s of normalizeUuidFields(remote)) byId.set(s.id, s);
  return [...byId.values()].sort((a, b) => b.signedInAt.localeCompare(a.signedInAt));
}
