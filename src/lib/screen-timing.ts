import { useEffect, useMemo } from "react";
import { sessionEpoch } from "./session-epoch";

type Screen = "Inventory" | "Register lookup ready" | "First barcode scan" | "Home totals" | "Sign in";
const times = new Map<Screen, number>();
let epoch = -1;
const now = () => globalThis.performance?.now?.() ?? Date.now();

export function screenTimings() {
  if (typeof window === "undefined" || epoch !== sessionEpoch()) return [];
  return Array.from(times, ([screen, ms]) => ({ screen, ms }));
}

/** The timer starts inside a mounted route. It never measures operator input,
 * route downloads or the duration of an individual network call. */
export function beginScreenTiming(screen: Screen, start = now(), owner = sessionEpoch()) {
  let finished = typeof window === "undefined";
  return (ready: boolean, end = now()) => {
    if (finished || !ready || owner !== sessionEpoch()) return;
    finished = true;
    if (screen === "Sign in") {
      // This happens before authentication. Retain only the last timeline mark.
      try {
        globalThis.performance?.clearMarks?.("pos:sign-in-ready");
        globalThis.performance?.mark?.("pos:sign-in-ready");
      } catch { /* Browser timing support is optional. */ }
      return;
    }
    if (!Number.isFinite(end - start) || end < start) return;
    if (epoch !== owner) {
      times.clear();
      epoch = owner;
    }
    times.set(screen, Math.round(end - start));
  };
}

/** Include the first lazy index build without recording a barcode or match.
 * Later scans use the same lookup without additional clock reads. */
export function measureFirstScan<T>(scan: (code: string) => T) {
  let first = true;
  return (code: string) => {
    if (!first) return scan(code);
    const finish = beginScreenTiming("First barcode scan");
    const result = scan(code);
    first = false;
    finish(true);
    return result;
  };
}

export function useScreenStart(screen: Screen, enabled = true) {
  const owner = sessionEpoch();
  return useMemo(() => enabled ? beginScreenTiming(screen, now(), owner) : null, [screen, enabled, owner]);
}

export function useScreenReady(timer: ReturnType<typeof useScreenStart>, ready: boolean) {
  useEffect(() => { timer?.(ready); }, [timer, ready]);
}
