import {createRequire} from "node:module";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {expect,it,vi} from "vitest";
import {RecoveryProgress,type RecoveryRun} from "@/platforms/windows/components/RecoveryProgress";

const require=createRequire(import.meta.url);
const {order,eligible,recoverGroup}=require("../../../electron/sync/expiry-plan.cjs");
const {tables}=require("../../../electron/db/schema-registry.cjs").loadRegistry();

async function heldRun(names:string[],issues:string[]) {
  const plan=order(tables.filter((t:{cloudTable:string})=>eligible(t)&&names.includes(t.cloudTable)));
  const status={} as {recoveryRun:RecoveryRun};
  const commit=vi.fn();
  const lifecycle={
    syncCoordinator:{status},
    reader:{serializableTransaction:vi.fn()},
    async recoverChangeTrackingGap(_branch:string,_days:number,name:string,_activity:unknown,_check:unknown,
      stage?:(receipt:object)=>void){
      if(issues.includes(name))throw Object.assign(Error("private row"),{code:"ESYNC_GAP_REVIEW",table:name});
      stage?.({commit,publish:vi.fn()});
    }
  };
  await expect(recoverGroup(lifecycle,"A",7300,plan,vi.fn(),vi.fn())).rejects.toMatchObject({code:"ESYNC_GAP_REVIEW"});
  expect(commit).not.toHaveBeenCalled();
  expect(lifecycle.reader.serializableTransaction).not.toHaveBeenCalled();
  expect(JSON.stringify(status)).not.toContain("private row");
  return status.recoveryRun;
}

it("accounts for all six skipped and staged tables without marking them verified",async()=>{
  const linked=["sales","sale_items","payment_transactions","held_orders","stock_adjustments","stock_delta_applied"];
  const run=await heldRun(["products",...linked,"authorization_log"],["products"]);
  expect(run).toMatchObject({total:8,verified:1,running:false,phase:"held"});
  expect(run.holds).toHaveLength(1);
  expect(run.holds[0]).toMatchObject({table:"products",waiting:[...linked].sort()});
  const html=renderToStaticMarkup(createElement(RecoveryProgress,{run,paused:false}));
  expect(html).toContain("6 linked tables waiting");
  expect(html).toContain("Bill items");
  expect(html).not.toContain("Approval history");
});

it("attributes independent groups to their own hold and excludes unexpired tables",async()=>{
  const run=await heldRun(["purchase_orders","purchase_order_items","stock_transfers","stock_transfer_items"],
    ["purchase_order_items","stock_transfers"]);
  expect(run.verified).toBe(0);
  expect(run.holds).toEqual(expect.arrayContaining([
    expect.objectContaining({table:"purchase_order_items",waiting:["purchase_orders"]}),
    expect.objectContaining({table:"stock_transfers",waiting:["stock_transfer_items"]})
  ]));
});

it("does not invent dependencies for a single expired table",async()=>{
  const run=await heldRun(["products"],["products"]);
  const html=renderToStaticMarkup(createElement(RecoveryProgress,{run,paused:false}));
  expect(html).not.toContain("<details");
});
