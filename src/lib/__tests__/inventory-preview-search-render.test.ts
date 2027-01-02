// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Product } from "@/core/types/pos-types";
vi.mock("@/lib/pos-store", () => ({ usePos: vi.fn(), usePosOptional: () => null, stockAt: (p: Product, branch: string) => p.stockByStore[branch] ?? 0 }));
vi.mock("@/lib/pos-auth", () => ({ useAuth: vi.fn(), useAuthOptional: () => null }));
vi.mock("@/lib/personal-appearance", () => ({ usePersonalAppearance: () => ({ profile: { tableViews: {} }, editable: false, update: vi.fn() }) }));
import { PreviewTable } from "@/platforms/web/components/pos/InventoryPreviewRows";
import { createInventoryPreview } from "../inventory-preview";
import { createSearchHandoff, Handoff } from "../inventory-search-handoff";

const item = (id: string, name: string, barcode: string, qty = 1): Product => ({
  id, name, sku: "SKU-" + id, barcode, category: "Synthetic", price: 15, cost: 3,
  reorderLevel: 2, taxRate: 0, stockByStore: { a: qty },
});
function mount(columns: string[], handoffValue = "", branch = "a") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const controller = new AbortController();
  const stream = createInventoryPreview("a", () => true, controller.signal);
  stream.append([item("1", "Red shoe", "0001"), item("2", "Blue shirt", "1001"), item("3", "Denied row", "0001")]);
  const handoff = createSearchHandoff("fixture-scope");
  if (handoffValue) {
    const previous = document.createElement("input");
    previous.value = handoffValue;
    handoff.capture(previous, false);
  }
  const render = async () => act(async () => root.render(h(Handoff.Provider, { value: handoff }, h(PreviewTable, {
    stream, branch, columns, visible: p => p.id !== "3",
  }))));
  onTestFinished(async () => { await act(async () => root.unmount()); controller.abort(); host.remove(); vi.unstubAllGlobals(); });
  return { host, stream, render, rows: () => Array.from(host.querySelectorAll("tbody tr"), row => row.textContent ?? ""),
    status: () => host.querySelector('[role="status"]')?.textContent ?? "" };
}
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
afterEach(() => { vi.useRealTimers(); });
describe("web inventory preview search", () => {
  it("withdraws previous results during debounce, applies leading-zero barcode search to later pages, and restores rows after clear", async () => {
    vi.useFakeTimers();
    const t = mount(["Product", "Barcode", "Stock ·"]);
    await t.render();
    expect(t.rows()).toHaveLength(2);
    const input = t.host.querySelector<HTMLInputElement>('input[aria-label="Search products"]')!;
    await act(async () => type(input, "0001"));
    expect(t.status()).toContain("Searching");
    expect(t.rows()).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(t.rows()).toHaveLength(1);
    expect(t.rows()[0]).toContain("Red shoe");
    await act(async () => t.stream.append([item("4", "Late match", "0001"), item("5", "Late unrelated", "1001")]));
    expect(t.rows()).toHaveLength(2);
    expect(t.rows().join(" ")).not.toContain("Late unrelated");
    await act(async () => type(input, ""));
    expect(t.rows()).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(101); });
    // Backlogged pages intentionally drain one turn at a time after the new subscription.
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(t.rows()).toHaveLength(4);
    expect(t.rows().join(" ")).not.toContain("Denied row");
  });
  it("does not display unfiltered rows for a preserved query when no permitted identifier columns are available", async () => {
    const t = mount(["Stock ·"], "0001");
    await t.render();
    expect(t.host.querySelector('input[aria-label="Search products"]')).toBeNull();
    expect(t.rows()).toEqual([]);
    expect(t.status()).toContain("Search unavailable");
  });
  it("never renders the previous branch preview", async () => {
    const t = mount(["Product", "Barcode"], "0001", "b");
    await t.render();
    expect(t.rows()).toEqual([]);
  });
});
