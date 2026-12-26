import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiLatencyPanel } from "@/platforms/web/components/pos/settings/panels/ApiLatencyPanel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bumpSessionEpoch } from "../session-epoch";
import { desktopSupabaseFetch } from "../desktop-supabase-fetch";
import { fetchWithDeadline } from "../fetch-deadline";
import { beginApiTiming, latencySnapshot } from "../local-api-latency";

beforeEach(() => {
  bumpSessionEpoch();
  vi.stubGlobal("window", {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("renders the empty state, measured times and failures without any identifiers", () => {
  expect(renderToStaticMarkup(createElement(ApiLatencyPanel))).toContain("No timed API requests");
  beginApiTiming("/api/public/sync?secret=xyz", 0)("ok", 111);
  beginApiTiming("/api/v1/pos/sync", 0)("failed", 250);
  const output = renderToStaticMarkup(createElement(ApiLatencyPanel));
  expect(output).toContain("Sync");
  expect(output).toContain("111 ms");
  expect(output).toContain("1 failed");
  expect(output).not.toMatch(/secret|xyz|public/);
});

it("keeps desktop body-inclusive timing separate from web header timing", async () => {
  const bridge = vi.fn().mockResolvedValueOnce({ ok: true, status: 200, body: "synthetic" })
    .mockResolvedValueOnce({ ok: true, status: 403, body: "private" });
  vi.stubGlobal("window", { pos: { supabaseRequest: bridge } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("ok")));
  const url = "https://demo/rest/v1/products?secret=id";
  await fetchWithDeadline(url);
  expect(await (await desktopSupabaseFetch(url)).text()).toBe("synthetic");
  expect((await desktopSupabaseFetch(url)).status).toBe(403);
  expect(latencySnapshot()).toMatchObject([
    { area: "Catalogue", samples: 1, failed: 0 },
    { area: "Windows · Catalogue", samples: 1, failed: 1 },
  ]);
  expect(bridge).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledOnce();
});
it("tracks only bounded categorical timings and keeps failures out of p95", () => {
  for (let i = 1; i <= 20; i++) beginApiTiming("https://demo/rest/v1/products?barcode=secret", 0)("ok", i);
  for (const status of ["timeout", "failed", "cancelled"] as const)
    beginApiTiming("https://demo/rest/v1/products", 0)(status, 90_000);
  expect(latencySnapshot()).toEqual([{ area: "Catalogue", samples: 20, p95: 19, failed: 1, timeout: 1, cancelled: 1 }]);
  expect(JSON.stringify(latencySnapshot())).not.toMatch(/demo|secret|barcode/);
});

it("expires old measurements and ignores slow replies after a user switch", () => {
  const done = beginApiTiming("/api/private-customer", 0);
  for (let i = 0; i < 205; i++) beginApiTiming("/api/other", 0)("ok", i);
  expect(latencySnapshot()[0]).toMatchObject({ samples: 200, p95: 194 });
  bumpSessionEpoch();
  done("ok", 7);
  expect(latencySnapshot()).toEqual([]);
});

it("never collects request state in the shared server runtime", () => {
  vi.unstubAllGlobals();
  beginApiTiming("/rest/v1/private", 0)("ok", 5);
  expect(latencySnapshot()).toEqual([]);
});

it("preserves response identity and cancellation while recording the outcome", async () => {
  const res = new Response("synthetic");
  const abort = new DOMException("cancelled", "AbortError");
  const fetcher = vi.fn().mockResolvedValueOnce(res).mockRejectedValueOnce(abort);
  vi.stubGlobal("fetch", fetcher);
  const url = "https://store/rest/v1/rpc/pos_catalogue_page";
  expect(await fetchWithDeadline(url)).toBe(res);
  expect(await res.text()).toBe("synthetic");
  const controller = new AbortController();
  controller.abort();
  await expect(fetchWithDeadline(url, { signal: controller.signal })).rejects.toBe(abort);
  expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
  expect(latencySnapshot()[0]).toMatchObject({ area: "Catalogue", samples: 1, cancelled: 1 });
});

it("keeps HTTP failures distinct from timeouts without storing errors or response bodies", async () => {
  const response = new Response("private", { status: 403 });
  const timeout = new DOMException("secret", "TimeoutError");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response).mockRejectedValueOnce(timeout));
  const url = "https://store/rest/v1/sales?customer=secret";
  expect(await fetchWithDeadline(url)).toBe(response);
  await expect(fetchWithDeadline(url)).rejects.toBe(timeout);
  expect(latencySnapshot()).toEqual([{ area: "Sales", samples: 0, p95: null, failed: 1, timeout: 1, cancelled: 0 }]);
});
