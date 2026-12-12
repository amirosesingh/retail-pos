import { posDayKey, posDateTimeToIso, shiftCalendarDay } from "./time-zone";
import { useEffect, useMemo, useState } from "react";
import type { Promotion } from "@/core/types/pos-types";

export function useCampaignTime(rules: Promotion[], { includeRuleDates = false } = {}) {
  const [generation, refresh] = useState(0);
  const now = useMemo(() => Date.now(), [rules, generation]);
  useEffect(() => {
    let boundary = Infinity;
    if (includeRuleDates && rules.some((rule) => rule.active && (rule.startDate || rule.endDate))) {
      // Refresh the list and its live count when the next trading day begins.
      try {
        boundary = Date.parse(posDateTimeToIso(shiftCalendarDay(posDayKey(now), 1) + "T00:00"));
      } catch {
        // Some trading zones skip midnight at a daylight-saving transition.
        boundary = now + 60_000;
      }
    }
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
  }, [rules, now, includeRuleDates]);
  return now;
}
