import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ChevronLeft, Info, Search, X } from "lucide-react";
import { SettingsLink, SettingsShell } from "@/platforms/web/components/pos/settings/SettingsShell";
import {
  matchSettings,
  routeOf,
  searchOf,
  useSettingsNav,
} from "@/platforms/web/components/pos/settings/use-settings-nav";
import { DetailTip } from "@/components/ui/detail-tip";
import { Input } from "@/components/ui/input";
import {
  settingsCard,
  SETTINGS_CATEGORIES,
  type SettingsCard,
  type SettingsCategoryId,
} from "@/lib/settings-catalog";

/** `section` and `card` are legacy deep links; `beforeLoad` forwards them. */
type Search = { cat?: SettingsCategoryId; section?: string; card?: string };

const CATEGORY_IDS = SETTINGS_CATEGORIES.map((c) => c.id) as string[];

export const Route = createFileRoute("/settings/")({
  validateSearch: (search: Record<string, unknown>): Search => {
    const cat = search["cat"];
    const section = search["section"];
    const card = search["card"];
    return {
      ...(typeof cat === "string" && CATEGORY_IDS.includes(cat)
        ? { cat: cat as SettingsCategoryId }
        : {}),
      ...(typeof section === "string" && section ? { section } : {}),
      ...(typeof card === "string" && card ? { card } : {}),
    };
  },
  // Older links used ?section=tax or ?card=tax — both now open the real page.
  beforeLoad: ({ search }) => {
    const raw = search as Record<string, unknown>;
    const legacy = typeof raw["card"] === "string" ? raw["card"] : raw["section"];
    if (typeof legacy !== "string" || !legacy) return;
    if (legacy === "access") throw redirect({ to: "/staff", search: { tab: "policies" }, replace: true });
    const card = settingsCard(legacy);
    if (!card) throw redirect({ to: "/settings", search: {} });
    throw redirect({
      to: routeOf(card) as never,
      search: searchOf(card) as never,
      replace: true,
    });
  },
  head: () => ({
    meta: [
      { title: "Settings — Retail" },
      {
        name: "description",
        content:
          "Every POS configuration area in one window: terminal and display, receipts and printing, tax and pricing, payments, bookings, sync and health checks.",
      },
      { property: "og:title", content: "Settings — Retail" },
      {
        property: "og:description",
        content: "All register configuration in one responsive settings window.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SettingsHome,
});

function SettingsTile({ card }: { card: SettingsCard }) {
  return (
    <div className="flex min-w-0 items-center rounded-xl border border-border/80 bg-card pr-1.5 shadow-xs transition-colors hover:border-primary/50 focus-within:border-primary/50">
      <SettingsLink
        card={card}
        className="flex min-w-0 flex-1 items-center gap-3 self-stretch rounded-xl p-3 text-sm font-medium leading-snug focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[color-mix(in_oklab,var(--settings-accent)_10%,transparent)]">
          <card.icon className="size-5" aria-hidden />
        </span>
        <span className="min-w-0 break-words">{card.label}</span>
      </SettingsLink>
      <DetailTip
        label={`About ${card.label}`}
        detail={card.blurb}
        className="grid size-10 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Info className="size-4.5 text-muted-foreground!" aria-hidden />
      </DetailTip>
    </div>
  );
}

function SettingsHome() {
  const navigate = useNavigate({ from: "/settings/" });
  const { cat } = Route.useSearch();
  const { cards, categories } = useSettingsNav();
  const [query, setQuery] = useState("");
  const term = query.trim();
  const results = term ? matchSettings(cards, term) : cards;
  const category = categories.find((group) => group.id === cat);
  const groups = categories.flatMap((group) => {
    if (!term && category && group !== category) return [];
    const matches = group.label.toLowerCase().includes(term.toLowerCase()) ? cards : results;
    const items = matches.filter((card) => card.category === group.id);
    return items.length ? [{ group, items }] : [];
  });

  return (
    <SettingsShell home>
      <div className="pos-page-container">
        <header className="sticky top-0 z-20 -mx-4 flex flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            {category && (
              <button
                type="button"
                aria-label="Back to Settings"
                onClick={() => void navigate({ search: {} })}
                className="grid size-10 shrink-0 place-items-center rounded-lg hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronLeft className="size-5" aria-hidden />
              </button>
            )}
            <h1 className="text-2xl font-semibold tracking-tight">
              {category && !term ? category.label : "Settings"}
            </h1>
          </div>
          {cards.length > 0 && (
            <div className="relative w-full sm:w-80">
              <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search settings"
                aria-label="Search settings"
                className="h-10 rounded-xl pl-9 pr-10"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQuery("")}
                  className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-xl text-muted-foreground hover:text-foreground"
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </div>
          )}
        </header>
        {groups.map(({ group, items }) => (
          <section key={group.id} data-settings-category={group.id} aria-label={group.label}>
            {(!category || term) && (
              <h2 className="mb-3 text-base font-semibold tracking-tight">{group.label}</h2>
            )}
            <div className="settings-menu-grid grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3 2xl:grid-cols-4">
              {items.map((card) => <SettingsTile key={card.id} card={card} />)}
            </div>
          </section>
        ))}
        {!groups.length && (
          <p role="status" className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
            {cards.length ? "No settings match your search." : "No settings are available with your current permissions."}
          </p>
        )}
      </div>
    </SettingsShell>
  );
}
