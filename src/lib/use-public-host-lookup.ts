import { useCallback, useEffect, useRef } from "react";
import { readPublicHostConfig } from "./public-host-config.functions";

export function readHost() {
  const signal = AbortSignal.timeout(8_000);
  return { signal, result: readPublicHostConfig({ signal }) };
}

/** Only the anonymous routing domains may overlap the first heartbeat.
 * A failed, offline or expired prefetch never determines which app opens. */
export function usePublicHostLookup(enabled: boolean) {
  const pending = useRef<ReturnType<typeof readHost> | null>(null);
  const requested = useRef(false);
  useEffect(() => {
    if (!enabled || requested.current || navigator.onLine === false) return;
    const first = readHost();
    pending.current = first;
    const discard = () => {
      if (pending.current === first) pending.current = null;
    };
    void first.result.catch(discard);
    window.addEventListener("offline", discard, { once: true });
    return () => {
      window.removeEventListener("offline", discard);
      discard();
    };
  }, [enabled]);

  return useCallback(() => {
    requested.current = true;
    const first = pending.current;
    pending.current = null;
    return first && !first.signal.aborted ? first.result : readHost().result;
  }, []);
}
