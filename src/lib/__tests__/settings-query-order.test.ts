import { beforeEach, describe, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("@/core/api/db-router", () => ({
  dbRouter: { query },
}));

import { loadBranchSettings } from "../branch-settings";

describe("scoped settings reads", () => {
  beforeEach(() => query.mockReset().mockResolvedValue([]));

  it("starts web locks with the overrides but never releases an incomplete result", async () => {
    let finish!: (rows: unknown[]) => void;
    const waiting = new Promise<unknown[]>(resolve => { finish = resolve; });
    query.mockImplementation((table: string) => table === "settings_locks"
      ? Promise.resolve([{section: "tax", locked: true}]) : waiting);
    const done = vi.fn();
    const pending = loadBranchSettings({CLUSTER: "group", BRANCH: "shop", TERMINAL: ""}, true, true).then(done);
    const started = query.mock.calls.map(([table]) => table);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    finish([]);
    await pending;
    expect(started).toEqual(["settings_overrides", "settings_overrides", "settings_locks"]);
    expect(done).toHaveBeenCalledWith(expect.objectContaining({locks: {tax: true}}));
  });

  it.each(["settings_locks", "settings_overrides"])("keeps the web gate closed if %s fails", async failed => {
    query.mockImplementation(async (table: string) => {
      if (table === failed) throw Error("permission denied");
      return [];
    });
    await expect(loadBranchSettings({CLUSTER: "", BRANCH: "shop", TERMINAL: ""}, true, true)).rejects.toThrow("permission denied");
  });

  it("orders composite-key settings tables by section instead of a missing id column", async () => {
    await loadBranchSettings({ CLUSTER: "361-degree", BRANCH: "branch-1", TERMINAL: "terminal-1" });

    expect(query).toHaveBeenCalledTimes(4);
    for (const [, options] of query.mock.calls) {
      expect(options.orderBy).toEqual({ column: "section", ascending: true });
    }
  });

  it("loads global locks without inventing a branch when business tables are empty", async () => {
    const result = await loadBranchSettings({ CLUSTER: "", BRANCH: "", TERMINAL: "" }, true);
    expect(result).toEqual({ overrides: { CLUSTER: {}, BRANCH: {}, TERMINAL: {} }, locks: {} });
    expect(query).toHaveBeenCalledExactlyOnceWith(
      "settings_locks",
      expect.objectContaining({ columns: "section,locked" }),
    );
  });

  it("does not confirm scope loading when an authoritative read fails", async () => {
    query.mockRejectedValueOnce(new Error("Settings unavailable"));
    await expect(
      loadBranchSettings({ CLUSTER: "", BRANCH: "", TERMINAL: "" }, true),
    ).rejects.toThrow("Settings unavailable");
  });

  it("decodes JSON settings patches returned by SQL Server", async () => {
    query.mockImplementation(async (table: string, options: { match?: { scope?: string } }) => {
      if (table === "settings_overrides" && options.match?.scope === "BRANCH")
        return [{ section: "tax", patch: '{"tax":{"rate":6}}' }];
      return [];
    });
    const settings = await loadBranchSettings({ CLUSTER: "", BRANCH: "branch-1", TERMINAL: "" });
    expect(settings.overrides.BRANCH.tax).toEqual({ tax: { rate: 6 } });
  });
});

it("loads the selected registered terminal as an organizational scope", async () => {
  query.mockReset().mockResolvedValue([]);
  await loadBranchSettings({ CLUSTER: "", BRANCH: "branch-1", TERMINAL: "terminal-1" });
  expect(query).toHaveBeenCalledWith(
    "settings_overrides",
    expect.objectContaining({ match: { scope: "TERMINAL", scope_id: "terminal-1" } }),
  );
});
