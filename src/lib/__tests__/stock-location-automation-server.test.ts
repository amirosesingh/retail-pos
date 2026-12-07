import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ channel: "beta", approved: undefined as string | undefined,
  project: "https://stock.fixture", rest: vi.fn(), bindings: vi.fn() }));
vi.mock("@/core/api/pos-relay.server", () => ({ serviceRest: h.rest }));
vi.mock("../external-supabase-config", () => ({
  runtimeEnvValue: () => h.approved, setRuntimeEnv: h.bindings, supabaseConfig: () => ({ url: h.project }),
}));
vi.mock("../release-channel", () => ({ get RELEASE_CHANNEL() { return h.channel; } }));
import { runStockLocationAutomation } from "../stock-location-automation.server";

const beta = "https://irjkmhgrjgcaoixcixut.supabase.co";

beforeEach(() => {
  h.approved = undefined;
  h.channel = "beta";
  h.project = beta;
  h.bindings.mockReset();
  h.rest.mockReset().mockImplementation(async () => Response.json({ locations: [] }));
});

describe("scheduled stock history automation", () => {
  it("runs only for a dedicated Beta project using the private service relay", async () => {
    await runStockLocationAutomation({});
    expect(h.rest).not.toHaveBeenCalled();
    h.approved = h.project;
    await runStockLocationAutomation({ binding: true });
    expect(h.bindings).toHaveBeenLastCalledWith({ binding: true });
    expect(h.rest).toHaveBeenCalledExactlyOnceWith("rpc/pos_stock_history_automation_tick", expect.objectContaining({
      method: "POST", redirect: "error", body: JSON.stringify({ p_project: h.project }),
    }));
    h.channel = "stable";
    await runStockLocationAutomation({});
    expect(h.rest).toHaveBeenCalledTimes(1);
  });

  it("rejects a different target and surfaces database failures", async () => {
    h.approved = "https://other.fixture";
    await expect(runStockLocationAutomation({})).rejects.toThrow("approved Beta database");
    h.project = h.approved;
    await expect(runStockLocationAutomation({})).rejects.toThrow("approved Beta database");
    expect(h.rest).not.toHaveBeenCalled();
    h.project = beta;
    h.approved = h.project;
    h.rest.mockImplementation(async () => new Response("unavailable", { status: 503 }));
    await expect(runStockLocationAutomation({})).rejects.toThrow("could not run stock history automation");
  });
});
