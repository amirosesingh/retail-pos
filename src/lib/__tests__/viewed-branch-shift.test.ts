import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ store: "b", data: null as unknown, success: false, error: false, options: null as unknown as { queryFn: () => unknown; queryKey: unknown[]; enabled: boolean } }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: unknown) => { state.options = options as typeof state.options; return { data: state.data, isSuccess: state.success, isError: state.error, refetch: vi.fn() }; } }));
vi.mock("@/core/api/pos-db", () => ({ loadActiveShift: vi.fn() }));
vi.mock("@/lib/pos-store", () => ({ money: (v: number) => `RM ${v}`, usePos: () => ({ currentStore: { id: state.store, name: `Shop ${state.store}` }, activeShift: { storeId: "a", openedAt: "2026-10-19T01:00:00Z", openingFloat: 123 }, shiftChecked: true }) }));
const access = vi.hoisted(() => ({ manage: true, page: true }));
vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({
  user: { staffId: "admin" },
  can: (flag: string) => flag === "can_open_shift" || (access.manage && flag === "can_close_shift"),
}) }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({ visibleRoute: () => access.page }) }));
// Include the portal contents in the server render to check the trigger and the panel.
vi.mock("@/components/ui/popover", () => ({
  Popover: "section", PopoverTrigger: ({ children }: { children: unknown }) => children, PopoverContent: "aside",
}));
vi.mock("@tanstack/react-router", () => ({ Link: "a" }));
vi.mock("@/lib/active-branch", () => ({ activeBranchId: () => "a" }));
vi.mock("@/lib/session-epoch", () => ({ sessionEpoch: () => 7 }));
vi.mock("@/lib/shift-hours", () => ({ shiftDuration: () => "1 hour" }));
vi.mock("@/lib/sync-engine", () => ({ subscribeDataChange: vi.fn() }));
import { BranchShiftIndicator } from "@/platforms/web/components/pos/BranchShiftIndicator";
import { loadActiveShift } from "@/core/api/pos-db";
const render = () => renderToString(createElement(BranchShiftIndicator));
beforeEach(() => { state.store = "b"; state.data = null; state.success = false; state.error = false; access.manage = true; access.page = true; vi.clearAllMocks(); });
it("reads the selected branch without displaying the terminal branch shift", () => {
 state.data = { storeId: "b", openedAt: "2026-10-19T02:00:00Z", openingFloat: 456 }; state.success = true;
 const html = render(); expect(html).toContain("Shop b"); expect(html).toContain("RM 456"); expect(html).not.toContain("RM 123");
 state.options.queryFn(); expect(loadActiveShift).toHaveBeenCalledWith("b");
 expect(state.options.queryKey).toEqual(["viewed-branch-shift", 7, "admin", "b"]);
});
it("does not claim a selected shop is closed while loading or disconnected", () => {
 expect(render()).toContain("Checking the open shift"); state.error = true;
 const html = render(); expect(html).toContain("Shift status unavailable"); expect(html).not.toContain("No shift open"); expect(html).not.toContain("RM 123");
});
it("reuses the trading shift on the terminal branch without a duplicate query", () => {
 state.store = "a"; expect(render()).toContain("RM 123"); expect(state.options.enabled).toBe(false);
});
it("rejects a stale shift belonging to a different branch", () => {
 state.data = { storeId: "a", openedAt: "2026-10-19T02:00:00Z", openingFloat: 999 };
 expect(render()).not.toContain("RM 999");
});

it("shows one icon with the opening time in its accessible name and keeps the amounts in details", () => {
  state.store = "a";
  const html = render();
  const button = html.match(/<button[^>]*>[\s\S]*?<\/button>/)?.[0];
  expect(button).toContain('aria-label="Shift open · Shop a · Opened');
  expect(button).not.toContain("RM 123");
  expect(button?.replace(/<[^>]*>/g, "")).toBe("");
  expect(html).toContain("Shift management");
  expect(html).toContain("RM 123");
});

it.each([[false, true], [true, false]])("requires route permission %s and page visibility %s", (manage, page) => {
  state.store = "a";
  access.manage = manage;
  access.page = page;
  const html = render();
  expect(html).not.toContain("Shift management");
  expect(html).toContain("Shift open");
});

it("does not display an open indicator after a verified close or an empty read", () => {
  state.success = true;
  for (const data of [null, { storeId: "b", status: "CLOSED" }, { storeId: "b", closedAt: "2026-10-19T12:00:00Z" }]) {
    state.data = data;
    expect(render()).toBe("");
  }
});

it("identifies cached results and closing states without claiming a fresh open shift", () => {
  state.data = { storeId: "b", state: "CASH_COUNT_REQUIRED", cashier: "Mira", openedAt: "2026-10-19T02:00:00Z", openingFloat: 0 };
  state.success = true;
  expect(render()).toContain("Shift closing");
  state.error = true;
  const html = render();
  expect(html).toContain("Reconnecting");
  expect(html).toContain("last known");
  expect(html).toContain("RM 0");
  expect(html).toContain("Mira");
});

