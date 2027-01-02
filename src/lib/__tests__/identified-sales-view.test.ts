// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { SalesView } from "@/platforms/web/components/pos/SalesView";
import { dailyViews, type DailyView } from "@/lib/daily-sales-visibility";

it("identifies the sales view selector without changing mode choices or callbacks", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const change = vi.fn();
  const draw = (mode: DailyView) => h(SalesView, { mode, change });
  await act(async () => root.render(draw("all")));
  const field = host.querySelector<HTMLSelectElement>('select[aria-label="Sales view"]')!;
  expect(field.id).toBeTruthy();
  const id = field.id;
  expect([...field.options].map(option => [option.value, option.textContent])).toEqual(Object.entries(dailyViews));
  for (const mode of ["visible", "hidden", "all"] as const) {
    await act(async () => { field.value = mode; field.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(change).toHaveBeenLastCalledWith(mode);
    await act(async () => root.render(draw(mode)));
    expect(field.value).toBe(mode);
    expect(field.id).toBe(id);
    expect(host.querySelector("label")?.title).toBe(`Sales view · ${dailyViews[mode]}`);
  }
  expect(change).toHaveBeenCalledTimes(3);
});
