// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePublicHostLookup } from "@/lib/use-public-host-lookup";
import { PublicHostBoundary } from "@/platforms/web/components/pos/PublicHostBoundary";
import { FirstRunSetup } from "@/platforms/web/components/pos/FirstRunSetup";
import { OfflineGate } from "@/platforms/mobile/components/OfflineGate";
import { TillLoader } from "@/components/shared/TillLoader";

const state = vi.hoisted(() => ({
  read: vi.fn(), staff: vi.fn(), heartbeat: vi.fn(), connection: "connecting",
  listeners: new Set<(value: string) => void>(),
}));
vi.mock("@/platform-config/platform", () => ({ isNative: () => false, isTerminalApp: () => false }));
vi.mock("@/platform-config/approval-token", () => ({ ApprovalTokenButton: () => null }));
vi.mock("@/platform-config/offline-interface", () => ({ OfflineLoginInterface: () => null }));
vi.mock("@/components/shared/EmergencyAccessLink", () => ({ EmergencyAccessLink: () => null }));
vi.mock("@/lib/public-host-config.functions", () => ({ readPublicHostConfig: state.read }));
vi.mock("@/lib/public-flags", () => ({ usePublicFlags: () => ({ ready: false }) }));
vi.mock("@/lib/branding", () => ({ isDesktop: () => false }));
vi.mock("@/core/activation/registration-status", () => ({ useStartupGate: () => ({}) }));
vi.mock("@/lib/platform-config-ready", () => ({ subscribeConfigReady: () => () => {} }));
vi.mock("@/lib/live-mode", () => ({ isOnlineOnly: () => true }));
vi.mock("@tanstack/react-router", () => ({ useRouterState: () => "/", Navigate: () => null }));
vi.mock("@/core/activation/connection-health", () => ({
  connectivity: () => state.connection, cloudDiagnosis: () => ({ issue: null }),
  heartbeat: state.heartbeat,
  subscribeConnectivity: (fn: (value: string) => void) => {
    state.listeners.add(fn);
    return () => { state.listeners.delete(fn); };
  },
}));

const pos = { member: "", redeem: "" };
let el: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.read.mockReset();
  state.staff.mockReset();
  state.connection = "connecting";
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function Workspace({ phase }: { phase: string }) {
  state.staff();
  return phase === "ready" ? h("main", null, "Register")
    : h(TillLoader, { waitForResult: phase !== "auth", message: phase });
}
function Startup({ phase = "auth" }) {
  const lookup = usePublicHostLookup(true);
  const workspace = h(FirstRunSetup, { children: h(Workspace, { phase }) });
  return h(OfflineGate, { children: h(PublicHostBoundary, { lookup, pathname: "/", children: workspace }) });
}
function online() {
  state.connection = "online";
  for (const fn of state.listeners) fn("online");
}
function progress() {
  expect(el.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
  expect(el.textContent).toBe("RetailLoading workspace…");
  expect(el.querySelector(".animate-ping,button")).toBeNull();
  return el.querySelector("[data-web-startup]")!.outerHTML;
}

it("overlaps only anonymous routing with the heartbeat and keeps one presentation through permission, data and settings gates", async () => {
  let resolve!: (config: typeof pos) => void;
  state.read.mockReturnValue(new Promise<typeof pos>(done => { resolve = done; }));
  await act(async () => root.render(h(Startup)));
  const initial = progress();
  expect(state.read).toHaveBeenCalledOnce();
  expect(state.staff).not.toHaveBeenCalled();
  await act(async () => online());
  expect(progress()).toEqual(initial);
  expect(state.staff).not.toHaveBeenCalled();
  await act(async () => resolve(pos));
  expect(state.staff).toHaveBeenCalledOnce();
  expect(progress()).toEqual(initial);
  const line = el.querySelector(".till-progress-track");
  for (const phase of ["data", "settings"]) {
    await act(async () => root.render(h(Startup, { phase })));
    expect(progress()).toEqual(initial);
    expect(el.querySelector(".till-progress-track")).toBe(line);
  }
  await act(async () => root.render(h(Startup, { phase: "ready" })));
  expect(el.textContent).toBe("Register");
  expect(state.read).toHaveBeenCalledOnce();
});

it("never starts staff services on a customer host even when routing wins the race", async () => {
  state.read.mockResolvedValue({ member: location.host, redeem: "" });
  await act(async () => root.render(h(Startup)));
  expect(state.staff).not.toHaveBeenCalled();
  await act(async () => online());
  expect(state.read).toHaveBeenCalledOnce();
  expect(state.staff).not.toHaveBeenCalled();
  progress();
});

it.each(["rejection", "disconnect", "expired"])("discards a speculative response on %s and rechecks before mounting staff", async reason => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
  try {
    if (reason === "rejection") state.read.mockRejectedValueOnce(new Error("network"));
    else state.read.mockResolvedValueOnce(pos);
    state.read.mockResolvedValueOnce({ member: location.host, redeem: "" });
    await act(async () => root.render(h(Startup)));
    if (reason === "disconnect") window.dispatchEvent(new Event("offline"));
    if (reason === "expired") controller.abort();
    await act(async () => online());
    expect(state.read).toHaveBeenCalledTimes(2);
    expect(state.staff).not.toHaveBeenCalled();
  } finally { timeout.mockRestore(); }
});

it("keeps a real host failure closed and retries with a fresh read, including an already-online start", async () => {
  state.connection = "online";
  state.read.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(pos);
  await act(async () => root.render(h(Startup)));
  expect(state.staff).not.toHaveBeenCalled();
  expect(el.querySelector('[role="progressbar"]')).toBeNull();
  expect(el.querySelector("button")?.textContent).toContain("Try again");
  await act(async () => el.querySelector("button")!.click());
  expect(state.read).toHaveBeenCalledTimes(2);
  expect(state.staff).toHaveBeenCalledOnce();
  progress();
});

it("offers recovery on a stalled heartbeat and never unlocks the staff view by timeout", async () => {
  vi.useFakeTimers();
  state.read.mockResolvedValue(pos);
  await act(async () => root.render(h(Startup)));
  await act(async () => { vi.advanceTimersByTime(15_000); });
  expect(el.querySelector("button")?.textContent).toContain("Try again");
  expect(el.querySelector('[role="progressbar"]')).toBeNull();
  expect(state.staff).not.toHaveBeenCalled();
});
