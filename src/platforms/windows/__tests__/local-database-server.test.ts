import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  normalizeServerHost,
  parseServerAddress,
  selectDiscoveredServer,
  validateServerEndpoint,
} from "../components/local-database-server";

// @ts-expect-error CommonJS Electron module has no declaration file.
import { discoverLocalSqlServers } from "../../../../electron/db/local-server-discovery.cjs";
// @ts-expect-error CommonJS Electron module has no declaration file.
import { databaseIdentifier } from "../../../../electron/db/migrations.cjs";
// @ts-expect-error CommonJS Electron module has no declaration file.
import { LocalDataLifecycle } from "../../../../electron/jobs/lifecycle.cjs";

describe("local SQL Server wizard server step", () => {
  it("keeps schema tools available during validation and only saves on the last step", () => {
    const wizard = readFileSync("src/platforms/windows/components/LocalDatabaseWizard.tsx", "utf8");
    const validate = wizard.slice(wizard.indexOf("{step === 5 && ("), wizard.indexOf("{step === 6 && ("));
    expect(validate).toContain("exportMigrations()");
    expect(validate).toContain("migrateDatabase(profile)");
    expect(validate).toContain("validateDatabase(profile)");
    expect(validate).not.toContain("saveAndConnect(");
    const save = wizard.slice(wizard.indexOf("{step === 6 && ("));
    expect(save).toContain("authorizeDatabaseChange()");
    expect(save).toContain("saveAndConnect(profile)");
    expect(save).not.toMatch(/retentionDays|history retention|migrateDatabase\(|validateDatabase\(/i);
  });

  it("retires a saved age cleanup without querying business tables or starting a new cleanup", async () => {
    const job = { branch_id: "branch-A", job_type: "retention", progress: { days: 30 } };
    const query = vi.fn();
    const worker = Object.create(LocalDataLifecycle.prototype);
    worker.syncCoordinator = { withExclusive: (run: () => Promise<unknown>) => run() };
    worker.jobRepository = { active: async () => job };
    worker.jobManager = { run: vi.fn((_type, work, saved) => work({ query, job: saved })) };
    await expect(worker.resume("branch-B", 30)).resolves.toBeNull();
    await expect(worker.retain("branch-A", 30)).resolves.toMatchObject({ skipped: true });
    expect(worker.jobManager.run).not.toHaveBeenCalled();
    await expect(worker.resume("branch-A", 30)).resolves.toEqual({ skipped: true, deleted: 0 });
    expect(worker.jobManager.run).toHaveBeenCalledWith("retention", expect.any(Function), job, { branchId: "branch-A" });
    expect(query).not.toHaveBeenCalled();
  });

  it("never provisions Retail POS inside a SQL Server system database", () => {
    for (const name of ["master", "MODEL", " msdb ", "tempdb"]) {
      expect(() => databaseIdentifier(name)).toThrow(/system database/i);
    }
    expect(databaseIdentifier("POS_Local")).toBe("[POS_Local]");
  });

  it("accepts valid hostnames, localhost values, and IP addresses without a connection test", () => {
    for (const host of ["localhost", "SHOP-TILL", "sql.example.internal", "127.0.0.1", "[::1]"]) {
      expect(validateServerEndpoint(host, 1433)).toBeNull();
    }
  });

  it("normalizes whitespace before validation", () => {
    expect(normalizeServerHost("  localhost  ")).toBe("localhost");
    expect(validateServerEndpoint(normalizeServerHost("  127.0.0.1  "), 1433)).toBeNull();
  });

  it("accepts named instances while rejecting malformed endpoints and invalid ports", () => {
    expect(validateServerEndpoint("", 1433)).toContain("Enter a SQL Server hostname");
    expect(validateServerEndpoint("not a host", 1433)).toContain("valid hostname");
    expect(parseServerAddress("localhost\\SQLEXPRESS")).toEqual({
      host: "localhost",
      instanceName: "SQLEXPRESS",
    });
    expect(validateServerEndpoint("localhost\\SQLEXPRESS", 0)).toBeNull();
    expect(validateServerEndpoint("localhost", 0, "SQLEXPRESS")).toBeNull();
    expect(validateServerEndpoint("localhost", 0, "bad instance!")).toContain(
      "valid SQL Server instance",
    );
    expect(validateServerEndpoint("localhost", 0)).toContain("TCP port");
  });

  it("populates the manual field when a discovered server is selected", () => {
    expect(
      selectDiscoveredServer(
        { host: "manual-host", port: 1433 },
        {
          host: "  POS-01 ",
          label: "POS-01 — SALES",
          instanceName: "SALES",
          port: 51433,
          status: "running",
        },
      ),
    ).toEqual({ host: "POS-01", instanceName: "SALES", port: 51433 });
  });

  it("returns installed local instances with their direct TCP ports", async () => {
    const result = await discoverLocalSqlServers({
      platform: "win32",
      hostname: "POS-01",
      run: (
        _file: string,
        _args: string[],
        _options: unknown,
        done: (error: Error | null, stdout?: string) => void,
      ) =>
        done(
          null,
          JSON.stringify([
            {
              instanceName: "MSSQLSERVER",
              serviceName: "MSSQLSERVER",
              status: "running",
              port: 1433,
            },
            { instanceName: "SALES", serviceName: "MSSQL$SALES", status: "installed", port: 51433 },
          ]),
        ),
    });
    expect(result).toEqual({
      ok: true,
      servers: [
        {
          host: "POS-01",
          serverName: "POS-01",
          instanceName: "MSSQLSERVER",
          serviceName: "MSSQLSERVER",
          label: "POS-01 — default instance",
          status: "running",
          port: 1433,
        },
        {
          host: "POS-01",
          serverName: "POS-01",
          instanceName: "SALES",
          serviceName: "MSSQL$SALES",
          label: "POS-01 — SALES",
          status: "installed",
          port: 51433,
        },
      ],
    });
  });

  it("reports supported error and empty-result scan states without probing a network", async () => {
    const empty = await discoverLocalSqlServers({
      platform: "win32",
      hostname: "POS-01",
      run: (
        _file: string,
        _args: string[],
        _options: unknown,
        done: (error: Error | null, stdout?: string) => void,
      ) => done(new Error("not installed"), ""),
    });
    expect(empty).toMatchObject({
      ok: false,
      servers: [],
      error: expect.stringContaining("inspect"),
    });
    await expect(discoverLocalSqlServers({ platform: "linux" })).resolves.toMatchObject({
      ok: false,
      servers: [],
    });
  });

  it("keeps manual entry available and presents scan loading, error, and empty states", () => {
    const wizard = readFileSync("src/platforms/windows/components/LocalDatabaseWizard.tsx", "utf8");
    expect(wizard).toContain("const [scanning, setScanning]");
    expect(wizard).toContain('scanning ? "Scanning…" : "Scan / Detect"');
    expect(wizard).toContain("discoveryError");
    expect(wizard).toContain("Manual hostname or IP entry is always available.");
    expect(wizard).toContain('aria-label="Detected SQL Server instance"');
    expect(wizard).toContain('aria-label="Available database"');
    expect(wizard).toContain('aria-label="Accessible SQL Server databases"');
    expect(wizard).toContain('role="option"');
    expect(wizard).toContain("compatibility {db.compatibility_level}");
  });

  it("preserves the seven-step wizard and keeps discovery separate from persistence", () => {
    const wizard = readFileSync("src/platforms/windows/components/LocalDatabaseWizard.tsx", "utf8");
    expect(wizard).toContain(
      'const steps = ["Mode", "Server", "Authentication", "Test", "Database", "Validate", "Save"]',
    );
    expect(wizard).toContain("const response = await database.listServers()");
    expect(wizard).toContain("selectDiscoveredServer(current, server)");
    expect(wizard).toContain("saveAndConnect(profile)");
    expect(wizard).toContain("Connecting already succeeded");
    expect(wizard).toContain('database: "POS_Local"');
    expect(wizard).toContain("Database name (select existing or create new)");
    expect(wizard).toContain("apply the latest bundled POS database script");
    expect(wizard).toContain("await mirrorTerminalConfigToDesktop()");
    expect(wizard).toContain("Download latest database update SQL");
    expect(wizard).toContain("Apply directly and validate again");
    expect(wizard).toContain('title="Save and connect"');
    expect(wizard).toContain("It does not migrate or validate again.");
    expect(wizard).toContain("Missing tables:");
    expect(wizard).toContain("Table changes required:");

    const scan = wizard.slice(wizard.indexOf("const scanServers"), wizard.indexOf("const ok ="));
    expect(scan).not.toContain("saveAndConnect");
    expect(scan).not.toContain("setEnabled");
    expect(scan).not.toContain("removeConfiguration");
  });

  it("keeps the wizard navigation footer visible while the step body scrolls", () => {
    const wizard = readFileSync("src/platforms/windows/components/LocalDatabaseWizard.tsx", "utf8");
    expect(wizard).toContain("flex max-h-[92dvh] flex-col overflow-hidden");
    expect(wizard).toContain("min-h-0 flex-1 overflow-y-auto");
    expect(wizard).toContain("flex shrink-0 justify-between");
    expect(wizard).toContain("setStep((value) => Math.min(6, value + 1))");
  });

  it("opens all database errors and routes database settings to the local SQL popup", () => {
    const operations = readFileSync("src/platforms/windows/components/LocalDatabaseOperations.tsx", "utf8");
    expect(operations).toContain("setFailureDetailsOpen(true)");
    expect(operations).toContain("Database errors");
    expect(operations).toContain("databaseErrors");
    expect(operations).toContain("businessBatches");
    expect(operations).toContain("failure.error_message");
    expect(operations).toContain("conflict.reason");
    // Manual sync, both check modes through one handler, and targeted repair.
    expect(operations.match(/await mirrorTerminalConfigToDesktop\(\)/g)).toHaveLength(3);
    expect(operations).toContain("reconcile(deep ? { deep: true } : {})");
    expect(operations).toContain("hasDatabaseConnectivityError");
    expect(operations).toContain("Open Database Settings");
    expect(operations).toContain("OPEN_LOCAL_DATABASE_SETTINGS_EVENT");
    const wizard = readFileSync("src/platforms/windows/components/LocalDatabaseWizard.tsx", "utf8");
    expect(wizard).toContain('"pos:open-local-database-settings"');
    expect(wizard).toContain("window.addEventListener(OPEN_LOCAL_DATABASE_SETTINGS_EVENT");
  });

  it("creates a fresh database, applies setup migrations, and revalidates before Save", () => {
    const main = readFileSync("electron/main.cjs", "utf8");
    const handler = main.slice(main.indexOf('ipcMain.handle("database:migrate"'), main.indexOf('ipcMain.handle("database:migrate-saved"'));
    expect(handler).toContain('observedDatabaseOperation("migration","database"');
    expect(handler).toContain("ensureDatabase(databaseManager,profile)");
    expect(handler).toContain('observedDatabaseOperation("migration","apply"');
    expect(handler).toContain('observedDatabaseOperation("migration","revalidate"');
    expect(handler).toContain("databaseService.validate(profile)");
    const wizard = readFileSync("src/platforms/windows/components/LocalDatabaseWizard.tsx", "utf8");
    expect(wizard).toContain("(step === 5 && result?.ready !== true)");
    const health = readFileSync("electron/db/health.cjs", "utf8");
    expect(health).toContain('kind:"index"');
    expect(health).toContain('kind:"constraint"');
    expect(health).toContain("requiredIndexes()");
    expect(health).toContain("i.is_disabled=0");
    const diagnostics = readFileSync("electron/diagnostics.cjs", "utf8");
    expect(diagnostics).toContain('normalUnconfiguredState');
    expect(diagnostics).toContain('=== "enabled_unconfigured"');
  });

  it("uses a setup-only timeout for the large fresh-install schema", async () => {
    const { applyMigrations, MIGRATION_REQUEST_TIMEOUT_MS } = await import(
      "../../../../electron/db/migrations.cjs"
    );
    const temporary = vi.fn(async () => ({ ok: true }));
    await applyMigrations(
      { temporary },
      { database: "POS_Local", requestTimeoutMs: 30_000 },
    );
    expect(MIGRATION_REQUEST_TIMEOUT_MS).toBe(300_000);
    expect(temporary).toHaveBeenCalledWith(
      expect.objectContaining({ database: "POS_Local", requestTimeoutMs: 300_000 }),
      "POS_Local",
      expect.any(Function),
    );
  });

  it("creates a missing named database safely before applying its schema", async () => {
    const { ensureDatabase } = await import("../../../../electron/db/migrations.cjs");
    let exists = false;
    const batch = vi.fn(async (sql: string) => {
      expect(sql).toBe("CREATE DATABASE [POS_Local];");
      exists = true;
    });
    const pool = {
      request: () => ({
        input() {
          return this;
        },
        query: async () => ({ recordset: [{ database_id: exists ? 7 : null }] }),
        batch,
      }),
    };
    const inspectionPool = {
      request: () => ({
        query: async () => ({ recordset: [{ user_table_count: 0, migration_table_id: null }] }),
      }),
    };
    const manager = {
      temporary: vi.fn(
        async (_profile: unknown, database: string, work: (value: typeof pool) => unknown) => {
          return work(
            database === "master"
              ? pool
              : (inspectionPool as unknown as typeof pool),
          );
        },
      ),
    };

    await expect(
      ensureDatabase(manager, { database: "POS_Local" }),
    ).resolves.toMatchObject({ ok: true, created: true, database: "POS_Local" });
    expect(batch).toHaveBeenCalledOnce();
  });

  it("does not recreate an existing database and rejects unsafe names", async () => {
    const { ensureDatabase } = await import("../../../../electron/db/migrations.cjs");
    const batch = vi.fn();
    const pool = {
      request: () => ({
        input() {
          return this;
        },
        query: async () => ({ recordset: [{ database_id: 9 }] }),
        batch,
      }),
    };
    const inspectionPool = {
      request: () => ({
        query: async () => ({ recordset: [{ user_table_count: 70, migration_table_id: 11 }] }),
      }),
    };
    const manager = {
      temporary: async (_profile: unknown, database: string, work: (value: typeof pool) => unknown) =>
        work(
          database === "master"
            ? pool
            : (inspectionPool as unknown as typeof pool),
        ),
    };

    await expect(ensureDatabase(manager, { database: "POS_Local" })).resolves.toMatchObject({
      ok: true,
      created: false,
    });
    await expect(ensureDatabase(manager, { database: "bad;name" })).resolves.toMatchObject({
      ok: false,
      code: "EBADARG",
    });
    expect(batch).not.toHaveBeenCalled();
  });

  it("refuses to modify an unrelated non-empty database", async () => {
    const { ensureDatabase } = await import("../../../../electron/db/migrations.cjs");
    const masterPool = {
      request: () => ({
        input() {
          return this;
        },
        query: async () => ({ recordset: [{ database_id: 9 }] }),
      }),
    };
    const unrelatedPool = {
      request: () => ({
        query: async () => ({ recordset: [{ user_table_count: 4, migration_table_id: null }] }),
      }),
    };
    const manager = {
      temporary: async (_profile: unknown, database: string, work: (value: typeof masterPool) => unknown) =>
        work(
          database === "master"
            ? masterPool
            : (unrelatedPool as unknown as typeof masterPool),
        ),
    };

    await expect(ensureDatabase(manager, { database: "Accounting" })).resolves.toMatchObject({
      ok: false,
      code: "ESCHEMA",
      hint: "No existing tables were changed.",
    });
  });

  it("repairs the legacy terminal platform default without rewriting terminal rows", () => {
    const migration = readFileSync("database/sqlserver/migrations/004_repair_terminal_platform_default.sql", "utf8");
    const installer = readFileSync("database/sqlserver/retail-pos-local-database.sql", "utf8");
    expect(migration).toContain("DROP CONSTRAINT");
    expect(migration).toContain("DEFAULT (N'pc') FOR platform");
    expect(migration).not.toMatch(/UPDATE\s+dbo\.terminal_tokens/i);
    expect(installer).toContain("repair_terminal_platform_default");
  });

  it("reports reconciliation drift as a completed comparison", () => {
    const main = readFileSync("electron/main.cjs", "utf8");
    const handler = main.slice(
      main.indexOf('ipcMain.handle("sync:reconcile"'),
      main.indexOf('ipcMain.handle("telemetry:presence"'),
    );
    expect(handler).toContain("{ok:true,matched:differences.length===0&&!historyPending,differences,...(historyPending?{historyPending}:{})");
    expect(handler).toContain("{ok:true,verified:report.verified,differences");
    expect(handler).toContain('{ok:false,code:error?.code??"ERECONCILE"');
  });
});
