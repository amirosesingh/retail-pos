// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultRange, inRange, isoDay, stamp } from "@/lib/report-date-range";
import { downloadCsv, downloadReport } from "@/lib/report-download";
import { setPosTimeZone } from "@/lib/time-zone";
import { bumpSessionEpoch } from "@/lib/session-epoch";

const fixture = vi.hoisted(() => ({ export: vi.fn(), finish: vi.fn(), report: vi.fn(), notify: vi.fn() }));
vi.mock("@/lib/report-export", () => ({ exportReportWorkbook: fixture.export }));
vi.mock("@/lib/data-progress", () => ({ beginDataTask: () => ({ finish: fixture.finish, report: fixture.report }) }));
vi.mock("@/lib/notify", () => ({ notifyError: fixture.notify }));

afterEach(() => {
  setPosTimeZone(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("shared report helpers", () => {
  it("retains inclusive business-local dates across the year boundary", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T16:00:00Z"));
    setPosTimeZone("Asia/Brunei");
    expect(defaultRange(7)).toEqual({ from: "2026-12-26", to: "2027-01-01" });
    expect(defaultRange(1)).toEqual({ from: "2027-01-01", to: "2027-01-01" });
    expect(isoDay()).toBe("2027-01-01");
    expect(inRange("2026-12-31T15:59:59Z", "2027-01-01", "2027-01-01")).toBe(false);
    expect(inRange("2026-12-31T16:00:00Z", "2027-01-01", "2027-01-01")).toBe(true);
    expect(stamp("2026-12-31T16:00:00Z")).toContain("01-01-2027");
  });

  it("retains CSV formula neutralization, identifier text and escaping", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T16:00:00Z"));
    setPosTimeZone("Asia/Brunei");
    let csv: Blob | undefined;
    let filename = "";
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      csv = blob as Blob;
      return "blob:test";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      filename = this.download;
    });
    const rows = [["Receipt", "Comment", "Amount"], ["00123", "=1+1", 12.5], ["00234", "a,\"b\"\nc", " @X"]];
    downloadCsv("stock", rows);
    await vi.runAllTimersAsync();
    expect(filename).toBe("stock-2027-01-01.csv");
    expect(await csv?.text()).toBe("Receipt,Comment,Amount\n00123,'=1+1,12.5\n00234,\"a,\"\"b\"\"\nc\",' @X");
    expect(fixture.report).toHaveBeenCalledWith(3, 3);
    expect(fixture.finish).toHaveBeenCalledOnce();
    expect(fixture.notify).not.toHaveBeenCalled();
  });

  it("passes through the abort signal and invalidates a download across view and session changes", async () => {
    fixture.export.mockResolvedValue(undefined);
    const controller = new AbortController();
    let allowed = true;
    const rows = [["Total"], [12]];
    downloadReport("sales", rows, () => allowed, controller.signal);
    await vi.waitFor(() => expect(fixture.export).toHaveBeenCalledOnce());
    const [name, passedRows, current, signal] = fixture.export.mock.calls[0];
    expect(name).toBe("sales");
    expect(passedRows).toBe(rows);
    expect(signal).toBe(controller.signal);
    expect(current()).toBe(true);
    allowed = false;
    expect(current()).toBe(false);
    allowed = true;
    bumpSessionEpoch();
    expect(current()).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
    expect(fixture.finish).toHaveBeenCalledOnce();
  });
});
