// @vitest-environment happy-dom
import { act, createElement as h, useState, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ allowed: true, exportAllowed: true, queries: [] as Array<{ids:string[];from:string;to:string;enabled:boolean}> }));
const branch = { id: "a", code: "A", name: "Fixture shop" };
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => ({ options }), Link: ({children}: {children?: ReactNode}) => h("a", null, children) }));
vi.mock("@/lib/pos-auth", () => ({ useAuthOptional: () => null, useAuth: () => ({ ready:true, user:{staffId:"fixture", storeId:"a"}, can:(right:string) => right === "can_export_reports" ? fixture.exportAllowed : right === "can_view_sales_reports" && fixture.allowed, isAdmin:false, terminalStoreId:"a", canSwitchStores:false }) }));
vi.mock("@/lib/pos-store", () => ({ usePosOptional: () => null, money: String, usePos: () => ({ ready:true, currentStore:branch, state:{ sales:[], shifts:[], settings:{integrations:{}} } }) }));
vi.mock("@/lib/ui-visibility", () => ({ useVisibility: () => ({visibleRoute:()=>true}) }));
vi.mock("@/lib/page-data-cache", () => ({ pageDataScope: () => ["fixture"] }));
vi.mock("@/lib/use-report-sheet", () => ({ useReportSheet: () => vi.fn() }));
vi.mock("@/lib/use-report-sales", () => ({ useReportSales: (_seed:unknown,ids:string[],from:string,to:string,enabled:boolean) => {fixture.queries.push({ids,from,to,enabled});return {sales:[],loading: true,error:""};} }));
vi.mock("@/lib/use-report-shifts", () => ({ useReportShifts: () => ({shifts:[],loading:false,error:""}) }));
vi.mock("@/lib/use-sponsorship-totals", () => ({useSponsorshipTotals:()=>({total:0,loading:false,error:""})}));
vi.mock("@/platforms/web/components/pos/use-sales-view", () => ({useSalesView:()=>({mode:"all",change:vi.fn()})}));
vi.mock("@/platforms/web/components/pos/use-report-visibility", () => ({useReportVisibility:()=>({rules:undefined,error:""})}));
vi.mock("@/platforms/web/components/pos/AppShell", () => ({AppShell:({children}:{children:ReactNode})=>children}));
vi.mock("@/platforms/web/components/pos/DailySalesDetails", () => ({DailyDialog:()=>null,DailyExport:()=>null}));
vi.mock("@/platforms/web/components/pos/ReportBack", () => ({ReportBack:()=>null}));
vi.mock("@/platforms/web/components/pos/SalesView", () => ({SalesView:()=>null}));
vi.mock("@/platforms/web/components/pos/FinancialInfo", () => ({FinancialInfoTip:()=>null}));
vi.mock("@/components/ui/table", () => ({Table:()=>null,TableBody:()=>null,TableCell:()=>null,TableHead:()=>null,TableHeader:()=>null,TableRow:()=>null}));
import { ReportHeader } from "@/platforms/web/components/pos/report-kit";
import { Route as DailyRoute } from "@/routes/reports.daily";

let root: Root; let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  fixture.allowed=true;fixture.exportAllowed=true;fixture.queries=[];
  host=document.body.appendChild(document.createElement("div")); root=createRoot(host);
});
afterEach(async () => { await act(async()=>root.unmount()); host.remove();vi.unstubAllGlobals(); });
function dates() {return [...host.querySelectorAll<HTMLInputElement>('input[type="date"]')];}
function identities() {
  const fields=dates(), ids=fields.map(field=>field.id);
  expect(fields).toHaveLength(2);expect(ids.every(Boolean)).toBe(true);expect(new Set(ids).size).toBe(2);
  expect(fields.map(x=>x.parentElement?.textContent)).toEqual(["From","To"]);
  expect(fields.every(x=>!x.name)).toBe(true);return ids;
}
async function enter(field: HTMLInputElement, value: string) {
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(field,value);
    field.dispatchEvent(new Event("input",{bubbles:true}));field.dispatchEvent(new Event("change",{bubbles:true}));
  });
}
function action(name:string) {return [...host.querySelectorAll<HTMLButtonElement>("button")].find(x=>x.textContent?.trim()===name)!;}

it("keeps unique report date IDs and the existing range/export validation", async()=>{
  const send=vi.fn();
  const Header=()=>{const [from,setFrom]=useState("2027-01-01"),[to,setTo]=useState("2027-01-02");return h(ReportHeader,{title:"Report",subtitle:"Fixture",from,to,onFrom:setFrom,onTo:setTo,onExport:send});};
  await act(async()=>root.render(h(Header)));const ids=identities();
  const button=action("Export Excel");expect(button.disabled).toBe(false);
  await enter(dates()[0]!,"2027-01-03");expect(dates()[0]!.value).toBe("2027-01-03");expect(button.disabled).toBe(true);expect(host.querySelector('[role="alert"]')?.textContent).toContain("end date");
  await enter(dates()[1]!,"2027-01-04");expect(button.disabled).toBe(false);expect(identities()).toEqual(ids);
  await act(async()=>button.click());expect(send).toHaveBeenCalledOnce();
  fixture.exportAllowed=false;await act(async()=>root.render(h(Header)));expect(action("Export Excel")).toBeUndefined();expect(identities()).toEqual(ids);
});

it("preserves the actual Daily Sales date scope, invalid-range gate and stable IDs",async()=>{
  const Daily=DailyRoute.options.component as ComponentType;
  await act(async()=>root.render(h(Daily)));const ids=identities();
  expect(fixture.queries.at(-1)).toMatchObject({ids:["a"],enabled:true});
  await enter(dates()[0]!,"2026-12-01");await enter(dates()[1]!,"2026-12-31");
  expect(fixture.queries.at(-1)).toEqual({ids:["a"],from:"2026-12-01",to:"2026-12-31",enabled:true});expect(identities()).toEqual(ids);
  await enter(dates()[0]!,"2027-01-01");expect(fixture.queries.at(-1)?.enabled).toBe(false);expect(host.textContent).toContain("Choose a start and end date in order.");
  fixture.allowed=false;await act(async()=>root.render(h(Daily)));expect(dates()).toHaveLength(0);expect(host.textContent).toContain("unavailable for this account or branch");
});
