import { createElement as h, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { useListSearch } from "@/platforms/web/components/pos/ListSearch";
import { ApprovalHistoryPanel } from "@/platforms/web/components/pos/ApprovalHistoryPanel";

vi.mock("@/lib/pos-auth", () => ({
  useAuth: () => ({ user: { staffId: "reviewer" }, isAdmin: false }),
}));
vi.mock("@/lib/authorization-client", () => ({ listApprovalHistory: vi.fn() }));
vi.mock("@/lib/pos-caller-auth", () => ({ getPosCallerAuth: vi.fn() }));
vi.mock("@/core/api/db-query", () => ({ routedQueryWithSource: vi.fn() }));
vi.mock("@/core/local-db/db-mode", () => ({ effectiveDatabaseMode: () => "cloud" }));
vi.mock("@/lib/management-device", () => ({ isManagementDevice: () => false }));

function Search({ rows, collapsible }: { rows: string[]; collapsible: boolean }) {
  const list = useListSearch(
    rows,
    { Campaign: (name) => name },
    { scope: "branch", name: "Clearance", collapsible },
  );
  return h(Fragment, null, list.toggle, list.controls, ...list.results);
}

describe("Marketing search and inline approval history", () => {
  it("keeps existing campaigns visible behind a single collapsed search control", () => {
    const html = renderToStaticMarkup(h(Search, { rows: ["Summer"], collapsible: true }));
    expect(html).toContain("Summer");
    expect(html).toContain('aria-label="Search clearance"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("<input");
  });
  it("omits both controls when no campaign exists", () => {
    expect(renderToStaticMarkup(h(Search, { rows: [], collapsible: true }))).toBe("");
  });
  it("keeps ordinary list search available even when the results are empty", () => {
    expect(renderToStaticMarkup(h(Search, { rows: [], collapsible: false }))).toContain(
      'type="search"',
    );
  });
  it("mounts history inside the page with reviewer scope and no dialog", () => {
    const html = renderToStaticMarkup(
      h(ApprovalHistoryPanel, { revision: 0, storeId: "a", stores: [], allBranches: false }),
    );
    expect(html).toContain('<section aria-label="Approval history"');
    expect(html).toContain("Only bills you approved");
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("No completed approvals");
  });
});
