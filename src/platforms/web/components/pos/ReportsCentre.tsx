import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Search, X } from "lucide-react";
import type { NavItem } from "./nav-config";
import "./reports.css";

const sections = [
  { name: "Sales & payments", tone: "sales", paths: ["/reports/daily", "/reports/sales", "/reports/voids", "/reports/coupons"] },
  { name: "Stock & catalogue", tone: "stock", paths: ["/reports/inventory", "/reports/stock", "/reports/catalog"] },
  { name: "Business performance", tone: "business", paths: ["/reports/business", "/reports/analytics"] },
  { name: "Activity & audit", tone: "activity", paths: ["/reports/activity", "/reports/history", "/reports/notifications", "/alerts", "/audit"] },
];

export function ReportsCentre({ permitted }: { permitted: NavItem[] }) {
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/);
  const grouped = sections.map(section => ({
    ...section,
    items: section.paths.flatMap(path => permitted.filter(item => {
      const text = [section.name, item.label, item.blurb, item.keywords].join(" ").toLowerCase();
      return item.to === path && terms.every(term => text.includes(term));
    })),
  })).filter(section => section.items.length);
  return (
    <div className="pos-page-container report-workspace reports-centre">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div><h1 className="text-2xl font-semibold tracking-tight">Reports</h1>
          <p className="mt-1 text-sm text-muted-foreground">Sales, stock, performance and activity</p></div>
        {permitted.length > 0 && <div className="report-finder">
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <input type="search" aria-label="Find a report" placeholder="Find a report" value={query} onChange={e => setQuery(e.target.value)} />
          {query && <button type="button" aria-label="Clear search" onClick={() => setQuery("")}><X className="size-4" /></button>}
        </div>}
      </header>
      {grouped.map(section => <section key={section.name} data-tone={section.tone} aria-label={section.name}>
        <h2 className="mb-3 flex items-center gap-2 font-semibold">{section.name} <span className="report-count">{section.items.length}</span></h2>
        <div className="report-links">{section.items.map(item =>
          <Link key={item.to} to={item.to} className="report-link section-hub-link">
            <span className="report-glyph"><item.icon className="size-5" aria-hidden /></span>
            <span className="min-w-0"><span className="block text-sm font-semibold">{item.label}</span>
              <span className="mt-1 block text-xs leading-5 text-muted-foreground">{item.blurb}</span></span>
            <ChevronRight aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />
          </Link>)}</div>
      </section>)}
      {!grouped.length && <p role="status" className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
        {permitted.length ? "No reports match your search." : "No reports are available for this account."}
      </p>}
    </div>
  );
}
