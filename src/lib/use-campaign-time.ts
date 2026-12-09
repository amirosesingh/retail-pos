import { useEffect, useMemo, useState } from "react";
import type { Promotion } from "@/core/types/pos-types";

export function useCampaignTime(rules: Promotion[]) {
  const [generation, refresh] = useState(0);
  const now = useMemo(() => Date.now(), [rules, generation]);
  useEffect(() => {
    let boundary = Infinity;
    for (const rule of rules) {
      if (!rule.active || !rule.saleCampaign) continue;
      for (const iso of [rule.saleCampaign.startsAt, rule.saleCampaign.endsAt]) {
        const ms = iso ? Date.parse(iso) : NaN;
        if (ms > now) boundary = Math.min(ms, boundary);
      }
    }
    if (!Number.isFinite(boundary)) return;
    const wake = () => refresh((n) => n + 1);
    const visible = () => {
      if (document.visibilityState === "visible") wake();
    };
    const timer = setTimeout(wake, Math.min(2147483647, Math.max(1, boundary - Date.now())));
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [rules, now]);
  return now;
}
