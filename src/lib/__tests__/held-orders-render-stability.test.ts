import { createElement, useRef, useState } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/business-storage", () => ({ readBusinessValue: () => JSON.stringify([
 {id:'active-a',storeId:'a',status:'held'}, {id:'done-a',storeId:'a',status:'completed'},
 {id:'cancel-a',storeId:'a',status:'cancelled'}, {id:'active-b',storeId:'b',status:'held'},
]), writeBusinessValue: vi.fn() }));
const lookup = vi.hoisted(() => vi.fn());
vi.mock("@/core/api/pos-db", () => ({ db: { getHeldOrder: lookup } }));
import { loadHeldOrder, useHeldOrders, type HeldOrder } from "../held-orders";
afterEach(() => vi.unstubAllGlobals());
it("keeps the held-order effect dependency stable across unrelated renders", () => {
 vi.stubGlobal('window', {navigator:{onLine:false}});
 function Probe() {
  const [pass,setPass]=useState(0);
  const snapshot=useHeldOrders('a');
  const first=useRef<HeldOrder[] | null>(null);
  if(pass===0){ first.current=snapshot; setPass(1); }
  else {
   expect(snapshot).toBe(first.current);
   expect(snapshot.map(order=>order.id)).toEqual(['active-a']);
  }
  return null;
 }
 renderToString(createElement(Probe));
});

it("does not flash cached holds before the online branch read", () => {
  vi.stubGlobal("window", { navigator: { onLine: true } });
  function Probe() {
    return useHeldOrders("a").map(order => order.id).join(",");
  }
  expect(renderToString(createElement(Probe))).toBe("");
});

it.each(["cancelled", "completed", "missing", "other branch", "held"])(
  "checks a cached register link against its current branch row (%s)", async status => {
    vi.stubGlobal("window", { navigator: { onLine: true } });
    lookup.mockReset();
    lookup.mockResolvedValueOnce(status === "missing" ? undefined : {
      id: "active-a", store_id: status === "other branch" ? "b" : "a", total: 17, lines: [], status,
    });
    const result = await loadHeldOrder("active-a", "a");
    expect(lookup).toHaveBeenCalledOnce();
    expect(lookup).toHaveBeenCalledWith("active-a", "a");
    if (status === "held") expect(result).toMatchObject({ id: "active-a", total: 17 });
    else expect(result).toBeUndefined();
  },
);

it("keeps the offline branch ticket available without using a network lookup", async () => {
  vi.stubGlobal("window", { navigator: { onLine: false } });
  lookup.mockClear();
  expect(await loadHeldOrder("active-a", "a")).toMatchObject({ id: "active-a", storeId: "a" });
  expect(lookup).not.toHaveBeenCalled();
});

it("does not use an old browser entry if the shop lookup rejects access", async () => {
  vi.stubGlobal("window", { navigator: { onLine: true } });
  lookup.mockRejectedValueOnce(new Error("Access denied"));
  await expect(loadHeldOrder("active-a", "a")).rejects.toThrow("Access denied");
});

it("recovers only the selected shop's open ticket if the browser misses a disconnect", async () => {
  vi.stubGlobal("window", { navigator: { onLine: true } });
  const networkError = new TypeError("Failed to fetch");
  lookup.mockRejectedValue(networkError);
  await expect(loadHeldOrder("active-a", "a")).resolves.toMatchObject({ id: "active-a", storeId: "a" });
  for (const id of ["active-b", "cancel-a", "done-a", "unknown"]) {
    await expect(loadHeldOrder(id, "a")).rejects.toBe(networkError);
  }
});

it.each([401, 403, "42501"])("never falls back on a rejected lookup (%s) with a network hint", async code => {
  vi.stubGlobal("window", { navigator: { onLine: true } });
  const refused = Object.assign(new Error("Network access denied"), { code, status: code });
  lookup.mockRejectedValueOnce(refused);
  await expect(loadHeldOrder("active-a", "a")).rejects.toBe(refused);
});
