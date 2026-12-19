import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { computeUiTextSize } from "../use-ui-scale";

describe("phone website sizing", () => {
  it("uses bounded continuous default text on web, desktop and mobile", () => {
    for (const [terminal,mobile] of [[false,false],[true,false],[true,true]]) {
      const size=(width:number)=>computeUiTextSize(width,1,terminal,mobile);
      expect([240,320,768,1280,1920,2560,3840].map(size)).toEqual([14.5,14.5,15.5,16,17,18,18]);
      expect(size(390)).toBeLessThan(size(430));
      expect(size(768)-size(767)).toBeLessThan(0.01);
      expect(size(1281)-size(1280)).toBeLessThan(0.01);
    }
  });
  it("keeps the original manual appearance sizing and custom text multipliers", () => {
    expect(computeUiTextSize(390, 1, true, true,"manual")).toBe(14);
    expect(computeUiTextSize(390, 1.5, true, true)).toBe(21);
    expect(computeUiTextSize(800, 1, true, true,"manual")).toBe(16);
    expect(computeUiTextSize(390, 1, true, false,"manual")).toBe(16);
    expect(computeUiTextSize(2560, 1, false, false,"manual")).toBe(16);
  });
  it("retains the saved text-size multiplier on every platform", () => {
    expect(computeUiTextSize(390, 1.5)).toBe(21);
    expect(computeUiTextSize(1440, 1.5)).toBe(24);
    expect(computeUiTextSize(390, 1.5, true)).toBe(24);
  });
  it("keeps register zoom controlled by Settings rather than gesture writes", () => {
    const canvas = readFileSync("src/platforms/web/components/pos/ZoomCanvas.tsx", "utf8");
    expect(canvas).toContain("useUiScalePrefs()");
    expect(canvas).not.toContain("setUiScalePrefs");
    expect(canvas).not.toContain('addEventListener("wheel"');
  });
});
