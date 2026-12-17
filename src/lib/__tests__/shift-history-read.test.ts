import { beforeEach, expect, it, vi } from "vitest";
import type { Shift } from "@/core/types/pos-types";
import { onlineManager, QueryClient } from "@tanstack/react-query";
const h=vi.hoisted(()=>({page:vi.fn()}));
vi.mock("@/core/api/pos-db",()=>({loadShiftPage:h.page}));
import { readCompleteShiftHistory, shiftHistoryNetworkMode } from "../shift-history-read";
import { mergeReportShiftRows } from "../report-shift-rows";
import { dailySales } from "../daily-sales";
import type { Sale } from "@/core/types/pos-types";
const shift=(id:string,storeId="A",openedAt="2026-10-20T12:00:00Z")=>({id,storeId,openedAt} as Shift);
beforeEach(()=>h.page.mockReset());
it("keeps a multi-day shift for a single sales day and a separate zero-sale close at shop midnight", async () => {
  const zone = "Asia/Brunei", day = "2026-12-12";
  const open = { ...shift("open", "A", "2026-12-03T01:00:00Z"), closedAt: null };
  const close = { ...shift("close"), closedAt: "2026-12-11T16:00:00Z" };
  const cursor = { ts: "2026-12-09T00:00:00Z", id: "prior" };
  h.page.mockResolvedValueOnce({rows:[
    shift("next","A","2026-12-12T16:00:00Z"), shift("foreign","B"),
    { ...shift("prior","A",cursor.ts), closedAt:"2026-12-11T15:59:59Z" },
  ], hasMore:true, cursor, source:"management-local"})
    .mockResolvedValueOnce({rows:[open,close], hasMore:false, source:"management-local"});
  const rows = await readCompleteShiftHistory("A", day, day, zone, undefined, "auto", "overlap");
  expect(h.page).toHaveBeenNthCalledWith(2, "A", cursor, 500, expect.objectContaining({
    businessFrom:"", businessTo:day, to:expect.any(String), source:"auto",
  }));
  expect(h.page.mock.calls[0][3]).not.toHaveProperty("from");
  expect(rows).toEqual([open,close]);
  const merged = mergeReportShiftRows([open,shift("foreign","B")], rows, "A", day, day, zone, "overlap");
  expect(merged).toEqual(rows);
  const bills = ["a","b"].map((id): Sale => ({
    id, receiptNo:id, storeId:"A", createdAt:"2026-12-12T08:00:00Z", shiftId:"open",
    total:5, subtotal:5, tax:0, discount:0, lines:[], paid:5, change:0,
    method:"cash", memberId:null, pointsEarned:0, cashier:"Sam",
  }));
  const days = dailySales(bills,merged,"A",day,day,zone);
  expect(days).toHaveLength(1);
  expect(days[0]?.totals).toMatchObject({bills:2,collected:10});
  expect(days[0]?.shifts).toMatchObject([
    {shift:close, totals:{bills:0,collected:0}}, {shift:open,totals:{bills:2,collected:10}},
  ]);
  expect(dailySales([],merged,"A",day,day,zone)[0]?.shifts).toMatchObject([{shift:close}]);
  expect(mergeReportShiftRows([open], rows, "A", day, day, zone)).toEqual([]);
});
it("reads beyond the initial 300 shifts and filters branch/business days",async()=>{
  h.page.mockResolvedValueOnce({rows:Array.from({length:500},(_,n)=>shift(String(n))),hasMore:true,cursor:{ts:"2026-10-20T12:00:00Z",id:"499"}})
    .mockResolvedValueOnce({rows:[shift("last"),shift("foreign","B"),shift("old","A","2026-09-30T12:00:00Z")],hasMore:false,cursor:null});
  const rows=await readCompleteShiftHistory("A","2026-10-01","2026-10-31","Asia/Kuala_Lumpur");
  expect(rows).toHaveLength(501);
  expect(h.page).toHaveBeenNthCalledWith(2,"A",{ts:"2026-10-20T12:00:00Z",id:"499"},500,expect.objectContaining({source:"auto"}));
});
it("refuses stuck cursors and failed reads rather than returning partial history",async()=>{
  h.page.mockResolvedValue({rows:[shift("one")],hasMore:true,cursor:{ts:"2026-10-20T12:00:00Z",id:"one"}});
  await expect(readCompleteShiftHistory("A","","","UTC")).rejects.toThrow("did not advance");
  h.page.mockRejectedValueOnce(new Error("Permission denied"));
  await expect(readCompleteShiftHistory("A","","","UTC")).rejects.toThrow("Permission denied");
});
it("discards a response cancelled while another branch is selected",async()=>{
  const controller=new AbortController();
  h.page.mockImplementationOnce(async()=>{controller.abort();return {rows:[shift("late")],hasMore:false,cursor:null};});
  await expect(readCompleteShiftHistory("A","","","UTC",controller.signal)).rejects.toThrow("cancelled");
});
it("refuses to mix a management replica page with a later cloud fallback",async()=>{
  h.page.mockResolvedValueOnce({rows:[shift("one")],hasMore:true,cursor:{ts:"2026-10-20T12:00:00Z",id:"one"},source:"management-local"})
    .mockResolvedValueOnce({rows:[shift("two")],hasMore:false,cursor:null,source:"cloud"});
  await expect(readCompleteShiftHistory("A","","","UTC")).rejects.toThrow("source changed");
});
it("executes the local/management reader while offline instead of pausing before authority checks",async()=>{
  const wasOnline=onlineManager.isOnline();
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  onlineManager.setOnline(false);
  h.page.mockResolvedValueOnce({rows:[shift("offline")],hasMore:false,cursor:null,source:"management-local"});
  try {
    const rows=await client.fetchQuery({queryKey:["offline-shifts"],networkMode:shiftHistoryNetworkMode("auto"),
      queryFn:()=>readCompleteShiftHistory("A","","","UTC")});
    expect(rows).toHaveLength(1);expect(h.page).toHaveBeenCalledTimes(1);
  } finally {client.clear();onlineManager.setOnline(wasOnline);}
});
