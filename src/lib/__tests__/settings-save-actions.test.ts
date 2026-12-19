import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("settings save actions", () => {
  it("does not apply a late save acknowledgment or error to a different branch/terminal draft",()=>{
    const frame=read("src/platforms/web/components/pos/settings/SettingsFrame.tsx");
    expect(frame).toContain("saveScopeRef.current = JSON.stringify(scopeIds)");
    const save=frame.slice(frame.indexOf("const save = async ()"),frame.indexOf("const discard ="));
    expect(save).toMatch(/await commitSettingsDraft[\s\S]*?if \(saveScopeRef.current !== submittedScope\) return;[\s\S]*?setDraft\(null\)/);
    expect(save).toMatch(/catch \(e\) \{\s*if \(saveScopeRef.current !== submittedScope\) return;/);
  });
  const independentlySaved = [
    "settings.branch-telemetry.tsx",
    "settings.database.tsx",
    "settings.mobile-terminals.tsx",
    "settings.payment-methods.tsx",
    "settings.sessions.tsx",
    "settings.sku.tsx",
    "settings.system.tsx",
    "settings.terminals.tsx",
  ];

  it.each(independentlySaved)("does not add an unrelated global save bar to %s", (file) => {
    expect(read(`src/routes/${file}`)).toContain("showSaveBar={false}");
  });

  it("keeps moved role access independently saved and permission guarded", () => {
    const panel = read("src/platforms/web/components/admin/RoleAccessPanel.tsx");
    expect(panel).not.toContain("SettingsFrame");
    expect(panel).toContain('can("can_manage_staff")');
    expect(panel).toContain("setHidden");
    expect(panel).toContain('can("can_access_pos_settings")');
    expect(panel).toContain('visibleRoute("/settings/access")');
    expect(read("src/routes/settings.access.tsx")).toContain('search: { tab: "policies" }');
  });

  it("keeps database recovery editable before scoped settings tables are available", () => {
    const frame = read("src/platforms/web/components/pos/settings/SettingsFrame.tsx");
    const route = read("src/routes/settings.database.tsx");

    expect(route).toContain("allowWhileScopeLoading");
    expect(frame).toContain("settingsScopeLoading && !allowWhileScopeLoading");
  });

  it("keeps the database settings page status-only and opens cloud configuration in a dialog", () => {
    const settings = read("src/platforms/web/components/pos/DatabaseConnectionSettings.tsx");
    const cloud = read("src/platforms/web/components/pos/settings/panels/CloudConnectionPanel.tsx");
    const firstRun = read("src/platforms/web/components/pos/ConnectDatabaseScreen.tsx");

    expect(settings).toContain('<CloudConnectionPanel presentation="dialog" />');
    expect(read("src/routes/settings.system.tsx")).not.toContain("CloudConnectionPanel");
    const status = read("src/platforms/web/components/pos/settings/panels/SystemStatusPanel.tsx");
    expect(status).toContain("Status dashboard");
    expect(status).toContain("<UnpairTerminalCard />");
    expect(status).toContain("Subdomains &amp; API configuration");
    expect(status).toContain("Clear app cache & reload");
    expect(cloud).toContain('presentation = "panel"');
    expect(cloud).toContain("<DialogContent");
    expect(cloud).toContain("Configure connection");
    expect(cloud).toContain("Central database configured");
    expect(firstRun).toContain("<CloudConnectionPanel onConnected={continueStartup} />");
    expect(firstRun).not.toContain('presentation="dialog"');
  });

  it("uses each independently authorized page's granular permission", () => {
    const frame = read("src/platforms/web/components/pos/settings/SettingsFrame.tsx");
    const database = read("src/routes/settings.database.tsx");
    const sessions = read("src/routes/settings.sessions.tsx");
    const cloud = read("src/platforms/web/components/pos/settings/panels/CloudConnectionPanel.tsx");

    expect(frame).toContain("permission?: PermissionFlag");
    expect(frame).toContain("const canSettings = isAdmin || can(requiredPermission)");
    expect(database).toContain('permission="can_manage_sync_backup"');
    expect(sessions).toContain('permission="can_manage_terminals"');
    expect(cloud).toContain('auth?.can("can_manage_sync_backup")');
    expect(cloud).not.toContain("auth?.isSupervisor || auth?.isAdmin");
  });

  it("saves only the display profile and keeps synchronous UI stores idempotent", () => {
    const display = read("src/platforms/web/components/pos/DisplayScalingSettings.tsx");
    const scale = read("src/lib/use-ui-scale.ts");
    const accent = read("src/lib/accent.ts");

    expect(display).not.toContain("...state.settings.integrations,");
    expect(display).toContain("usePersonalAppearance");
    expect(display).not.toContain("updateSettings(");
    expect(display).not.toContain("applyTheme(value)");
    expect(display).not.toContain("applyPalette(value)");
    expect(scale).toContain("next.registerZoom === prefs.registerZoom");
    expect(accent).toContain("if (next === accent) return");
  });

  it("accepts live settings as a clean baseline without overwriting local edits", () => {
    const frame = read("src/platforms/web/components/pos/settings/SettingsFrame.tsx");

    expect(frame).toContain("localSettingsEdit.current = true");
    expect(frame).toContain("if (localSettingsEdit.current) return");
    expect(frame).toContain("const submittedSettings = settingsJsonRef.current");
    expect(frame).toContain("if (settingsJsonRef.current === submittedSettings)");
    expect(frame).toContain("setSnapshot(submittedSettings)");
    expect(frame).toContain("updateSettings: editSettings");
  });
});

describe("shift status privacy", () => {
  it("does not expose the shift opener in shared status surfaces", () => {
    expect(read("src/platforms/web/components/pos/AppShell.tsx")).not.toContain(
      "activeShift.cashier",
    );
    expect(read("src/platforms/web/components/pos/ShiftGuard.tsx")).not.toContain(
      "Shift open · {activeShift.cashier}",
    );
    expect(read("src/routes/index.tsx")).not.toContain("`${activeShift.cashier} · shift open`");
  });
});
