import { afterEach, expect, it, vi } from "vitest";
import type { Product, Sale } from "@/core/types/pos-types";
import { previewDecision } from "../approval-decision-preview";
import { readHostedCataloguePages } from "../catalogue-read";
import { filteredSales, noExclusions, prepareSalesView } from "../filtered-sales";
import { createSellingLookup } from "../register/product-search";
import { reportWorksheet } from "../report-export";
import { readReportGroups } from "../report-sales-groups";
import { recentSalesAfterHint, verifiedReceiptWindow } from "../sale-hints";
import { soldLines, sumLines } from "../sales-analytics";

// Run POS_DEMAND_PROBE=1 with this test alone for the larger workload.
// No service URL, credentials, browser storage, receipt writer or live connection.
const probe = process.env.POS_DEMAND_PROBE === "1";
const id = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const shops = Array.from({ length: 728 }, (_, i) => id(i + 1));

function product(i: number): Product {
  return {
    id: id(i), name: "Synthetic shoe " + i, sku: "SPORT-" + i, barcode: String(i).padStart(13, "0"),
    category: "Sport", price: 10.25, cost: 4, taxRate: 0, reorderLevel: 0, stockByStore: {},
  };
}

function bill(i: number, storeId: string): Sale {
  const item = product(i);
  return {
    id: id(i), storeId, shiftId: "test", cashier: "fixture", memberId: null, pointsEarned: 0,
    receiptNo: "TEST-" + i, createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    paid: 10.25, total: 10.25, subtotal: 10.25, change: 0, discount: 0, tax: 0, method: "cash",
    lines: [{ productId: item.id, name: item.name, price: item.price, cost: item.cost, qty: 1, taxRate: 0, discount: 0 }],
  };
}

function percentiles(times: number[]) {
  const sorted = times.slice().sort((a,b) => a - b);
  const at = (p: number) => Number(sorted[Math.ceil(sorted.length * p / 100) - 1].toFixed(4));
  return { samples: times.length, p50: at(50), p95: at(95), p99: at(99) };
}

afterEach(() => vi.unstubAllGlobals());

it("uses every catalogue page and never reuses the previous shop's barcode index", async () => {
  const network = vi.fn(() => { throw new Error("Network is forbidden during this probe"); });
  vi.stubGlobal("fetch", network);
  const metrics = [];
  for (const count of probe ? [2303, 10000, 50000] : [2303]) {
    const source = Array.from({ length: count }, (_, i) => product(i + 1));
    const offsets = new Map(source.map((item,i) => [item.id, i+1]));
    offsets.set("", 0);
    let calls = 0, bytes = 0;
    const result = await readHostedCataloguePages<Product>(async (cursor, limit, withCount) => {
      const start = offsets.get(cursor);
      if (start === undefined || limit > 500) throw new Error("Unexpected page");
      calls++;
      const data = source.slice(start, start + limit);
      bytes += Buffer.byteLength(JSON.stringify(data));
      return { data, error: null, count: withCount ? count : null };
    }, () => {}, () => true, { parallelRanges: false });
    expect(result.error).toBeNull();
    expect(result.data?.map(p => p.id)).toEqual(source.map(p => p.id));
    expect(calls).toBe(2 + Math.ceil((count - 250) / 500));
    const lookup = createSellingLookup(result.data!);
    const elapsed: number[] = [];
    for (let i = 0; i <= 1000; i++) {
      const target = source[(i * 7919) % count];
      const start = performance.now();
      const matches = lookup.scan(target.barcode!);
      elapsed.push(performance.now() - start);
      if (matches.length !== 1 || matches[0] !== target) throw new Error("Scan mismatch");
    }
    const alternate = { ...product(count + 1), barcode: source[0].barcode };
    expect(createSellingLookup([alternate]).scan(alternate.barcode!)).toEqual([alternate]);
    metrics.push({ count, calls, bytes, firstScanMs: elapsed[0], warmScanMs: percentiles(elapsed.slice(1)) });
  }
  expect(network).not.toHaveBeenCalled();
  if (probe) console.info(JSON.stringify({ catalogue: metrics }));
}, 30_000);

it("replays duplicate hints across distinct tills and reconciles refunds, decisions and exported amounts", async () => {
  const network = vi.fn(() => { throw new Error("Network is forbidden during this probe"); });
  vi.stubGlobal("fetch", network);
  let groups = 0, active = 0, peak = 0;
  const rows = await readReportGroups(shops, true, new AbortController().signal, async group => {
    groups++;
    peak = Math.max(++active, peak);
    await Promise.resolve();
    active--;
    return group.map(shop => bill(shops.indexOf(shop) + 1, shop));
  });
  expect([groups,peak]).toEqual([23,2]);
  expect(rows.map(r => r.storeId)).toEqual(shops);
  const metrics = [];
  for (const width of probe ? [1, 4, 16] : [4]) {
    const times: number[] = [];
    let reads = 0;
    for (let i = 0; i < 128; i += width) {
      await Promise.all(rows.slice(i, i + width).map(async row => {
        const start = performance.now();
        const result = await recentSalesAfterHint(Array(50).fill(row.id), row.storeId, [row],
          async key => { reads++; return rows.filter(b => b.id === key && b.storeId === row.storeId); },
          async () => { throw new Error("Unexpected full refresh"); }, () => true);
        const window = verifiedReceiptWindow([row], result.rows, result.targeted);
        times.push(performance.now() - start);
        expect(window).toEqual([row]);
      }));
    }
    expect(reads).toBe(128);
    metrics.push({ width, reads, receiptMs: percentiles(times) });
  }
  await expect(recentSalesAfterHint([rows[0].id], shops[0], [], async () => [rows[1]], async () => [], () => true))
    .rejects.toThrow(/branch/);
  // The replay contains ten fully refunded bills and a duplicate event for every receipt.
  const replay = rows.map((sale,i) => ({ ...sale, refunded: i < 10 }));
  const view = prepareSalesView([...rows, ...replay]);
  const report = filteredSales(view, noExclusions);
  expect(report.totals).toEqual({ included: 7359.5, excluded: 0, count: 718, quantity: 718 });
  expect(sumLines(soldLines(view.map(r => r.sale), []))).toMatchObject({ revenue: 7359.5, cost: 2872, profit: 4487.5 });
  const discounts = [{ index: 0, productId: id(1), name: "Synthetic", qty: 1, price: 40,
    type: "percent" as const, value: 20, base: 40, requiresApproval: true }];
  expect(previewDecision(discounts, { 0: "15" })?.highest).toBe(15);
  expect(previewDecision(discounts, { 0: "21" })).toBeNull();
  const start = performance.now();
  const sheet = await reportWorksheet([["Bill", "Total"], ...report.rows.map(r => [r.sale.receiptNo, r.amount])]);
  const worksheetMs = performance.now() - start;
  expect(sheet["!ref"]).toBe("A1:B719");
  expect(report.rows.reduce((sum, _, i) => sum + sheet["B" + (i+2)].v, 0)).toBe(report.total);
  expect(network).not.toHaveBeenCalled();
  if (probe) console.info(JSON.stringify({ groups, peak, simulated: metrics, worksheetMs }));
}, 30_000);
