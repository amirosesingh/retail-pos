// @vitest-environment happy-dom
import { act, createElement as h, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useReportDownload } from "@/platforms/web/components/pos/use-report-download";

const fixture = vi.hoisted(() => ({
  download: vi.fn(), allowed: true, zone: "UTC", terminalStoreId: "a",
}));
vi.mock("@/platforms/web/components/pos/report-kit", () => ({ downloadReport: fixture.download }));
vi.mock("@/lib/page-data-cache", () => ({ pageDataScope: () => [fixture.allowed] }));
vi.mock("@/lib/time-zone", () => ({ effectiveTimeZone: () => fixture.zone }));
vi.mock("@/lib/pos-auth", () => ({
  useAuth: () => ({ ready: true, terminalStoreId: fixture.terminalStoreId }),
}));

it("cancels exports across navigation, revisions and authority changes without reviving an old view", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let save: ReturnType<typeof useReportDownload>;
  const original = {};
  function View({ branch, date, source }: { branch: string; date: string; source: object }) {
    save = useReportDownload([branch, date], source);
    return null;
  }
  const render = (branch = "a", date = "2026-01-01", source = original) =>
    act(() => { root.render(h(StrictMode, null, h(View, { branch, date, source }))); });
  const start = (check?: () => boolean) => {
    save("sales", [["Amount"], [12]], check);
    const [, , current, signal] = fixture.download.mock.calls.at(-1)!;
    expect(current()).toBe(true);
    return { current, signal };
  };
  try {
    render();
    const old = save!;
    let allowed = true;
    const first = start(() => allowed);
    render();
    expect(first.signal.aborted).toBe(false);
    allowed = false;
    expect(first.current()).toBe(false);
    allowed = true;
    render("b");
    render();
    expect(first.current()).toBe(false);
    expect(first.signal.aborted).toBe(true);
    old("old", []);
    expect(fixture.download).toHaveBeenCalledOnce();
    const date = start();
    render("a", "2026-01-02");
    expect(date.signal.aborted).toBe(true);
    const source = start();
    render("a", "2026-01-02", {});
    expect(source.signal.aborted).toBe(true);
    render();
    const moved = start();
    fixture.terminalStoreId = "b";
    render();
    expect(moved.signal.aborted).toBe(true);
    const permission = start();
    fixture.allowed = false;
    render();
    expect(permission.signal.aborted).toBe(true);
    const earlier = start();
    fixture.zone = "Asia/Brunei";
    expect(earlier.current()).toBe(false);
    render();
    const final = start();
    act(() => { root.render(null); });
    expect(final.signal.aborted).toBe(true);
    expect(final.current()).toBe(false);
  } finally {
    act(() => { root.unmount(); });
    vi.unstubAllGlobals();
  }
});
