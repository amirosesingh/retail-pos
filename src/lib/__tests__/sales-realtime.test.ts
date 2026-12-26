import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("sales realtime refresh", () => {
  it("uses the shared channel as a notification and refetches canonical sales", () => {
    const engine = readFileSync("src/lib/sync-engine.ts", "utf8");
    const store = readFileSync("src/lib/pos-store.tsx", "utf8");
    expect(engine).toMatch(/BRANCH_LIVE_TABLES[\s\S]*"sales"/);
    expect(engine).toContain("announceSalesChange(change.table, change.storeId, change.saleId)");
    expect(engine).toContain("pendingLiveChanges");
    expect(engine).toContain("for (const change of changes)");
    for (const table of [
      "integration_settings",
      "pos_settings",
      "pos_store_settings",
      "secure_settings",
      "settings_overrides",
      "settings_locks",
      "settings_scoped",
    ]) {
      expect(engine).toContain(`"${table}"`);
    }
    expect(engine).not.toContain('announceSettingsChange("desktop:pull-complete")');
    expect(engine).toContain("announceSettingsChange(live.reason, live.storeId, change.table)");
    expect(store).toContain("subscribeSalesChange");
    expect(store).toContain("subscribeSettingsChange");
    expect(store).toContain('"pos_store_settings","settings_scoped","settings_overrides","settings_locks"');
    const settingsReader = store.slice(
      store.indexOf("const sharedSettingsReady = snapshotRefreshReady"),
      store.indexOf("const activeShift = useMemo"),
    );
    expect(settingsReader).toContain("snapshotRefreshReady(readsReady, loadPhase, readIdentity, snapshotIdentity)");
    expect(settingsReader).toContain("const reader = createSettingsStartupRefresh(async canApply =>");
    expect(settingsReader).toContain("loadCloudSettings()");
    expect(settingsReader).toContain("void reader.setReady(sharedSettingsReadyRef.current)");
    expect(settingsReader).toContain('subscribeSettingsRefresh(reader.refresh, (change) =>');
    expect(settingsReader).toContain("canApply() &&");
    expect(settingsReader).toContain("generation === bootstrapGeneration.current");
    expect(settingsReader).toContain("reader.stop()");
    expect(settingsReader).toContain("[signedIn, readIdentity]");
    expect(settingsReader).toContain("sharedSettingsReader.current?.setReady(sharedSettingsReady)");
    expect(store).toContain('["desktop:pull-complete", "reconnect", "realtime:subscribed"].includes(change.reason)');
    expect(store).toContain("if (change.storeId && active && !sameBranchId(change.storeId, active)) return;");
    expect(store).toContain("loadSalesPage(active, null, 500)");
    expect(store).toContain('loadSalesPage(active, null, 2, { exact: { field: "id", value: id } })');
    expect(store).toContain("rows: await loadWorkspaceBills()");
    expect(store).not.toContain("loadCloudState().then");
    expect(engine).toContain("saleId: saleHintId(table, changed)");
    expect(store).toContain("currentRead() ? applySalesSnapshot");
    expect(store).toContain("loadCloudSettings()");
    expect(store).toContain("subscribeDataChange");
    expect(store).toContain("loadCloudProducts(ids, priceScope, currentRead)");
    expect(store).toContain("const priceScope = { branchId, terminalId, clusterId: cluster() }");
    expect(store).not.toContain("loadCloudProduct(change.entityId!)");
    expect(store).toContain('App.addListener("appStateChange"');
    expect(store).toContain('window.addEventListener("focus", resume)');
    expect(store).toContain("subscribeBackgroundRefresh");
    expect(engine).toContain("queueLiveChange({ reason: `pull:${table}`");
    expect(store).toContain("if (cancelled) void handle.remove()");
  });

  it("broadcasts a value-free wake signal after web settings writes", () => {
    const settings = readFileSync("src/lib/branch-settings.ts", "utf8");
    const engine = readFileSync("src/lib/sync-engine.ts", "utf8");
    const appShell = readFileSync("src/platforms/web/components/pos/AppShell.tsx", "utf8");
    const db = readFileSync("src/core/api/pos-db.ts", "utf8");
    const rules = readFileSync("src/routes/settings.rules.tsx", "utf8");

    expect(settings).toContain('broadcastSettingsChange("settings_overrides")');
    expect(settings).toContain('broadcastSettingsChange("settings_locks")');
    expect(appShell).toContain("useEffect(() => startSyncEngine(), [])");
    expect(db).toContain('broadcastSettingsChange("pos_settings")');
    expect(rules).toContain('broadcastSettingsChange("pos_store_settings")');
    expect(engine).toContain("await broadcastSettingsChange(op.table)");
    expect(engine).toContain("SETTINGS_BROADCAST_TIMEOUT_MS");
    expect(engine).toContain("Promise.race([");
    expect(engine).toContain('resolve("timed_out")');
    expect(engine).toContain('supabaseExternal.channel("pos-live-settings")');
    expect(engine).not.toContain("pos-live-settings-${");
    expect(engine).toContain('next.on("broadcast", { event: "settings_changed" }');
    expect(engine).toContain("payload: { table }");
    expect(engine).not.toContain("payload: { table, patch");
    expect(engine).toContain("queueLiveChange({ reason: `broadcast:${table}`");
  });
});
