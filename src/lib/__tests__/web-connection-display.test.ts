import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServiceCheck } from "../system-health";
import type { SystemStatus } from "../system-status";
import { DatabaseDetails } from "@/platforms/web/components/pos/status/SystemStatus";
import { databaseMenuState } from "@/platforms/web/components/pos/status/use-system-integration";

vi.mock("@/lib/pos-store", () => ({ usePos: vi.fn() }));
vi.mock("@/lib/system-status", () => ({ useSystemStatus: vi.fn() }));
vi.mock("@/platforms/web/components/pos/settings/use-settings-nav", () => ({ useSettingsNav: vi.fn() }));
vi.mock("@/core/activation/connection-health", () => ({ heartbeat: vi.fn() }));
vi.mock("@/lib/time-zone", () => ({ formatTime: () => "11:15:00" }));

const status = {
  cloudConfigured: true, connectivity: "online", credentialsInvalid: false, syncing: true,
  local: { enabled: false }, pending: 19, pendingKnown: true, failed: 0, conflicts: 0,
} as SystemStatus;
const probe: ServiceCheck = { id: "database", label: "Central POS database", state: "ok", detail: "", at: "2026-12-19T03:15:00Z" };

afterEach(() => vi.unstubAllGlobals());

describe("database status for the current shell", () => {
  it("shows only central connectivity on the website despite a pending browser queue", () => {
    vi.stubGlobal("window", {});
    const html = renderToStaticMarkup(createElement(DatabaseDetails, {
      status, databaseCheck: probe, browserPending: 19, branchId: "branch", canConfigure: true,
      refresh: vi.fn(), close: vi.fn(),
    }));
    expect(html).toContain("Central database");
    expect(html).toContain("Connected");
    expect(html).not.toMatch(/Pending|Sync|Queue|Saving to|19<|Re-check connection|Database settings/i);
    expect(databaseMenuState(status, 19, probe)).toMatchObject({ web: true, tone: "ok", pending: null });
  });

  it("does not call a missing, failed or rejected connection healthy", () => {
    vi.stubGlobal("window", {});
    expect(databaseMenuState(status, 0).cloud).toBe("Checking…");
    expect(databaseMenuState(status, 0, { ...probe, state: "down" }).cloud).toBe("Unavailable");
    expect(databaseMenuState(status, 0, { ...probe, state: "degraded" }).cloud).toBe("Unconfirmed");
    expect(databaseMenuState({ ...status, connectivity: "offline" }, null, probe).cloud).toBe("Unavailable");
    expect(databaseMenuState({ ...status, credentialsInvalid: true }, null, probe).cloud).toBe("Check credentials");
    expect(databaseMenuState({ ...status, cloudConfigured: false }, null, probe).cloud).toBe("Not configured");
  });

  it("retains the queue on native mobile and on a narrow Windows till", () => {
    vi.stubGlobal("window", { innerWidth: 390, Capacitor: { isNativePlatform: () => true } });
    expect(databaseMenuState(status, 6)).toMatchObject({ web: false, pending: 6, tone: "busy" });
    vi.stubGlobal("window", { innerWidth: 390, pos: {} });
    const local = { ...status, local: { ...status.local, enabled: true, connected: true } };
    expect(databaseMenuState(local, 6)).toMatchObject({ web: false, pending: 19, tone: "busy" });
  });
});
