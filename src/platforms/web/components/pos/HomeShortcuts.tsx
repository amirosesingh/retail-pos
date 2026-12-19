import { useHomeMotion } from "./use-home-motion";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/pos-auth";
import { useVisibility } from "@/lib/ui-visibility";
import { canSeeNavigationItem, navGroups } from "./nav-config";
import "./home-overview.css";

const paths = ["/dashboard", "/all-shops", "/analytics"];
// The requested URL changes before the next report mounts. Keep the tab
// bound to the rendered page until the router actually replaces it.
export function HomeShortcuts({
  page = "/stores",
  onSwitch,
}: {
  page?: "/dashboard" | "/all-shops" | "/analytics" | "/stores";
  onSwitch?: (target: string) => void;
}) {
  const { can, isAdmin } = useAuth();
  const { visibleRoute } = useVisibility();
  const items = (navGroups.find((g) => g.id === "company")?.items ?? [])
    .filter(
      (item) => paths.includes(item.to) && canSeeNavigationItem(item, can, isAdmin, visibleRoute),
    )
    .sort((a, b) => paths.indexOf(a.to) - paths.indexOf(b.to));
  const index = items.findIndex((item) => item.to === page);
  const { nav, begin, allowMotion } = useHomeMotion(page, index, items.length);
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
            tabIndex={-1}
            className={style + " bg-card text-primary shadow-sm"}
          >
            {content}
            <i className="home-ink" aria-hidden />
          </span>
        ) : (
          <Link
            key={item.to}
            aria-label={label}
            to={item.to}
            preload="render"
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
              onSwitch?.(item.to);
              begin(item.to, i);
            }}
            viewTransition={allowMotion && index >= 0}
            draggable={false}
            className={style + " text-muted-foreground hover:bg-card/60 hover:text-foreground"}
          >
            {content}
          </Link>
        );
      })}
    </nav>
  );
}
