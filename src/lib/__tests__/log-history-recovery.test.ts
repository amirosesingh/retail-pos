import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { loadRegistry } = require("../../../electron/db/schema-registry.cjs");
const { canAdoptAcknowledgements } = require("../../../electron/sync/activity-recovery.cjs");
const { cloudSignature, signatureRows } = require("../../../electron/sync/verifier.cjs");
const table = loadRegistry().tables.find((t: {cloudTable:string}) => t.cloudTable === "activity_events");
const event = {
  id: "a287099a-8474-456c-b6f9-e86240ee19d1", client_event_id: "event-1", store_id: "A",
  branch_id: null, event_type: "transfer_sent", severity: "info", title: "Order", message: "Example",
  amount: 3.25, actor_id: "owner", meta: {item: "sample", quantity: 1}, whatsapp_status: "skipped",
  created_at: "2026-01-01T00:00:00Z", cleared_by: ["one"],
};
const remote = {...event, cleared_by: ["one","two"]};

describe("Activity log recovery", () => {
  it("accepts only a proved notice acknowledgement on the same branch and same event", () => {
    const local = {...event, id:event.id.toUpperCase(), meta:{quantity:1,item:"sample"}};
    expect(canAdoptAcknowledgements(table,local,remote,"A")).toBe(true);
    expect(canAdoptAcknowledgements(table,local,remote,"B")).toBe(false);
    expect(canAdoptAcknowledgements(table,local,event,"A")).toBe(false);
    expect(canAdoptAcknowledgements(table,remote,event,"A")).toBe(false);
  });
  it.each([
    {id:undefined}, {client_event_id:"other"}, {branch_id:"B"}, {store_id:"B"},
    {actor_id:"other"}, {message:"edited"}, {title:null}, {amount:3.26},
    {meta:{item:"sample",quantity:2}}, {whatsapp_status:"sent"},
    {cleared_by:["two"]}, {cleared_by:["one","one"]}, {cleared_by:["one",""]},
    {cleared_by:null}, {cleared_by:'["one","two"]'},
  ])("preserves a different or malformed record %j", patch => {
    expect(canAdoptAcknowledgements(table,event,{...remote,...patch},"A")).toBe(false);
  });
  it("backs off oversized verification reads without restarting the table",async()=>{
    const calls: unknown[]=[];
    const cloud={bootstrapPage:vi.fn(async ({limit,cursor}:{limit:number,cursor:string|null})=>{
      calls.push([limit,cursor]);
      if(limit>250) throw Object.assign(Error("Payload"),{code:"EOVERSIZED"});
      return cursor ? {rows:[],cursor:null} : {rows:[remote],cursor:"next"};
    })};
    const hash=await cloudSignature({cloud,table,branchId:"A",historyDays:7300,maxPages:5});
    expect(hash).toBe(signatureRows(table,[remote]));
    expect(calls).toEqual([[500,null],[250,null],[250,"next"]]);
  });
  it("never retries a denied page at another size",async()=>{
    const denial=Object.assign(Error("Denied"),{status:403});
    const cloud={bootstrapPage:vi.fn().mockRejectedValue(denial)};
    await expect(cloudSignature({cloud,table,branchId:"A",maxPages:5})).rejects.toBe(denial);
    expect(cloud.bootstrapPage).toHaveBeenCalledTimes(1);
  });
});
