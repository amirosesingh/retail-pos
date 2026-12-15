// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReceiptPeriodFilter } from "@/platforms/web/components/pos/ReceiptPeriodFilter";
import { monthRange, periodText, recentDays, validDay } from "../history-period";
import { posDayKey, setPosTimeZone } from "../time-zone";

let root: Root;
let container: HTMLDivElement;
const change = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T17:30:00Z"));
  setPosTimeZone("Asia/Brunei");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  change.mockClear();
  act(() =>
    root.render(
      h(ReceiptPeriodFilter, {
        scope: "shift",
        currentShift: true,
        from: "2020-02-29",
        to: "2020-02-29",
        onChange: change,
      }),
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setPosTimeZone("");
});

const button = (name: string) => {
  const el = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
  if (!el) throw new Error("Missing button " + name);
  return el;
};
const click = async (name: string) => {
  await act(async () => {
    button(name).click();
  });
};
it("keeps quick actions visible and uses the configured day", async () => {
  expect(button("Current shift").getAttribute("aria-pressed")).toBe("true");
  await click("Today");
  expect(change).toHaveBeenLastCalledWith("range", { from: "2026-12-15", to: "2026-12-15" });
  await click("History");
  await click("Yesterday");
  expect(change).toHaveBeenLastCalledWith("range", { from: "2026-12-14", to: "2026-12-14" });
  await click("History");
  await click("Branch history");
  expect(change).toHaveBeenLastCalledWith("all", undefined);
  await click("Current shift");
  expect(change).toHaveBeenLastCalledWith("shift", undefined);
});
it("allows historical dates and whole months without querying while editing", async () => {
  await click("History");
  await click("Month");
  expect(change).not.toHaveBeenCalled();
  await click("Show bills");
  expect(change).toHaveBeenCalledWith("range", { from: "2020-02-01", to: "2020-02-29" });
  await click("History");
  await click("Date range");
  await click("Next day");
  await click("Show bills");
  expect(change).toHaveBeenCalledWith("range", { from: "2020-03-01", to: "2020-03-01" });
});
it("covers inclusive day counts, month ends, leap years and invalid ranges", () => {
  expect(recentDays(posDayKey(), 7)).toEqual({ from: "2026-12-09", to: "2026-12-15" });
  expect(recentDays("2026-12-04", 6)).toEqual({ from: "2026-11-29", to: "2026-12-04" });
  expect(monthRange("2026-12")?.to).toBe("2026-12-31");
  expect(monthRange("2026-11")?.to).toBe("2026-11-30");
  expect(monthRange("2026-13")).toBeNull();
  expect(validDay("2025-02-29")).toBe(false);
  expect(periodText({ from: "2020-03-01", to: "2020-03-01" })).toBe("1 Mar 2020");
});
