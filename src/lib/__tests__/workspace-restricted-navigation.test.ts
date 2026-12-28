vi.mock("@/lib/use-sponsorship-totals",()=>({useSponsorshipTotals:()=>({total:0,rows:[],loading:false,error:false})}));
import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PermissionFlag } from "../permissions";
import type { Product, Sale } from "@/core/types/pos-types";
import { pageForRoute, pageEnabled } from "../permission-pages";
import { canSeeNavigationItem, routePermissionForPath } from "@/platforms/web/components/pos/nav-config";
import { shouldOpenRegister } from "../terminal-workspace";
const fixture = vi.hoisted(() => ({ permissions: {} as Record<string, boolean>, hidden: [] as string[], desktop: false, products: [] as Product[], ready: true, sales: [] as Sale[], loading: false, error: "" }));
vi.mock("@/lib/page-data-cache",()=>({pageDataScope:(user:{staffId?:string;permissions?:unknown})=>[user.staffId,user.permissions]}));
vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({ ready:true,user:{staffId:"cashier",role:"cashier",permissions:fixture.permissions},isAdmin: false, isSupervisor: false, isWarehouse: false, can: (key: string) => fixture.permissions[key] === true }) }));
vi.mock("@/lib/pos-store", () => ({ usePos: () => ({ ready: fixture.ready, loadPhase: fixture.ready ? "ready" : "loading", currentStore: { id: "branch-a", name: "Branch A" }, state: { sales: [], products: fixture.products, stores: [{ id: "branch-a", groupId: "shoes" }, { id: "branch-b", groupId: "clothes" }], transfers: [], settings: { integrations: {} } } }) }));
vi.mock("@/lib/management-device", () => ({ isManagementDevice: () => false }));
vi.mock("@/platform-config/platform", () => ({ isElectron: () => fixture.desktop }));
vi.mock("@tanstack/react-router", () => ({ useRouterState: ({ select }: { select: (state: unknown) => unknown }) => select({ location: { pathname: "/" } }), Link: ({ to, children, search, ...props }: { to: string; children: ReactNode; search?: unknown }) => h("a", { ...props, href: to, "data-search": JSON.stringify(search) }, children) }));
vi.mock("@/components/ui/tooltip", () => ({ TooltipProvider: ({ children }: { children: ReactNode }) => children, Tooltip: ({ children }: { children: ReactNode }) => children, TooltipTrigger: ({ children }: { children: ReactNode }) => children, TooltipContent: ({ children }: { children: ReactNode }) => h("span", null, children) }));
vi.mock("@/platforms/web/components/pos/AppShell", () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
// Expose the open popup contents to the server-rendered permission tests.
vi.mock("@/components/ui/dropdown-menu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/dropdown-menu")>();
  const contents = ({ children }: { children: ReactNode }) => children;
  return { ...actual, DropdownMenu: contents, DropdownMenuTrigger: contents, DropdownMenuItem: contents, DropdownMenuContent: contents };
});
vi.mock("@/lib/use-report-sales", () => ({ useReportSales: () => ({ sales: fixture.sales, loading: fixture.loading, error: fixture.error }) }));
vi.mock("@/lib/use-viewed-branch-shift", () => ({ useViewedBranchShift: () => ({ shift: null, checked: true, error: false }) }));
vi.mock("@/platforms/web/components/pos/AnimatedMetric", () => ({ AnimatedMetric: ({ value }: { value: number }) => value }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({ visible: (key: string) => !fixture.hidden.includes(key), visibleRoute }) }));
import { TerminalWorkspaceHome } from "@/platforms/web/components/pos/TerminalWorkspaceHome";
import { SidebarNav } from "@/platforms/web/components/pos/SidebarNav";
const can = (flag: PermissionFlag) => fixture.permissions[flag] === true;
const visibleRoute = (path: string) => {
  const page = pageForRoute(path);
  return !fixture.hidden.includes(path) && (!page || pageEnabled(fixture.permissions, page.id));
};
const render = (collapsed = false) => renderToStaticMarkup(h(SidebarNav, {
  collapsed, canSee: item => canSeeNavigationItem(item, can, false, visibleRoute),
}));
const sale = (total = 10): Sale => ({ id: "sale", receiptNo: "R1", storeId: "branch-a", shiftId: "shift", createdAt: "2026-10-30T12:00:00Z", cashier: "Cashier", lines: [], subtotal: total, discount: 0, tax: 0, total, paid: total, change: 0, method: "cash", memberId: null, pointsEarned: 0 });
beforeEach(() => { fixture.permissions = { can_process_sale: true }; fixture.hidden = []; fixture.desktop = false; fixture.products = []; fixture.ready = true; fixture.sales = []; fixture.loading = false; fixture.error = ""; });
describe("restricted Home and Selling navigation", () => {
  it("limits checkout shortcuts while preserving workspace routes and display preferences", async () => {
    const { SellingShortcuts } = await vi.importActual<typeof import("@/platforms/web/components/pos/SellingShortcuts")>(
      "@/platforms/web/components/pos/SellingShortcuts",
    );
    const shortcuts = (placement: "lookup" | "actions" | "workspace" = "lookup") =>
      renderToStaticMarkup(h(SellingShortcuts, { placement }));
    expect(shortcuts()).not.toContain('href="/receipts"');
    fixture.permissions = { can_view_sales_reports: true, can_view_held_orders: true, can_close_shift: true };
    expect(shortcuts()).toContain('href="/receipts"');
    expect(shortcuts()).not.toContain("Customer Display");
    expect(shortcuts("actions")).toContain("Customer Display");
    expect(shortcuts("actions")).not.toContain("/receipts");
    for (const path of ["/shifts", "/holds"]) {
      expect(shortcuts()).not.toContain(`href="${path}"`);
      expect(shortcuts("workspace")).toContain(`href="${path}"`);
    }
    fixture.hidden = ["register.customerDisplay", "/receipts"];
    expect(shortcuts()).toBe("");
    expect(shortcuts("actions")).toBe("");
    expect(shortcuts("workspace")).toContain('href="/display"');
    fixture.hidden = ["/display"];
    expect(shortcuts("actions")).toBe("");
    expect(shortcuts("workspace")).not.toContain('href="/display"');
  });
  it.each([false, true])("hides Home without dashboard permission, collapsed=%s", collapsed => {
    const html = render(collapsed);
    expect(html).not.toContain('aria-label="Home"');
    expect(html).not.toContain('href="/dashboard"');
    expect(html).toContain('aria-label="Selling"');
    expect(html).toContain('href="/"');
  });
  it("shows Home only when the dashboard action is granted", () => {
    fixture.permissions.can_view_dashboard = true;
    expect(render()).toContain('aria-label="Home"');
    expect(render()).toContain('href="/dashboard"');
    fixture.permissions.can_view_dashboard = false;
    expect(render()).not.toContain('aria-label="Home"');
  });
  it("honours dashboard page visibility even with its action granted", () => {
    fixture.permissions.can_view_dashboard = true;
    fixture.permissions["page:dashboard"] = false;
    expect(render()).not.toContain('aria-label="Home"');
    expect(render()).toContain('aria-label="Selling"');
  });
  it("honours role visibility even when dashboard permission is granted", () => {
    fixture.permissions.can_view_dashboard = true;
    fixture.hidden = ["/dashboard"];
    expect(render()).not.toContain('aria-label="Home"');
  });
  it("does not expose Selling when its page is hidden", () => {
    const page = pageForRoute("/");
    expect(page).toBeDefined();
    fixture.permissions[`page:${page!.id}`] = false;
    expect(render()).not.toContain('aria-label="Selling"');
  });
  it("keeps Windows navigation restrictions and dashboard direct-route permission", () => {
    fixture.desktop = true;
    expect(render()).not.toContain('aria-label="Home"');
    expect(routePermissionForPath("/dashboard")).toBe("can_view_dashboard");
  });
  it("keeps cashier Retail entry distinct from explicit selling and held-bill resume", () => {
    const user = { isAdmin: false, isSupervisor: false, isCashier: true };
    expect(shouldOpenRegister(user)).toBe(false);
    expect(shouldOpenRegister({ ...user, forcedSelling: true })).toBe(true);
    expect(shouldOpenRegister({ ...user, resumeSale: true })).toBe(true);
    expect(shouldOpenRegister({ ...user, bookingFlow: true })).toBe(true);
  });
});

describe("restricted Retail workspace", () => {
  it("matches the Shift Management destination when grants change and respects page visibility", () => {
    const workspace = () => renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(routePermissionForPath("/shifts")).toBe("can_close_shift");
    fixture.permissions.can_open_shift = true;
    expect(workspace()).not.toContain('href="/shifts"');
    fixture.permissions.can_open_shift = false;
    fixture.permissions.can_close_shift = true;
    expect(workspace()).toContain('href="/shifts"');
    fixture.hidden = ["/shifts"];
    expect(workspace()).not.toContain('href="/shifts"');
    fixture.hidden = [];
    fixture.permissions.can_close_shift = false;
    expect(workspace()).not.toContain('href="/shifts"');
  });

  it("groups the four permitted tools once and hides an empty Selling tools menu", () => {
    fixture.permissions = { can_process_sale: true, can_close_shift: true, can_view_held_orders: true, can_view_sales_reports: true };
    const html = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(html).toContain("Selling tools");
    expect(html).not.toContain("selling-shortcuts");
    for (const path of ["/receipts", "/shifts", "/holds", "/display"]) {
      expect(html.split(`href="${path}"`)).toHaveLength(2);
    }
    fixture.hidden = ["/receipts", "/shifts", "/holds", "/display"];
    const restricted = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(restricted).not.toContain("Selling tools");
    expect(restricted).toContain("Sell now");
  });

  it("keeps revenue information inside the same permission and visibility boundary as its total", () => {
    expect(renderToStaticMarkup(h(TerminalWorkspaceHome))).not.toContain("Subtotal before discounts");
    fixture.permissions.can_view_sales_reports = true;
    fixture.sales = [sale()];
    const html = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(html).toContain('aria-label="Today&#x27;s revenue information"');
    expect(html).toContain("Subtotal before discounts");
    expect(html).not.toContain("Less cost of goods sold");
    expect(html).not.toContain("Gross profit");
    fixture.hidden = ["workspace.todayRevenue"];
    expect(renderToStaticMarkup(h(TerminalWorkspaceHome))).not.toContain("Subtotal before discounts");
  });
  it("hides loaded zero trading cards and reveals changed or negative values without extra readers", () => {
    fixture.permissions.can_view_sales_reports = true;
    const zero = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(zero).not.toContain("Today&#x27;s bills");
    expect(zero).not.toContain("Today&#x27;s revenue");
    fixture.sales = [sale()];
    expect(renderToStaticMarkup(h(TerminalWorkspaceHome))).toContain("Today&#x27;s bills");
    expect(renderToStaticMarkup(h(TerminalWorkspaceHome))).toContain("Today&#x27;s revenue");
    fixture.sales = [sale(-10)];
    expect(renderToStaticMarkup(h(TerminalWorkspaceHome))).toContain("Today&#x27;s revenue");
    fixture.sales = [sale(0)];
    const free = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(free).toContain("Today&#x27;s bills");
    expect(free).not.toContain("Today&#x27;s revenue");
  });
  it("keeps loading and failure status outside hidden unconfirmed trading cards", () => {
    fixture.permissions.can_view_sales_reports = true;
    fixture.loading = true;
    expect(renderToStaticMarkup(h(TerminalWorkspaceHome))).toContain("Updating…");
    fixture.loading = false; fixture.error = "Offline";
    expect(renderToStaticMarkup(h(TerminalWorkspaceHome))).toContain("Could not refresh totals");
  });
  it("counts only the selected cluster catalogue in stock cards", () => {
    fixture.permissions.can_view_inventory = true;
    const product = { id: "one", name: "Shoe", sku: "S1", barcode: "S1", category: "Shoes", cost: 5, price: 10, reorderLevel: 2, taxRate: 0, ownerStoreId: "branch-a", stockByStore: { "branch-a": 1 } };
    fixture.products = [product, { ...product, id: "foreign", ownerStoreId: "branch-b" }, { ...product, id: "archived-foreign", ownerStoreId: "branch-b", archived: true }];
    const html = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(html).toMatch(/Active\s*<strong[^>]*>1<\/strong>/);
    expect(html).not.toContain("Archived");
  });
  it.each([false, true])("matches Bill history entry to report access regardless of reprint=%s", reprint => {
    fixture.permissions.can_reprint_bill = reprint;
    const workspace = () => renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(workspace()).not.toContain('href="/receipts"');
    fixture.permissions.can_view_sales_reports = true;
    expect(workspace()).toContain('href="/receipts"');
    fixture.permissions["page:receipts"] = false;
    expect(workspace()).not.toContain('href="/receipts"');
  });
  it("removes hidden card containers so low stock follows shift without empty slots", () => {
    fixture.permissions.can_view_inventory = true;
    fixture.products = [{ id: "low", name: "Low", sku: "L", barcode: "L", category: "Shoes", cost: 5, price: 10, reorderLevel: 2, taxRate: 0, ownerStoreId: "branch-a", stockByStore: { "branch-a": 1 } }];
    const html = renderToStaticMarkup(h(TerminalWorkspaceHome));
    const overview = html.split('aria-label="Workspace overview"')[1].split('</section>')[0];
    expect(overview.match(/flex-\[1_1_13rem\]/g)).toHaveLength(2);
    expect(overview.indexOf("Shift")).toBeLessThan(overview.indexOf("Low stock"));
    fixture.hidden = ["workspace.shiftStatus","workspace.lowStock"];
    expect(renderToStaticMarkup(h(TerminalWorkspaceHome))).not.toContain('aria-label="Workspace overview"');
  });
  it("hides zero stock warnings but retains nonzero stock alerts and loading state", () => {
    fixture.permissions.can_view_inventory = true;
    const loadedEmpty = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(loadedEmpty).not.toContain("Explain low-stock figures");
    fixture.products = [{ id: "zero", name: "Zero", sku: "Z", barcode: "Z", category: "Shoes", cost: 5, price: 10, reorderLevel: 2, taxRate: 0, ownerStoreId: "branch-a", stockByStore: { "branch-a": 0 } }];
    const out = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(out).toContain("Out of stock");
    expect(out).not.toContain("0 negative stock");
    expect(out).not.toContain("0 low stock");
    fixture.ready = false;
    fixture.products = [];
    const loading = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(loading).toContain("Loading branch inventory");
    expect(loading).not.toContain("Explain low-stock figures");
  });
  it("renders the cashier selling link without exposing revenue or reporting actions", () => {
    const html = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(html).toContain("Retail workspace");
    expect(html).toContain("Sell now");
    expect(html).toContain('&quot;sell&quot;:true');
    expect(html).not.toContain("Today's revenue");
    expect(html).not.toContain('href="/receipts"');
  });
  it("does not expose a cart shortcut without selling permission", () => {
    fixture.permissions.can_process_sale = false;
    const html = renderToStaticMarkup(h(TerminalWorkspaceHome));
    expect(html).not.toContain("Sell now");
    expect(html).not.toContain("Open Register POS");
    expect(html).not.toContain('&quot;sell&quot;:true');
  });
});
