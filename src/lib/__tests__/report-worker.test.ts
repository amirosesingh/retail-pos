import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportReportWorkbook } from "../report-export";
import { bumpSessionEpoch } from "../session-epoch";

class LocalWorker {
  static started: LocalWorker[] = [];
  onmessage?: (event: {data: ArrayBuffer}) => void;
  onerror?: () => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { LocalWorker.started.push(this); }
  finish() { this.onmessage?.({ data: new Uint8Array([80,75,3,4,0]).buffer }); }
}
const click = vi.fn(), revoke = vi.fn();
const rows = Array.from({length: 2001}, (_, i) => [String(i).padStart(5,"0"), i/100]);
const start = (current?: () => boolean) => exportReportWorkbook("sales", rows, current);

beforeEach(() => {
  LocalWorker.started = [];
  vi.stubGlobal("window", {});
  vi.stubGlobal("Worker", LocalWorker);
  vi.stubGlobal("document", { createElement: () => ({ click, remove: vi.fn() }), body: { appendChild: vi.fn() } });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoke);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("keeps a single large export running and drops obsolete queued or in-flight work", async () => {
  let permitted = true;
  const first = start(), second = start(() => permitted);
  await vi.advanceTimersByTimeAsync(0);
  expect(LocalWorker.started).toHaveLength(1);
  const worker = LocalWorker.started[0];
  expect(worker.postMessage).toHaveBeenCalledWith(rows);
  permitted = false;
  worker.finish();
  await Promise.all([first,second]);
  expect(LocalWorker.started).toHaveLength(1);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(click).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(revoke).toHaveBeenCalledWith("blob:local");
  const third = start();
  await vi.advanceTimersByTimeAsync(0);
  bumpSessionEpoch();
  LocalWorker.started[1].finish();
  await third;
  expect(click).toHaveBeenCalledOnce();
});

it("stops obsolete workers immediately and skips their queued jobs after leaving the report", async () => {
  const controller = new AbortController();
  const exportOldView = () => exportReportWorkbook("sales", rows, undefined, controller.signal);
  const running = exportOldView(), queued = exportOldView(), other = start();
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  expect(LocalWorker.started[0].terminate).toHaveBeenCalledOnce();
  await Promise.all([running, queued]);
  await vi.advanceTimersByTimeAsync(0);
  expect(LocalWorker.started).toHaveLength(2);
  expect(click).not.toHaveBeenCalled();
  LocalWorker.started[1].finish();
  await other;
  expect(click).toHaveBeenCalledOnce();
});

it("does not download when access is revoked during creation", async () => {
  let permitted = true;
  const running = start(() => permitted);
  await vi.advanceTimersByTimeAsync(0);
  permitted = false;
  LocalWorker.started[0].finish();
  await running;
  expect(click).not.toHaveBeenCalled();
});

it("bounds the queue, cleans up a failed worker and releases the next request after timeout", async () => {
  const first = expect(start()).rejects.toThrow(/create/);
  const second = expect(start()).rejects.toThrow(/timed out/);
  const third = start();
  await expect(start()).rejects.toThrow(/busy/);
  await vi.advanceTimersByTimeAsync(0);
  LocalWorker.started[0].onerror?.();
  await first;
  await vi.advanceTimersByTimeAsync(120_000);
  await second;
  LocalWorker.started[2].finish();
  await third;
  expect(LocalWorker.started.every(w => w.terminate.mock.calls.length === 1)).toBe(true);
  expect(click).toHaveBeenCalledOnce();
});
