import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SectionHub } from "@/platforms/web/components/pos/SectionHub";
import { navGroups } from "@/platforms/web/components/pos/nav-config";
import { matchesInventorySearch } from "../inventory-page-search";

const access = vi.hoisted(() => ({ flags: new Set<string>(), hidden: new Set<string>() }));
vi.mock("@/lib/pos-auth", () => ({
  useAuth: () => ({ isAdmin: false, can: (flag: string) => access.flags.has(flag) }),
}));
vi.mock("@/lib/ui-visibility", () => ({
  useVisibility: () => ({ visibleRoute: (to: string) => !access.hidden.has(to) }),
}));
vi.mock("@/platforms/web/components/pos/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => createElement("a", { href: to }, children),
}));

function renderHub(flags: string[], hidden: string[] = []) {
  access.flags = new Set(flags);
  access.hidden = new Set(hidden);
  return renderToStaticMarkup(createElement(SectionHub, { groupId: "inventory" }));
}

describe("Inventory directory", () => {
  it("lists every current inventory tool once, including the existing catalog", () => {
    const items = navGroups.find(group => group.id === "inventory")!.items;
    const html = renderHub(items.flatMap(item => item.flag ? [item.flag] : []));
    const paths = Array.from(html.matchAll(/href="([^"]+)"/g), match => match[1]);
    expect(paths.sort()).toEqual(items.map(item => item.to).sort());
    expect(paths).toContain("/inventory");
    expect(html.match(/<section/g)).toHaveLength(3);
    expect(html).not.toContain("report-count");
  });

  it("keeps visibility and action permissions together and omits empty groups", () => {
    const html = renderHub(["can_create_transfer", "can_receive_purchase_order"], ["/transfers", "/suppliers", "/purchasing"]);
    expect(html).toContain('href="/requests"');
    expect(html.match(/<section/g)).toHaveLength(1);
    for (const path of ["/inventory", "/transfers", "/purchasing", "/suppliers", "/receiving"])
      expect(html).not.toContain('href="' + path + '"');
  });

  it("shows an empty state without exposing tool names to a restricted account", () => {
    const html = renderHub([]);
    expect(html).toContain("No inventory pages are available");
    expect(html).not.toMatch(/href=|type="search"|<section/);
  });

  it("matches every term across fields, independent of order and case", () => {
    expect(matchesInventorySearch("  NORTH   004  ", "GRN-0048", "Northpoint Sports")).toBe(true);
    expect(matchesInventorySearch("north sent", "GRN-0048", "Northpoint Sports")).toBe(false);
    expect(matchesInventorySearch(" ", undefined)).toBe(true);
  });
});
