// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { formatMoney, setPosCurrency } from "../currency";
import { effectiveTimeZone, formatTime, posDayKey, setPosFormats, setPosTimeZone } from "../time-zone";
import { reportSalesBounds } from "../report-sales-bounds";
import { defaultSettings } from "../pos-seed";
import { useWorkspaceRegion } from "../use-workspace-region";

it("gives the first Home read the verified business day, clock and currency on both web entry paths", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const instant = "2026-12-30T16:05:00Z";
  const reads: string[][] = [];
  function Home() {
    const day = posDayKey(instant);
    const { start } = reportSalesBounds(day, day, effectiveTimeZone());
    reads.push([day, new Date(start).toISOString(), formatMoney(50), formatTime(instant)]);
    return null;
  }
  function Workspace({ zone, currency, scope }: { zone: string; currency: string; scope: string }) {
    const ready = useWorkspaceRegion({ ...defaultSettings, integrations: {
      ...defaultSettings.integrations, currency, timeZone: zone, timeFormat: "24h",
    } }, scope);
    return ready ? createElement(Home) : null;
  }
  try {
    setPosCurrency("USD");
    setPosTimeZone("UTC");
    setPosFormats(undefined, "12h");
    act(() => root.render(createElement(Workspace, { scope: "preview-A", currency: "BND", zone: "Asia/Brunei" })));
    expect(reads).toEqual([["2026-12-31", "2026-12-30T16:00:00.000Z", expect.stringContaining("BND"), expect.stringContaining("00:05")]]);
    act(() => root.render(createElement(Workspace, { scope: "complete-B", currency: "GBP", zone: "Europe/London" })));
    expect(reads.slice(1)).toEqual([["2026-12-30", "2026-12-30T00:00:00.000Z", expect.stringContaining("£"), expect.stringContaining("16:05")]]);
  } finally {
    act(() => root.unmount());
    setPosCurrency(undefined);
    setPosTimeZone(undefined);
    setPosFormats(undefined, undefined);
    vi.unstubAllGlobals();
  }
});
