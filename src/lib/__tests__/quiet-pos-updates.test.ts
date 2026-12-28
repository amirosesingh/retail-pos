import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
const platform = vi.hoisted(() => ({ terminal: false, local: false, health: null as null | { cloud: boolean; local: boolean } }));
vi.mock("@/platform-config/platform", () => ({ isTerminalApp: () => platform.terminal, isAndroid: () => false }));
vi.mock("@/core/activation/connection-health",()=>({connectivity:()=>"online",lastHealth:()=>platform.health,subscribeConnectivity:()=>()=>{},subscribeHealth:()=>()=>{}}));
vi.mock("@/lib/live-mode",()=>({isOnlineOnly:()=>!platform.local}));
vi.mock("@/components/shared/EmergencyAccessLink",()=>({EmergencyAccessLink:()=>"Emergency access"}));
import { TillLoader } from "@/components/shared/TillLoader";
import { retainUnchangedFields } from "../live-state";
describe("quiet POS updates",()=>{
  it("keeps the Windows boot markup identical until its first SQL snapshot arrives", () => {
    const initial = { compact: true, message: "Checking SQL", startupDatabase: null };
    const server = renderToStaticMarkup(h(TillLoader, initial));
    try {
      platform.terminal = platform.local = true;
      expect(renderToStaticMarkup(h(TillLoader, initial))).toBe(server);
      expect(renderToStaticMarkup(h(TillLoader, { ...initial, startupDatabase: { enabled:true, connected:true } })))
        .toContain("Local SQL Server, Connected");
    } finally { platform.terminal = platform.local = false; }
  });
  it("removes deleted snapshot fields while retaining unrelated references",()=>{
    const previous: { products: { id: string }[]; removed?: string } = {products:[{id:"one"}],removed:"old"};
    const next=retainUnchangedFields(previous,{products:[{id:"one"}]});
    expect(next).not.toHaveProperty("removed");
    expect(next.products).toBe(previous.products);
  });
  it("uses one indeterminate horizontal line without a card or spinner on the full-page loader",()=>{
    const html=renderToStaticMarkup(h(TillLoader));
    expect(html.match(/role="progressbar"/g)).toHaveLength(1);
    expect(html).toContain('class="till-progress-track"');
    expect(html).not.toMatch(/till-panel|bg-card|<circle|Try again/);
    expect(html).not.toContain("aria-valuenow");
    expect(html).not.toContain("Central database");
    expect(html).not.toContain("Connected");
    expect(html).not.toContain("Local SQL Server");
  });
  it("preserves the verified connection state for native terminals", () => {
    platform.terminal = true;
    platform.health = { cloud: true, local: false };
    try {
      const html = renderToStaticMarkup(h(TillLoader));
      expect(html).toContain("Central database");
      expect(html).toContain("Connected");
      expect(html).not.toContain("Local SQL Server");
    } finally { platform.terminal = false; platform.health = null; }
  });
  it("shows separate verified results for Windows without treating an unknown as a failure", () => {
    platform.terminal = platform.local = true;
    try {
      const pending = renderToStaticMarkup(h(TillLoader));
      expect(pending.match(/Checking…/g)).toHaveLength(2);
      expect(pending.match(/till-connecting/g)).toHaveLength(2);
      expect(pending).not.toMatch(/Connected|Disconnected|Emergency access/);
      for (const cloud of [false, true]) for (const local of [false, true]) {
        platform.health = { cloud, local };
        const html = renderToStaticMarkup(h(TillLoader));
        expect(html.replace(/<[^>]+>/g, "")).not.toMatch(/Central database|Local SQL Server|Connected|Disconnected/);
        expect(html.match(/role="img"/g)).toHaveLength(2);
        expect(html.match(/Connected|Disconnected/g)).toEqual([cloud,local].map(ok => ok ? "Connected" : "Disconnected"));
        expect(html.match(/text-(?:emerald|red)-700/g)).toEqual([cloud,local].map(ok => ok ? "text-emerald-700" : "text-red-700"));
        expect(html.includes("Emergency access")).toBe(!local);
      }
    } finally { platform.terminal = platform.local = false; platform.health = null; }
  });
  it("keeps controlled startup blocked without fake progress or retry",()=>{
    const html=renderToStaticMarkup(h(TillLoader,{startup:{active:false,message:"Recovery needs attention",notice:"Saved records are intact"}}));
    expect(html).toContain("Recovery needs attention");expect(html).not.toContain('role="progressbar"');expect(html).not.toContain("Try again");
    const active=renderToStaticMarkup(h(TillLoader,{startup:{active:true,message:"Downloading",detail:"42 rows saved locally"}}));
    expect(active).toContain('role="progressbar"');expect(active).not.toContain('aria-valuenow');expect(active).toContain("42 rows saved locally");
  });
  it("does not show a global progress strip after login or reload routes on resume",()=>{
    expect(readFileSync("src/platforms/web/components/pos/AppShell.tsx","utf8")).not.toContain("<DataProgress");
    const root=readFileSync("src/routes/__root.tsx","utf8");
    const recovery=root.slice(root.indexOf("const recover = (event: Event) =>"),root.indexOf("// Coalesce a committed sync page"));
    expect(recovery).not.toContain("router.invalidate()");
    expect(recovery).toContain('refreshResumedQueries(queryClient, event.type === CONNECTIVITY_RESTORED_EVENT)');
    expect(root).toContain("createLiveQueryRefresh(queryClient");
    expect(root).toContain("subscribeDataChange(change => refresh.change(change))");
    expect(readFileSync("src/lib/live-query-refresh.ts","utf8")).toContain("queryReadsChangedTables(query.meta, tables)");
  });
  it("does not recreate state when a background snapshot has no changes",()=>{
    const previous={products:[{id:"one",price:10}],members:[{id:"member"}],settings:{theme:"emerald"}};
    expect(retainUnchangedFields(previous,structuredClone(previous))).toBe(previous);
  });
  it("updates changed values without replacing unrelated slices or mutating the previous state",()=>{
    const previous={products:[{id:"one",price:10}],members:[{id:"member"}],settings:{theme:"emerald"}};
    const incoming=structuredClone(previous);incoming.products[0].price=12;
    const next=retainUnchangedFields(previous,incoming);
    expect(next.products[0].price).toBe(12);
    expect(next.members).toBe(previous.members);
    expect(next.settings).toBe(previous.settings);
    expect(previous.products[0].price).toBe(10);
    expect(retainUnchangedFields(previous,{...incoming,products:[]}).products).toEqual([]);
  });
});
