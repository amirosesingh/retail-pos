// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HomeLocations } from "@/platforms/web/components/pos/HomeCards";
import { ShopBreakdown } from "@/platforms/web/components/pos/ShopBreakdown";
import { comparisonShopSeries } from "../shop-comparison";
import type { Store } from "@/core/types/pos-types";

vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({ user: { staffId: "fixture" } }) }));
vi.mock("@/lib/page-data-cache", () => ({ pageDataScope: () => ["fixture"] }));
vi.mock("@/lib/pos-store", () => ({ money: (amount: number) => amount.toFixed(2) }));

const shops = [
  { id: "a", name: "North", groupId: "one" },
  { id: "b", name: "South", groupId: "two" },
] as Store[];
let root: Root;
let element: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
const button = (label: string) => [...document.querySelectorAll("button")].find(node =>
  node.getAttribute("aria-label") === label || node.textContent?.trim() === label);
const press = async (node: HTMLButtonElement | undefined) => {
  expect(node).toBeDefined();
  await act(async () => { node!.click(); });
};

it("preserves the location search's native ID across filtering and selecting an authorized shop", async () => {
  const change = vi.fn();
  const Locations = () => {
    const [picked, setPicked] = useState<string[]>([]);
    return h(HomeLocations, { stores: shops, picked, onChange: ids => { change(ids); setPicked(ids); } });
  };
  act(() => root.render(h(Locations)));
  await press(button("Shops and clusters · All shops"));
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Find shop or cluster"]')!;
  expect(input).not.toBeNull();
  const id = input.id;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "North");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe("North");
  expect(button("North")).toBeDefined();
  expect(button("South")).toBeUndefined();
  await press(button("North"));
  expect(change).toHaveBeenCalledWith(["a"]);
  expect(input.id).toBe(id);
  expect(id).not.toBe("");
});

it("keeps the period selector ID stable while showing the exact selected chart totals", async () => {
  const series = comparisonShopSeries(shops);
  const focus = vi.fn();
  act(() => root.render(h(ShopBreakdown, {
    points: [
      { label: "2027-01", [series[0]!.key]: 5, [series[1]!.key]: 10 },
      { label: "2027-02", [series[0]!.key]: 20, [series[1]!.key]: 30 },
    ],
    shops: series, measure: "Revenue", counts: false, onFocus: focus,
  })));
  await press(button("Revenue by shop"));
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Chart period"]')!;
  expect(select).not.toBeNull();
  const id = select.id;
  expect(document.body.textContent).toContain("Total 50.00");
  await act(async () => {
    select.value = "2027-01";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.body.textContent).toContain("Total 15.00");
  expect(select.id).toBe(id);
  const south = [...document.querySelectorAll("button")].find(node => node.textContent?.includes("South10.00"));
  await press(south);
  expect(focus).toHaveBeenCalledWith("b");
  expect(id).not.toBe("");
});