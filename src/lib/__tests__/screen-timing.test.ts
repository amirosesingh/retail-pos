import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { bumpSessionEpoch } from "../session-epoch";
import { beginScreenTiming, measureFirstScan, screenTimings } from "../screen-timing";
import { ApiLatencyPanel } from "@/platforms/web/components/pos/settings/panels/ApiLatencyPanel";

afterEach(() => { bumpSessionEpoch(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("times the first usable render only, ignores loading cycles and records no row or route data", () => {
  vi.stubGlobal("window", {});
  const finish = beginScreenTiming("Inventory", 10);
  finish(false, 50);
  expect(screenTimings()).toEqual([]);
  finish(true, 72.9);
  finish(true, 99);
  expect(screenTimings()).toEqual([{ screen: "Inventory", ms: 63 }]);
  expect(renderToStaticMarkup(createElement(ApiLatencyPanel))).toContain("63 ms");
  beginScreenTiming("Inventory", 120)(true, 140);
  expect(screenTimings()).toEqual([{ screen: "Inventory", ms: 20 }]);
});

it("discards prior operators and their in-flight timings and never starts on the server", () => {
  vi.stubGlobal("window", {});
  const late = beginScreenTiming("Home totals", 10);
  beginScreenTiming("Register lookup ready", 5)(true, 40);
  bumpSessionEpoch();
  late(true, 100);
  expect(screenTimings()).toEqual([]);
  vi.stubGlobal("window", undefined);
  beginScreenTiming("Inventory", 15)(true, 20);
  expect(screenTimings()).toEqual([]);
});

it("marks sign-in availability in the browser timeline without adding it to operator data", () => {
  vi.stubGlobal("window", {});
  const mark = vi.spyOn(performance, "mark");
  const finish = beginScreenTiming("Sign in", 10);
  finish(false, 15);
  finish(true, 40);
  finish(true, 45);
  expect(mark).toHaveBeenCalledExactlyOnceWith("pos:sign-in-ready");
  expect(screenTimings()).toEqual([]);
});

it("invalid clocks and unsupported browser performance marks never block the POS", () => {
  vi.stubGlobal("window", {});
  vi.spyOn(performance, "mark").mockImplementation(() => { throw new Error("unsupported"); });
  expect(() => beginScreenTiming("Sign in", 5)(true, 7)).not.toThrow();
  beginScreenTiming("Inventory", 5)(true, NaN);
  beginScreenTiming("Home totals", 10)(true, 4);
  expect(screenTimings()).toEqual([]);
});

it("times one successful lookup per index without changing scan results or storing codes", () => {
  vi.stubGlobal("window", {});
  const clock = vi.spyOn(performance, "now").mockReturnValueOnce(1).mockReturnValueOnce(13);
  const scan = measureFirstScan((code: string) => [code]);
  expect(scan("private")).toEqual(["private"]);
  expect(scan("second")).toEqual(["second"]);
  expect(clock).toHaveBeenCalledTimes(2);
  expect(screenTimings()).toEqual([{ screen: "First barcode scan", ms: 12 }]);
  const failed = measureFirstScan(() => { throw new Error("lookup failed"); });
  expect(() => failed("private")).toThrow("lookup failed");
  expect(screenTimings()).toEqual([{ screen: "First barcode scan", ms: 12 }]);
});
