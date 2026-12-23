// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Promotion } from "@/core/types/pos-types";
import { useCampaignTime } from "../use-campaign-time";
import { campaignState } from "../campaign-display";

it("updates at the current schedule's boundaries and cancels the old timer", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const start = Date.parse("2026-12-12T00:00:00Z");
  const iso = (ms:number) => new Date(start+ms).toISOString();
  const rules = (delay: number):Promotion[] => [{
    id: "tea", name: "Tea", active: true, type: "item_sale",
    saleCampaign: {scope:"BRANCH", scopeId:"A", revision:"v1", productIds:["tea"],
      startsAt:iso(delay), endsAt:iso(delay+1000)},
  }];
  function Status({ offers }: { offers: Promotion[] }) {
    const now = useCampaignTime(offers);
    return createElement("span", null, campaignState(offers[0], now));
  }
  try {
    vi.setSystemTime(start);
    act(() => root.render(createElement(Status, { offers:rules(1000) })));
    expect(host.textContent).toBe("Scheduled");
    act(() => vi.advanceTimersByTime(1000));
    expect(host.textContent).toBe("Active");
    act(() => root.render(createElement(Status, { offers:rules(3000) })));
    act(() => vi.advanceTimersByTime(1000));
    expect(host.textContent).toBe("Scheduled");
    act(() => vi.advanceTimersByTime(1000));
    expect(host.textContent).toBe("Active");
    act(() => vi.advanceTimersByTime(1000));
    expect(host.textContent).toBe("Ended");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
