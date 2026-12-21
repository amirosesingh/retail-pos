import {createRequire} from "node:module";
import {it,expect,vi} from "vitest";
const require=createRequire(import.meta.url);
const {route,order,eligible,recoverGroup}=require("../../../electron/sync/expiry-plan.cjs");
const {activeDays,recordWork,calendar}=require("../../../electron/sync/record-days.cjs");
const {tables}=require("../../../electron/db/schema-registry.cjs").loadRegistry();
type Table={cloudTable:string};

it("assigns the complete installed registry without inferring write authority",()=>{
  const routes=tables.map(route);
  expect(routes.filter((r:string)=>r==="download")).toHaveLength(10);
  expect(routes.filter((r:string)=>r==="membership")).toHaveLength(3);
  expect(routes.filter((r:string)=>r==="history")).toHaveLength(1);
  const names=order([...tables].reverse().filter(eligible)).map((t:Table)=>t.cloudTable);
  expect(names).toHaveLength(56);
  for(const [parent,child] of [["stores","products"],["products","product_barcodes"],["sales","payment_transactions"],
    ["shifts","sales"],["payment_transactions","held_orders"],["stock_transfers","stock_transfer_items"],
    ["purchase_orders","purchase_order_items"],["authorization_actions","authorization_action_history"]]){
    expect(names.indexOf(parent)).toBeLessThan(names.indexOf(child));
  }
});

it.each(["HTTP_403","ESYNC_REQUEST_CONTEXT_CHANGED","ETIMEDOUT","ESYNC_CURSOR"])("stops the sweep on %s",async code=>{
  const plan=order(tables.filter(eligible));
  const failure=Object.assign(Error("Stop"),{code,table:plan[0].cloudTable});
  const recoverChangeTrackingGap=vi.fn().mockRejectedValue(failure);
  await expect(recoverGroup({syncCoordinator:{},recoverChangeTrackingGap},"A",7300,plan,vi.fn(),vi.fn())).rejects.toBe(failure);
  expect(recoverChangeTrackingGap).toHaveBeenCalledOnce();
});

it("does not establish a baseline if a reported gap is no longer provably expired",async()=>{
  const {LocalDataLifecycle}=require("../../../electron/jobs/lifecycle.cjs");
  const gap=Object.assign(Error("Expired"),{code:"ECHANGEGAP",table:"sales"});
  const request={input:vi.fn().mockReturnThis(),query:vi.fn().mockResolvedValue({recordset:[]})};
  const lifecycle=new LocalDataLifecycle({registry:{tables},cloud:{},
    connectionManager:{pool:{request:()=>request}},syncCoordinator:{runPush:vi.fn().mockRejectedValue(gap)}});
  const recovery=vi.spyOn(lifecycle,"recoverChangeTrackingGap");
  await expect(lifecycle.pushWithGapRecovery("A",90)).rejects.toBe(gap);
  expect(request.query).toHaveBeenCalledOnce();
  expect(recovery).not.toHaveBeenCalled();
});

it("keeps displayed dates scoped, summarizes multiple days and removes completed work",()=>{
  const check=vi.fn(),coordinator={status:{},pushWorker:{cloud:{captureSyncScope:()=>check}}};
  const old={created_at:"2021-10-02T04:00:00Z",id:"hidden",customer:"hidden"};
  const next={created_at:"2021-10-02T17:00:00Z"};
  const view=()=>activeDays(coordinator,"A","Asia/Brunei");
  recordWork(coordinator,"A","recover",[{table:"sales",rows:[old,old,next]}]);
  expect(view()).toEqual([
    {table:"sales",day:"2021-10-02",direction:"recover",count:2},
    {table:"sales",day:"2021-10-03",direction:"recover",count:1},
  ]);
  expect(activeDays(coordinator,"B","Asia/Brunei")).toEqual([]);
  expect(JSON.stringify(coordinator.status)).not.toContain("hidden");
  recordWork(coordinator,"A","pull",[{table:"sales",rows:[next]}]);
  expect(view()).toEqual([{table:"sales",day:"2021-10-03",direction:"pull",count:1}]);
  check.mockImplementationOnce(()=>{throw Error("Replaced");});
  expect(view()).toEqual([]);
  recordWork(coordinator,"A",null);
  expect(view()).toEqual([]);
});

it("uses the payment date across midnight and never invents a date",()=>{
  const coordinator={status:{}};
  const payment={paid_at:"2021-10-02T23:45:00Z",created_at:"2026-12-20T10:00:00Z"};
  recordWork(coordinator,"A","push",[{table:"payment_transactions",rows:[payment,{}]}]);
  expect(activeDays(coordinator,"A","Asia/Brunei")).toEqual([
    {table:"payment_transactions",day:"",direction:"push",count:1},
    {table:"payment_transactions",day:"2021-10-03",direction:"push",count:1},
  ]);
  expect(calendar("Asia/Brunei")("2026-02-30")).toBe("");
  expect(calendar("America/New_York")("2021-10-02")).toBe("2021-10-02");
});
