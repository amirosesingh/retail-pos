import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ allowed: true, hidden: "" }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children, preload }: { to: string; children: ReactNode; preload?: string }) => h("a", { href: to, "data-preload": preload }, children) }));
vi.mock("@/lib/pos-auth", () => ({ useAuth: () => ({ isAdmin: false, can: () => fixture.allowed }) }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({ visibleRoute: (path: string) => path !== fixture.hidden }) }));
import { HomeShortcuts } from "@/platforms/web/components/pos/HomeShortcuts";
beforeEach(() => { fixture.allowed = true; fixture.hidden = ""; });
it.each(["/dashboard", "/stores", "/all-shops", "/analytics"] as const)("omits current page %s and retains sibling links", path => {
  const html = renderToStaticMarkup(h(HomeShortcuts, { page: path }));
  expect(html.match(/aria-current="page"/g)?.length ?? 0).toBe(path === "/stores" ? 0 : 1);
  expect(html).not.toContain(`href="${path}"`);
  expect(html).not.toContain('href="/stores"');
  expect(html.match(/data-preload="render"/g)?.length).toBe(path === "/stores" ? 3 : 2);
  for (const sibling of ["/dashboard", "/all-shops", "/analytics"].filter(item => item !== path)) expect(html).toContain(`href="${sibling}"`);
});
it("does not expose links without permission or through a visibility override", () => {
  fixture.allowed = false;
  expect(renderToStaticMarkup(h(HomeShortcuts))).toBe("");
  fixture.allowed = true; fixture.hidden = "/analytics";
  const html = renderToStaticMarkup(h(HomeShortcuts, { page: "/dashboard" }));
  expect(html).not.toContain('href="/analytics"');
  expect(html.match(/data-preload="render"/g)).toHaveLength(1);
});
