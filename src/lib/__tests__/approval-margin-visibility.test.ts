import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorizationRequest } from "../authorization";
import { ApprovalMargin } from "@/platforms/web/components/pos/ApprovalMargin";

const access = vi.hoisted(() => ({
  permissions: new Set<string>(), route: true, columns: true, ready: true, shop: "A",
}));
vi.mock("@/lib/pos-auth", () => ({
  useAuth: () => ({ user: { staffId: "m" }, can: (key: string) => access.permissions.has(key) }),
}));
vi.mock("@/lib/ui-visibility", () => ({
  useVisibility: () => ({
    visible: () => access.columns, visibleRoute: () => access.route, hidden: {}, role: "manager",
  }),
}));
vi.mock("@/lib/pos-store", () => ({
  usePos: () => ({
    ready: access.ready, currentStore: { id: access.shop },
    state: {
      currentStoreId: access.shop, settings: { integrations: {} },
      products: [{ id: "p", sku: "001", cost: 10 }], stores: [], transfers: [],
    },
  }),
}));
vi.mock("@/lib/branch-policy", () => ({ createCatalogueVisibility: () => () => true }));
vi.mock("@/lib/currency", () => ({ formatMoney: (n: number) => n.toFixed(2) }));
vi.mock("@/lib/authorization", () => ({ ticketDiscounts: () => [] }));

function render(status = "pending") {
  const row = {
    status, storeId: "A", payload: {},
    snapshot: {
      storeId: "A", subtotal: 20, discount: 0, total: 20, tax: 0, serviceCharge: 0,
      lines: [{ sku: "001", qty: 1, unitPrice: 20 }],
    },
  } as unknown as AuthorizationRequest;
  return renderToStaticMarkup(createElement(ApprovalMargin, { row, total: 16 }));
}

describe("approval margin disclosure", () => {
  beforeEach(() => {
    access.permissions = new Set(["can_view_cost_margin", "can_view_inventory"]);
    access.columns = access.route = access.ready = true;
    access.shop = "A";
  });

  it("shows the estimated amount and percentage to an eligible reviewer", () => {
    expect(render()).toContain("6.00 · 37.5%");
    expect(render("approved")).toBe("");
  });

  it.each(["can_view_cost_margin", "can_view_inventory"])("does not render without %s", key => {
    access.permissions.delete(key);
    expect(render()).toBe("");
  });

  it("respects hidden pages and hidden cost controls", () => {
    access.route = false;
    expect(render()).toBe("");
    access.route = true;
    access.columns = false;
    expect(render()).toBe("");
  });

  it("does not substitute another branch or an unready catalogue", () => {
    access.shop = "B";
    expect(render()).toContain("Unavailable");
    access.shop = "A";
    access.ready = false;
    expect(render()).toContain("Unavailable");
  });
});
