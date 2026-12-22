import { afterEach, expect, it } from "vitest";
import type { Sale, Product } from "@/core/types/pos-types";
import { costBatches, costGroupReady, previewProfit, type CostBatch } from "../effective-cost";
import { percentageCost, previewCost } from "../inventory-purchase-cost";
import { setPosTimeZone } from "../time-zone";

const item = { id: "runner", price: 100, cost: 50, next: 20 };
afterEach(() => setPosTimeZone(""));
it("maps the date in shop time, validates it and keeps a distinct operation for each bounded group", () => {
  setPosTimeZone("Asia/Brunei");
  const groups = costBatches(Array.from({length:201},(_,i)=>({...item,id:String(i)})), "A","admin","custom","2025-01-01T00:19");
  expect(groups.map(b=>b.request.items.length)).toEqual([100,100,1]);
  expect(groups[0]?.request.at).toBe("2024-12-31T16:19:00.000Z");
  expect(new Set(groups.map(b=>b.operation)).size).toBe(3);
  for (const bad of ["", "2025-02-29T00:00", "2999-01-01T09:00"])
    expect(()=>costBatches([item],"A","admin","custom",bad)).toThrow();
  expect(()=>costBatches([item,item],"A","admin","first","")).toThrow();
});
it("allows the original uncertain save after refresh but protects unsent groups", () => {
  const selected = Array.from({length:201},(_,i)=>({...item,id:String(i)}));
  const groups = costBatches(selected,"A","admin","now","");
  const attempted = groups[1]!.operation;
  const refreshed = selected.map(p => ({...p,cost:p.next})) as unknown as Product[];
  expect(groups.map(g=>costGroupReady(g, attempted, refreshed))).toEqual([false,true,false]);
  expect(costGroupReady(groups[1]!, undefined, refreshed)).toBe(false);
  refreshed[200]!.cost = item.cost;
  expect(costGroupReady(groups[2]!, attempted, refreshed)).toBe(true);
  refreshed[200]!.price++;
  expect(costGroupReady(groups[2]!, attempted, refreshed)).toBe(false);
  expect(costGroupReady(groups[2]!, attempted, [])).toBe(false);
});
it("supports exact costs, including a historical correction with the same current price", () => {
  expect(percentageCost(0,"21,35","amount")).toBe(21.35);
  for (const bad of ["0","1.233","-1","25%","10E1"]) expect(percentageCost(100,bad,"amount")).toBeNull();
  const p = { ...item } as unknown as Product;
  expect(previewCost(p,"amount","50",true).status).toBe("Unchanged");
  expect(previewCost(p,"amount","50",true,true).status).toBe("Ready");
  expect(previewCost(p,"amount","50",false,true).status).toBe("Protected");
});
it("previews the selected interval, protects variants and later prices, deduplicates bills and reconciles coverage", () => {
  const from="2025-04-10T12:00:00Z", until="2025-04-11T00:00:00Z";
  const batch:CostBatch = {operation:"1",branch:"A",request:{items:[item,{...item,id:"shirt",next:10}],mode:"first",at:null,staff:"admin",zone:"UTC"},
    plan:["runner","shirt"].map(id=>({id,source:"first",from,until,bills:1,keepCurrent:true}))};
  const sale = { id:"sale",storeId:"A",createdAt:from,total:210,tax:10,roundingAdjustment:-0.50,lines:[
    {productId:item.id,qty:2,cost:50},{productId:"shirt",qty:1,cost:25},{productId:item.id,qty:1,cost:15,variantCode:"separate"}
  ]} as Sale;
  const rows = [sale,{...sale,refunded:true},{...sale,storeId:"B"},{...sale,createdAt:until},{...sale,createdAt:"2025-04-10T11:59:59Z"}];
  const original = structuredClone(rows);
  const impact = previewProfit([batch],[],rows,{defaultRule:{percent:20,amount:0},overrides:{}});
  expect(impact).toMatchObject({count:1,complete:true});
  expect(impact.purchase.before.totals.profit).toBe(60);
  expect(impact.purchase.after.totals).toMatchObject({profit:135,marginPct:67.5});
  expect(impact.total.after.totals).toMatchObject({profit:122,marginPct:61});
  expect(previewProfit([batch],[],[]).complete).toBe(false);
  expect(rows).toEqual(original);
});
