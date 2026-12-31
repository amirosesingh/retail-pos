import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { lazy, Suspense, useContext, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft, ArrowLeftRight, Boxes, ChevronRight, ClipboardCheck, ClipboardList,
  Gift, ListPlus, ReceiptText, Search, ShoppingCart, Truck, X, type LucideIcon,
} from "lucide-react";
import { matchesInventorySearch } from "@/lib/inventory-page-search";
import { useVisibility } from "@/lib/ui-visibility";
import { useAuth } from "@/lib/pos-auth";
import { WholesalePreview } from "./wholesale-context";
import type { NavItem } from "./nav-config";
import "./reports.css";
import "./inventory-operations.css";

const WholesaleTill = lazy(() => import("./WholesaleTill"));
const WholesaleConnected = lazy(() => import("./WholesaleConnected"));
const WholesaleWorkspace = lazy(() => import("./WholesaleWorkspace"));

const tools = {
  "/inventory-hub": [ReceiptText, "Wholesale invoices and inter-cluster delivery orders."],
  "/inventory": [Boxes, "Browse products, prices and stock levels."],
  "/stock-operations": [ClipboardList, "Count stock, review differences and post adjustments."],
  "/sponsorship": [Gift, "Request, issue and track sponsored items."],
  "/purchasing": [ShoppingCart, "Enter invoices and receive supplier orders."],
  "/suppliers": [Truck, "Manage contacts, tax details and payment terms."],
  "/receiving": [ClipboardCheck, "Count and confirm incoming branch deliveries."],
  "/requests": [ListPlus, "Ask for stock and follow requests from other shops."],
  "/transfers": [ArrowLeftRight, "Dispatch stock and track branch transfers."],
} satisfies Record<string, [LucideIcon, string]>;

type Tool = keyof typeof tools;
const sections: { name: string; tone: string; paths: Tool[] }[] = [
  { name: "Catalogue & stock", tone: "stock", paths: ["/inventory", "/stock-operations", "/sponsorship"] },
  { name: "Purchasing & suppliers", tone: "sales", paths: ["/purchasing", "/suppliers", "/inventory-hub"] },
  { name: "Branch movements", tone: "business", paths: ["/requests", "/transfers", "/receiving"] },
];

export function InventorySearch({ label, value, onChange }: {
  label: string; value: string; onChange: (value: string) => void;
}) {
  return <div className="report-finder inventory-finder">
    <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    <input type="search" aria-label={label} placeholder={label} value={value}
      onChange={event => onChange(event.target.value)} />
    {value && <button type="button" aria-label="Clear search" onClick={() => onChange("")}><X className="size-4" /></button>}
  </div>;
}

export function InventoryCentre({ permitted, section }: { permitted: NavItem[]; section?: "wholesale" }) {
  const [search, setSearch] = useState("");
  const { isAdmin, can } = useAuth();
  const preview = useContext(WholesalePreview);
  const nativeTill = typeof window !== "undefined" && !!(window as { pos?: unknown }).pos;
  const enrolled = nativeTill && typeof (window as unknown as {pos:{wholesale?:unknown}}).pos.wholesale === "function";
  const wholesale = isAdmin && can("can_view_inventory") && (preview || !nativeTill || enrolled);
  if (section === "wholesale") return wholesale
    ? <Suspense fallback={<LoadingSkeleton label="Loading wholesale…" className="p-4" />}>
        {preview ? <WholesaleWorkspace data={preview} /> : enrolled ? <WholesaleTill /> : <WholesaleConnected />}
      </Suspense>
    : <p role="alert" className="p-6">Wholesale is unavailable for this account.</p>;
  const groups = sections.map(section => ({
    ...section,
    items: section.paths.flatMap(path => {
      const item: NavItem | undefined = path === "/inventory-hub" && wholesale
        ? { to: path, label: "Wholesale", icon: ReceiptText, keywords: "invoice delivery DO inter cluster stock issue" }
        : permitted.find(entry => entry.to === path);
      const [Icon, description] = tools[path];
      return item && (matchesInventorySearch(search, section.name) ||
        matchesInventorySearch(search, item.label, item.blurb, item.keywords, description))
        ? [{ item, Icon, description }] : [];
    }),
  })).filter(group => group.items.length);

  return <div className="pos-page-container report-workspace reports-centre inventory-centre">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Inventory</h1>
        <p className="mt-1 text-sm text-muted-foreground">Products, purchasing and stock movements</p>
      </div>
      {permitted.length > 0 && <InventorySearch label="Find an inventory page" value={search} onChange={setSearch} />}
    </header>
    {groups.map(group => <section key={group.name} data-tone={group.tone} aria-label={group.name}>
      <h2 className="mb-3 font-semibold">{group.name}</h2>
      <div className="report-links">{group.items.map(({ item, Icon, description }) =>
        <Link key={item.to} to={item.to} search={item.to === "/inventory-hub" ? { section: "wholesale" } : {}}
          className="report-link section-hub-link">
          <span className="report-glyph"><Icon className="size-5" aria-hidden /></span>
          <span className="min-w-0"><span className="block text-sm font-semibold">{item.label}</span>
            <span className="mt-1 block text-xs leading-5 text-muted-foreground">{description}</span></span>
          <ChevronRight aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />
        </Link>)}</div>
    </section>)}
    {!groups.length && <p role="status" className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
      {permitted.length ? "No inventory pages match your search." : "No inventory pages are available for this account."}
    </p>}
  </div>;
}

export function InventoryHeader({ path, title, description, children }: {
  path: Tool; title: string; description: ReactNode; children?: ReactNode;
}) {
  const { visibleRoute } = useVisibility();
  const [Icon] = tools[path];
  return <header className="inventory-heading">
    <div className="inventory-title">
      <span className="inventory-icon"><Icon aria-hidden className="size-6" /></span>
      <div>
        {visibleRoute("/inventory-hub") && <Link to="/inventory-hub" className="inventory-back">
          <ArrowLeft aria-hidden className="size-3.5" /> Inventory
        </Link>}
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
    </div>
    {children && <div className="inventory-buttons">{children}</div>}
  </header>;
}

export function StockMetrics({ values }: {
  values: [label: string, count: number | string, icon: LucideIcon, detail?: string][];
}) {
  return <dl className="stock-metrics">
    {values.map(([label, count, Icon, detail]) => <div key={label}>
      <dt><Icon className="size-4" aria-hidden />{label}</dt>
      <dd className="numeric">{count.toLocaleString()}</dd>
      {detail && <dd className="mt-1 text-xs text-muted-foreground">{detail}</dd>}
    </div>)}
  </dl>;
}
