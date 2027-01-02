// @vitest-environment happy-dom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
const fixture = vi.hoisted(() => ({ update: vi.fn(), editable: true }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => h("a", { href: to, className }, children) }));
vi.mock("@/lib/personal-appearance", () => ({ usePersonalAppearance: () => ({ profile: { palette: "vibrant", accent: null, language: "en" }, update: fixture.update, editable: fixture.editable, pending: false }) }));
vi.mock("@/lib/use-ui-scale", () => ({ computeUiScale: () => 1, REGISTER_ZOOM_DEFAULT: 1, REGISTER_ZOOM_MIN: .75, REGISTER_ZOOM_MAX: 1.25, useUiScalePrefs: () => ({ mode: "auto", scale: 1, textScale: 1, registerZoom: 1, density: "comfortable" }) }));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ theme: "light", palette: "vibrant" }) }));
vi.mock("@/lib/accent", () => ({ useAccent: () => null, ACCENT_PRESETS: [] }));
import { ReportsCentre } from "@/platforms/web/components/pos/ReportsCentre";
import { DisplayScalingSettings } from "@/platforms/web/components/pos/DisplayScalingSettings";
import type { NavItem } from "@/platforms/web/components/pos/nav-config";
function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  return { host, root };
}
function change(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
it("identifies the report finder without changing the supplied report list or search", async () => {
  const { host, root } = mount();
  const icon = () => null;
  const items = [{ to: "/reports/daily", label: "Daily sales", icon }, { to: "/reports/stock", label: "Current stock", icon }] as unknown as NavItem[];
  await act(async () => root.render(h(ReportsCentre, { permitted: items })));
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Find a report"]')!;
  expect(field.id).toBeTruthy();
  const id = field.id;
  expect(host.querySelectorAll("a")).toHaveLength(2);
  expect(host.querySelector('a[href="/reports/business"]')).toBeNull();
  await act(async () => change(field, "stock"));
  expect(host.querySelectorAll("a")).toHaveLength(1);
  expect(host.querySelector('a[href="/reports/stock"]')).toBeTruthy();
  expect(field.id).toBe(id);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!.click());
  expect(field.value).toBe("");
  expect(host.querySelectorAll("a")).toHaveLength(2);
  await act(async () => root.render(h(ReportsCentre, { permitted: [] })));
  expect(host.querySelector("input")).toBeNull();
  expect(host.querySelectorAll("a")).toHaveLength(0);
});
it("identifies the custom color field, forwards the change and preserves read-only mode", async () => {
  const { host, root } = mount();
  fixture.editable = true;
  fixture.update.mockClear();
  await act(async () => root.render(h(DisplayScalingSettings, {})));
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Custom accent colour"]')!;
  expect(field.id).toBeTruthy();
  const id = field.id;
  expect(field.type).toBe("color");
  await act(async () => change(field, "#112233"));
  expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({ accent: "#112233" }));
  fixture.editable = false;
  await act(async () => root.render(h(DisplayScalingSettings, {})));
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Custom accent colour"]')?.id).toBe(id);
  expect(host.querySelector("fieldset")?.disabled).toBe(true);
  fixture.editable = true;
});
