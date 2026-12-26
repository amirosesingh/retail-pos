import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StaffPermissionsPanel } from "@/routes/staff";

const scope = vi.hoisted(() => ({ allowed: false, settings: false, tab: "accounts", loaded: [] as string[] }));
vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({
  isAdmin: false, can: (key: string) => key === "can_manage_staff" ? scope.allowed : scope.settings,
}) }));
vi.mock("@/lib/pos-store", () => ({ usePos: () => ({ currentStore: { id: "branch-a", name: "test" } }) }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({visibleRoute: () => true}) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({}), useSearch: () => ({ tab: scope.tab }), Link: () => null,
}));
vi.mock("@/platforms/web/components/pos/AppShell", () => ({ AppShell: () => null }));
vi.mock("@/platforms/web/components/admin/StaffManager", () => {
  scope.loaded.push("accounts"); return { StaffManager: () => createElement("p", null, "synthetic accounts") };
});
vi.mock("@/platforms/web/components/admin/RoleManager", () => {
  scope.loaded.push("roles"); return { RoleManager: () => createElement("p", null, "synthetic roles") };
});
vi.mock("@/platforms/web/components/pos/settings/AuthorizationRulesPanel", () => {
  scope.loaded.push("approvals"); return { AuthorizationRulesPanel: () => createElement("p", null, "synthetic approvals") };
});
vi.mock("@/routes/settings.rules", () => {
  scope.loaded.push("policies"); return { RulesSettings: () => createElement("p", null, "synthetic policies") };
});

it("does not import admin editors before authorization and reveals only the requested tab", async () => {
  const render = () => renderToStaticMarkup(createElement(StaffPermissionsPanel));
  expect(render()).not.toContain("synthetic");
  expect(scope.loaded).toEqual([]);
  scope.allowed = true;
  scope.tab = "approvals";
  expect(render()).not.toContain("Approver rules</button>");
  expect(scope.loaded).toEqual([]);
  for (const tab of ["accounts","roles","approvals","policies"]) {
    scope.tab = tab;
    scope.settings = tab === "approvals" || tab === "policies";
    const initial = render();
    expect(initial).toContain('role="status"');
    await vi.waitFor(() => expect(render()).toContain(`synthetic ${tab}`));
    expect(scope.loaded.at(-1)).toBe(tab);
  }
  scope.allowed = false;
  expect(render()).not.toContain("synthetic");
});
