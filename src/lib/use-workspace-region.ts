import { useEffect, useState } from "react";
import type { AppSettings } from "@/core/types/pos-types";
import { setPosCurrency } from "./currency";
import { setPosFormats, setPosTimeZone } from "./time-zone";

/** A child can capture today's date in its very first render. Confirm the
 * formatters before mounting web routes, even if the full read wins the race.
 * A subsequent preference edit must not unmount an open cart. */
export function useWorkspaceRegion(settings: AppSettings, webScope: string | null) {
  const { currency, timeZone, dateFormat, timeFormat } = settings.integrations;
  const [appliedScope, setAppliedScope] = useState<string | null>(null);
  useEffect(() => {
    setPosCurrency(currency);
    setPosTimeZone(timeZone);
    setPosFormats(dateFormat, timeFormat);
    setAppliedScope(webScope);
  }, [currency, timeZone, dateFormat, timeFormat, webScope]);
  return webScope === null || appliedScope === webScope;
}
