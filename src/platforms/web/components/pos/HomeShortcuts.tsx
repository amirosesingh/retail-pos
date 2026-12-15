import { useEffect, useRef } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { canSeeNavigationItem, navGroups } from "./nav-config";
import "./home-overview.css";

const paths = ["/dashboard", "/all-shops", "/analytics"];
export function HomeShortcuts() {
  const { pathname } = useLocation();
  const { can, isAdmin } = useAuth();
  const { visibleRoute } = useVisibility();
  const items = (navGroups.find((g) => g.id === "company")?.items ?? [])
    .filter(
      (item) => paths.includes(item.to) && canSeeNavigationItem(item, can, isAdmin, visibleRoute),
    )
    .sort((a, b) => paths.indexOf(a.to) - paths.indexOf(b.to));
  const index = items.findIndex((item) => item.to === pathname.replace(/\/$/, ""));
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const tabs = nav.current;
    const page = tabs?.closest<HTMLElement>(".home-overview");
    if (!tabs || !page || index < 0) return;
    try {
      const [path, direction] = JSON.parse(sessionStorage.getItem("home-tab-motion") ?? "[]");
      sessionStorage.removeItem("home-tab-motion");
      if (
        path === pathname &&
        typeof page.animate === "function" &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        page.animate(
          [
            { opacity: 0.65, transform: "translateX(" + (direction === 1 ? 28 : -28) + "px)" },
            { opacity: 1, transform: "translateX(0)" },
          ],
          { duration: 230, easing: "ease-out" },
        );
      }
    } catch {
      /* No storage or animation support. */
    }
    const active = tabs.children[index] as HTMLElement;
    if (active)
      tabs.scrollLeft = Math.max(
        0,
        active.offsetLeft - tabs.offsetLeft - (tabs.clientWidth - active.offsetWidth) / 2,
      );
    let start: { x: number; y: number } | null = null;
    function down(e: TouchEvent) {
      start = null;
      if (e.touches.length !== 1 || !(e.target instanceof Element)) return;
      if (
        e.target.closest(
          "a,button,input,textarea,select,nav,table,summary,[role=dialog],[role=region],.home-graph,.recharts-wrapper,.dashboard-swipe-row,[data-radix-scroll-area-viewport]",
        )
      )
        return;
      for (let el: Element | null = e.target; el && el !== page; el = el.parentElement) {
        if (
          el.scrollWidth > el.clientWidth + 1 &&
          /auto|scroll/.test(getComputedStyle(el).overflowX)
        )
          return;
      }
      start = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY };
    }
    function up(e: TouchEvent) {
      const p = start;
      start = null;
      if (!p || e.changedTouches.length !== 1 || e.touches.length) return;
      const dx = e.changedTouches[0]!.clientX - p.x,
        dy = e.changedTouches[0]!.clientY - p.y;
      if (Math.abs(dx) < 70 || Math.abs(dx) < 2 * Math.abs(dy)) return;
      const link = tabs?.children[index + (dx < 0 ? 1 : -1)];
      if (link instanceof HTMLAnchorElement) link.click();
    }
    page.addEventListener("touchstart", down, { passive: true });
    page.addEventListener("touchend", up, { passive: true });
    return () => {
      page.removeEventListener("touchstart", down);
      page.removeEventListener("touchend", up);
    };
  }, [pathname, index, items.length]);
  if (!items.some((_, i) => i !== index)) return null;
  return (
    <nav
      ref={nav}
      aria-label="Home pages"
      className="dashboard-swipe-row no-scrollbar flex min-w-0 max-w-full snap-x gap-1 overflow-x-auto overscroll-x-contain rounded-2xl border bg-muted/60 p-1 lg:ml-auto"
    >
      {items.map((item, i) => {
        const label = item.to === "/dashboard" ? "Live Dashboard" : item.label;
        const compact =
          item.to === "/dashboard"
            ? "Dashboard"
            : item.to === "/analytics"
              ? "Business board"
              : "All shops";
        const content = (
          <>
            <item.icon className="size-4 shrink-0" aria-hidden="true" />
            <span className="home-tab-title">{label}</span>
            <span className="home-tab-short" aria-hidden>
              {compact}
            </span>
          </>
        );
        const style =
          "inline-flex min-h-10 shrink-0 snap-center items-center gap-2 rounded-xl px-3 text-sm font-medium";
        return i === index ? (
          <span
            key={item.to}
            aria-label={label}
            aria-current="page"
            className={style + " bg-card text-primary shadow-sm"}
          >
            {content}
          </span>
        ) : (
          <Link
            key={item.to}
            aria-label={label}
            to={item.to}
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
              try {
                sessionStorage.setItem(
                  "home-tab-motion",
                  JSON.stringify([item.to, i > index ? 1 : -1]),
                );
              } catch {
                /* Navigation works without motion. */
              }
            }}
            className={style + " text-muted-foreground hover:bg-card/60 hover:text-foreground"}
          >
            {content}
          </Link>
        );
      })}
    </nav>
  );
}
