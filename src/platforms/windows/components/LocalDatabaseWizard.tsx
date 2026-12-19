import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, ArrowRight, Check, Database, Download, KeyRound, Monitor,
  Network, ScanSearch, Server, ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  normalizeServerHost,
  parseServerAddress,
  selectDiscoveredServer,
  type DiscoveredSqlServer,
  validateServerEndpoint,
} from "./local-database-server";
import { ensureDesktopPosSession } from "@/lib/desktop-pos-session";
import {
  mirrorTerminalConfigToDesktop,
} from "@/core/activation/terminal-tokens";
import { boundedInputNumber } from "@/lib/number-input";

type Profile = {
  host: string;
  instanceName: string;
  port: number;
  database: string;
  authMode: "windows" | "sql";
  username: string;
  password: string;
  encrypt: boolean;
  trustServerCertificate: boolean;
  connectionTimeoutMs: number;
  requestTimeoutMs: number;
  retentionDays: number;
};
type DbState = {
  state: string;
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  profile?: Partial<Profile> | null;
  detail?: { error?: string; status?: string; ready?: boolean } | null;
};
type DatabaseApi = {
  getState(): Promise<DbState>;
  retryStartup?(): Promise<DbState>;
  authorizeSettings?(): Promise<{ ok: boolean; error?: string }>;
  setEnabled(value: boolean): Promise<DbState>;
  listServers(): Promise<{ ok: boolean; servers?: DiscoveredSqlServer[]; error?: string }>;
  testServer(profile: Profile): Promise<Record<string, unknown>>;
  listDatabases(profile: Profile): Promise<{
    ok: boolean;
    databases?: Array<{ name: string; state_desc: string; compatibility_level: number }>;
    error?: string;
  }>;
  validateDatabase(profile: Profile): Promise<Record<string, unknown>>;
  migrateDatabase(profile: Profile): Promise<Record<string, unknown>>;
  migrateSavedDatabase(): Promise<Record<string, unknown>>;
  provisionAndConnect(profile: Profile): Promise<Record<string, unknown>>;
  exportMigrationSql(): Promise<Record<string, unknown>>;
  saveAndConnect(profile: Profile): Promise<Record<string, unknown>>;
  removeConfiguration(): Promise<DbState>;
  subscribe(cb: (state: DbState) => void): () => void;
};
const api = () => (window.pos as unknown as { database?: DatabaseApi })?.database;
async function authorizeDatabaseChange(): Promise<{ ok: boolean; error?: string }> {
  // First-run and Emergency Access are deliberately authorized by Electron's
  // main-process privilege gate. Checking that path first keeps a brand-new or
  // broken offline terminal repairable before a hosted user can sign in.
  try {
    const local = await api()?.authorizeSettings?.();
    if (local?.ok) return local;
  } catch {
    // An activated terminal still needs to prove its hosted administrator
    // session below; the main process correctly rejects this early probe.
  }
  const adopt = window.sqlAdmin?.adoptSession;
  if (!adopt) {
    return {
      ok: false,
      error: "Update the Windows POS app before changing the local database configuration.",
    };
  }
  const result = await ensureDesktopPosSession(true);
  return result.ok
    ? { ok: true }
    : { ok: false, error: result.error ?? "The signed-in account could not be verified." };
}
const initial: Profile = {
  host: "127.0.0.1",
  instanceName: "",
  port: 1433,
  database: "POS_Local",
  authMode: "windows",
  username: "",
  password: "",
  encrypt: true,
  trustServerCertificate: true,
  connectionTimeoutMs: 15000,
  requestTimeoutMs: 30000,
  // The existing bootstrap protocol uses 7300 for an unbounded initial read.
  // A saved scope still identifies its own recovery jobs and checkpoints.
  retentionDays: 7300,
};
const steps = ["Mode", "Server", "Authentication", "Test", "Database", "Validate", "Save"];
export const OPEN_LOCAL_DATABASE_SETTINGS_EVENT = "pos:open-local-database-settings";

export function LocalDatabaseWizard({
  initiallyOpen = false,
  onRecoveryClose,
}: {
  initiallyOpen?: boolean;
  onRecoveryClose?: () => void;
} = {}) {
  const [state, setState] = useState<DbState>({
    state: "disabled",
    enabled: false,
    configured: false,
    connected: false,
  });
  const [profile, setProfile] = useState<Profile>(initial);
  const [step, setStep] = useState(0);
  const [open, setOpen] = useState(initiallyOpen);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [databases, setDatabases] = useState<
    Array<{ name: string; state_desc: string; compatibility_level: number }>
  >([]);
  const [search, setSearch] = useState("");
  const [selectedServer, setSelectedServer] = useState("");
  const [servers, setServers] = useState<DiscoveredSqlServer[]>([]);
  const [scanning, setScanning] = useState(false);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [migrationExport, setMigrationExport] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    const database = api();
    void database?.getState().then((next) => {
      setState(next);
      if (next.profile) setProfile((old) => ({ ...old, ...next.profile, password: "" }));
      if (initiallyOpen && next.detail?.status === "migration_required") {
        setStep(5);
        setResult(next.detail as Record<string, unknown>);
      }
    });
    return database?.subscribe?.((next) => {
      setState(next);
    });
  }, [initiallyOpen]);
  useEffect(() => {
    const openSettings = () => setOpen(true);
    window.addEventListener(OPEN_LOCAL_DATABASE_SETTINGS_EVENT, openSettings);
    return () => window.removeEventListener(OPEN_LOCAL_DATABASE_SETTINGS_EVENT, openSettings);
  }, []);
  const shown = useMemo(
    () => databases.filter((item) => item.name.toLowerCase().includes(search.toLowerCase())),
    [databases, search],
  );
  const serverValidation = validateServerEndpoint(profile.host, profile.port, profile.instanceName);
  const run = async (work: () => Promise<Record<string, unknown>>) => {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      setResult(await work());
    } catch (error) {
      setResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };
  const scanServers = async () => {
    const database = api();
    if (!database) {
      setDiscoveryError("Server discovery is available only in the Windows desktop app.");
      return;
    }
    setScanning(true);
    setDiscoveryError(null);
    try {
      const response = await database.listServers();
      setServers(response.servers ?? []);
      if (!response.ok) setDiscoveryError(response.error ?? "Server discovery did not complete.");
    } catch (error) {
      setServers([]);
      setDiscoveryError(error instanceof Error ? error.message : String(error));
    } finally {
      setScanning(false);
    }
  };
  const exportMigrations = async () => {
    if (busy) return;
    setBusy(true);
    setMigrationExport(null);
    try {
      setMigrationExport(await api()!.exportMigrationSql());
    } catch (error) {
      setMigrationExport({ ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };
  const ok = result?.ok === true;
  const recoveringSavedMigration =
    initiallyOpen && state.configured && state.detail?.status === "migration_required";

  const toggleLocalMode = (enabled: boolean) => {
    if (enabled) {
      setStep(0);
      setResult(null);
      setOpen(true);
      return;
    }
    void authorizeDatabaseChange()
      .then((authorization) => {
        if (!authorization.ok) throw new Error(authorization.error);
        return api()!.setEnabled(false);
      })
      .then((next) => {
        setState(next);
      })
      .catch((error) =>
        setResult({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
  };
  const chooseServer = (host: string) => {
    setSelectedServer(host);
    const server = servers.find(
      (item) => `${item.host}|${item.instanceName ?? ""}|${item.port ?? ""}` === host,
    );
    if (server) setProfile((current) => selectDiscoveredServer(current, server));
  };

  return (
    <>
      <Card className="w-full">
        <CardHeader>
          <CardTitle className="text-base">Local Microsoft SQL Server</CardTitle>
          <CardDescription>
            Direct TCP connection from this Windows terminal. SQL Browser, SQLite, and network-wide
            probing are not used.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="local-db-enabled">Use local Microsoft SQL Server</Label>
            <p className="text-sm text-muted-foreground">
              {state.enabled
                ? state.connected
                  ? "Connected"
                  : "Enabled — connection requires attention"
                : "Central Online mode"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {state.configured && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setStep(0);
                  setOpen(true);
                }}
              >
                Configure
              </Button>
            )}
            <Switch
              id="local-db-enabled"
              checked={state.enabled || open}
              onCheckedChange={toggleLocalMode}
            />
          </div>
        </CardContent>
      </Card>
      <Dialog open={open} onOpenChange={(next) => {
        setOpen(next);
        if (!next) onRecoveryClose?.();
      }}>
        <DialogContent className="flex max-h-[92dvh] flex-col overflow-hidden gap-0 p-0! sm:max-w-[46rem]">
          <DialogHeader className="shrink-0 flex-row items-center gap-3 space-y-0 border-0 px-4 py-4 pr-12 sm:px-6 sm:py-5 sm:pr-14 [@media(max-height:500px)]:py-2">
            <span className="hidden size-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary sm:flex">
              <Database className="size-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-1">
              <DialogTitle>Connect directly to Microsoft SQL Server</DialogTitle>
              <DialogDescription className="text-xs leading-relaxed sm:text-sm [@media(max-height:500px)]:sr-only">
                Nothing is enabled or saved until the final Save and connect step succeeds.
              </DialogDescription>
            </div>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 border-y bg-muted/35 px-4 py-3 sm:px-5 sm:py-4 [@media(max-height:500px)]:py-2">
              <div className="mb-2 flex items-center justify-between text-xs sm:hidden">
                <span className="font-semibold text-primary">{steps[step]}</span>
                <span className="tabular-nums text-muted-foreground">Step {step + 1} of {steps.length}</span>
              </div>
              <ol className="grid grid-cols-7 items-start gap-1 sm:gap-0" aria-label="Database setup steps">
                {steps.map((name, index) => (
                  <li key={name} aria-current={index === step ? "step" : undefined}
                    className="relative flex min-w-0 flex-col items-center gap-1.5 text-center text-xs">
                    {index > 0 && <span aria-hidden="true" className={"absolute right-1/2 top-3.5 hidden h-px w-full sm:block " +
                      (index <= step ? "bg-primary/60" : "bg-border")} />}
                    <span aria-hidden="true" className={"relative z-10 flex h-1 w-full items-center justify-center rounded-full tabular-nums sm:size-7 sm:border " +
                      (index === step ? "border-primary bg-primary font-semibold text-primary-foreground sm:ring-4 sm:ring-primary/10"
                        : index < step ? "border-primary/25 bg-primary/60 text-primary sm:bg-popover"
                        : "border-border bg-border text-muted-foreground sm:bg-popover")}>
                      {index < step ? <Check className="hidden size-4 sm:block" /> : <span className="hidden sm:inline">{index + 1}</span>}
                    </span>
                    <span className={"sr-only sm:not-sr-only " + (index === step ? "font-semibold text-primary" : "text-muted-foreground")}>{name}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6 sm:py-6 [scrollbar-width:thin] [&_button]:whitespace-normal [&_button:not([role=switch])]:h-auto [&_input]:min-w-0">
              {step === 0 && (
                <div className="space-y-4">
                  <h3 className="font-semibold">Direct SQL Server mode</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="flex items-start gap-3 rounded-xl border p-4">
                      <Server aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
                      <div className="space-y-1">
                        <p className="font-medium">Server address</p>
                        <p className="text-sm leading-relaxed text-muted-foreground">
                          Use a hostname, IP address or named instance. This connection never uses SQLite.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-3 rounded-xl border p-4">
                      <Network aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
                      <div className="space-y-1">
                        <p className="font-medium">TCP port</p>
                        <p className="text-sm leading-relaxed text-muted-foreground">
                          Use the detected or known port. Set it to 0 to let Windows resolve a named instance.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {step === 1 && (
                <div className="space-y-4">
                  <div className="space-y-3 rounded-xl border bg-muted/25 p-3 sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-[1_1_16rem] space-y-1">
                        <p className="text-sm font-semibold">Detect installed server instances</p>
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          Reads this computer’s SQL Server names, services, and TCP registry
                          settings.
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={scanning}
                        onClick={() => void scanServers()}
                        className="w-full sm:w-auto"
                      >
                        <ScanSearch aria-hidden="true" />
                        {scanning ? "Scanning…" : "Scan / Detect"}
                      </Button>
                    </div>
                    {discoveryError ? (
                      <p className="text-sm text-destructive" role="alert">
                        {discoveryError}
                      </p>
                    ) : null}
                    <Field label="Detected SQL Server instance">
                      <select
                        aria-label="Detected SQL Server instance"
                        className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        value={selectedServer}
                        onChange={(event) => chooseServer(event.target.value)}
                      >
                        <option value="">Select a detected instance…</option>
                        {servers.map((server) => {
                          const key = `${server.host}|${server.instanceName ?? ""}|${server.port ?? ""}`;
                          return (
                            <option key={key} value={key}>
                              {server.label} · {server.status}
                              {server.port ? ` · TCP ${server.port}` : " · enter TCP port"}
                            </option>
                          );
                        })}
                      </select>
                    </Field>
                    {!scanning && servers.length === 0 && !discoveryError ? (
                      <p className="text-xs text-muted-foreground">
                        No scan results yet. Manual hostname or IP entry is always available.
                      </p>
                    ) : null}
                    {selectedServer && (
                      <div className="grid gap-2 rounded-lg bg-background p-3 text-xs sm:grid-cols-2">
                        <span>
                          Server:{" "}
                          {
                            servers.find(
                              (item) =>
                                `${item.host}|${item.instanceName ?? ""}|${item.port ?? ""}` ===
                                selectedServer,
                            )?.serverName
                          }
                        </span>
                        <span>
                          Instance:{" "}
                          {
                            servers.find(
                              (item) =>
                                `${item.host}|${item.instanceName ?? ""}|${item.port ?? ""}` ===
                                selectedServer,
                            )?.instanceName
                          }
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 sm:gap-x-4 sm:[&>label:first-child]:col-span-2">
                    <Field label="Server hostname or IP">
                      <Input
                        aria-invalid={Boolean(serverValidation)}
                        value={profile.host}
                        onBlur={() =>
                          setProfile((current) => ({
                            ...current,
                            host: normalizeServerHost(current.host),
                          }))
                        }
                        onChange={(e) => {
                          setSelectedServer("");
                          const parsed = parseServerAddress(e.target.value);
                          setProfile({
                            ...profile,
                            host: parsed.host,
                            instanceName: parsed.instanceName || profile.instanceName,
                            port: parsed.instanceName ? 0 : profile.port,
                          });
                        }}
                      />
                    </Field>
                    <Field label="Named instance (optional)">
                      <Input
                        placeholder="SQLEXPRESS"
                        value={profile.instanceName}
                        onChange={(e) => setProfile({ ...profile, instanceName: e.target.value })}
                      />
                    </Field>
                    <Field label="TCP port">
                      <Input
                        type="number"
                        min={0}
                        max={65535}
                        value={profile.port}
                        onChange={(e) =>
                          setProfile({
                            ...profile,
                            port: boundedInputNumber(e.target.value, profile.port, 0, 65535, true),
                          })
                        }
                      />
                    </Field>
                    <Toggle
                      label="Encrypt connection"
                      value={profile.encrypt}
                      change={(encrypt) => setProfile({ ...profile, encrypt })}
                    />
                    <Toggle
                      label="Trust server certificate"
                      value={profile.trustServerCertificate}
                      change={(trustServerCertificate) =>
                        setProfile({ ...profile, trustServerCertificate })
                      }
                    />
                    <Field label="Connection timeout (ms)">
                      <Input
                        type="number"
                        value={profile.connectionTimeoutMs}
                        onChange={(e) =>
                          setProfile({
                            ...profile,
                            connectionTimeoutMs: boundedInputNumber(
                              e.target.value,
                              profile.connectionTimeoutMs,
                              1,
                              300_000,
                              true,
                            ),
                          })
                        }
                      />
                    </Field>
                    <Field label="Request timeout (ms)">
                      <Input
                        type="number"
                        value={profile.requestTimeoutMs}
                        onChange={(e) =>
                          setProfile({
                            ...profile,
                            requestTimeoutMs: boundedInputNumber(
                              e.target.value,
                              profile.requestTimeoutMs,
                              1,
                              300_000,
                              true,
                            ),
                          })
                        }
                      />
                    </Field>
                  </div>
                  {serverValidation ? (
                    <p className="text-sm text-destructive" role="alert">
                      {serverValidation}
                    </p>
                  ) : (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Use the detected/known TCP port for a direct connection. Use port 0 only when
                      Windows must resolve a named instance such as SERVER\\SQLEXPRESS.
                    </p>
                  )}
                </div>
              )}
              {step === 2 && (
                <div className="space-y-4">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Button
                      className="justify-start gap-3 px-4 py-4 text-left"
                      aria-pressed={profile.authMode === "windows"}
                      variant={profile.authMode === "windows" ? "default" : "outline"}
                      onClick={() =>
                        setProfile({ ...profile, authMode: "windows", username: "", password: "" })
                      }
                    >
                      <Monitor aria-hidden="true" /> Windows Integrated
                      {profile.authMode === "windows" && <Check className="ml-auto" aria-hidden="true" />}
                    </Button>
                    <Button
                      className="justify-start gap-3 px-4 py-4 text-left"
                      aria-pressed={profile.authMode === "sql"}
                      variant={profile.authMode === "sql" ? "default" : "outline"}
                      onClick={() => setProfile({ ...profile, authMode: "sql" })}
                    >
                      <KeyRound aria-hidden="true" /> SQL Server Authentication
                      {profile.authMode === "sql" && <Check className="ml-auto" aria-hidden="true" />}
                    </Button>
                  </div>
                  {profile.authMode === "sql" && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Username">
                        <Input
                          autoComplete="username"
                          value={profile.username}
                          onChange={(e) => setProfile({ ...profile, username: e.target.value })}
                        />
                      </Field>
                      <Field label="Password">
                        <Input
                          type="password"
                          autoComplete="new-password"
                          value={profile.password}
                          onChange={(e) => setProfile({ ...profile, password: e.target.value })}
                        />
                      </Field>
                    </div>
                  )}
                </div>
              )}
              {step === 3 && (
                <Action
                  title="Test direct server connection"
                  text="Tests ODBC Driver 18, TCP, TLS and authentication against master."
                  busy={busy}
                  onClick={() => run(() => api()!.testServer(profile))}
                  result={result}
                />
              )}
              {step === 4 && (
                <div className="space-y-3">
                  <Action
                    title="Load accessible databases"
                    text="Loads databases directly from the authenticated server. System databases are excluded."
                    busy={busy}
                    onClick={() =>
                      run(async () => {
                        const response = await api()!.listDatabases(profile);
                        setDatabases(response.databases ?? []);
                        return response as unknown as Record<string, unknown>;
                      })
                    }
                    result={result}
                  />
                  <Field label="Database name (select existing or create new)">
                    <Input
                      aria-label="Available database"
                      list="available-local-databases"
                      placeholder="POS_Local"
                      value={profile.database}
                      onChange={(e) => setProfile({ ...profile, database: e.target.value })}
                    />
                    <datalist id="available-local-databases">
                      {shown.map((db) => (
                        <option key={db.name} value={db.name}>
                          {db.name} · {db.state_desc}
                        </option>
                      ))}
                    </datalist>
                  </Field>
                  <Input
                    aria-label="Search databases"
                    placeholder="Filter databases"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {databases.length > 0 ? (
                    <div className="space-y-2">
                      <p className="text-xs text-muted-foreground">
                        {shown.length} of {databases.length} accessible online database
                        {databases.length === 1 ? "" : "s"}. Select one below, or type a new name
                        above.
                      </p>
                      <div
                        className="max-h-52 space-y-1 overflow-y-auto rounded-xl border p-1.5 [scrollbar-width:thin]"
                        role="listbox"
                        aria-label="Accessible SQL Server databases"
                      >
                        {shown.map((db) => {
                          const selected = profile.database === db.name;
                          return (
                            <button
                              key={db.name}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              className={
                                "flex w-full min-w-0 flex-col gap-1 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors sm:flex-row sm:items-center sm:justify-between sm:gap-3 " +
                                (selected ? "border-primary/30 bg-primary/10 text-primary" : "border-transparent hover:bg-muted")
                              }
                              onClick={() =>
                                setProfile((current) => ({ ...current, database: db.name }))
                              }
                            >
                              <span className="flex min-w-0 items-center gap-2 font-medium [overflow-wrap:anywhere]">
                                {selected ? <Check className="size-4 shrink-0" aria-hidden="true" /> : <Database className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                                {db.name}
                              </span>
                              <span
                                className={
                                  "pl-6 text-xs sm:shrink-0 sm:pl-0 " +
                                  (selected
                                    ? "text-primary"
                                    : "text-muted-foreground")
                                }
                              >
                                {db.state_desc} · compatibility {db.compatibility_level}
                              </span>
                            </button>
                          );
                        })}
                        {shown.length === 0 ? (
                          <p className="px-3 py-4 text-center text-sm text-muted-foreground">
                            No accessible database matches this filter.
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
              {step === 5 && (
                <div className="space-y-3">
                  <div className="space-y-2 rounded-xl border p-4">
                    <h3 className="font-semibold">Create or update the local database</h3>
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      Choose Apply to create a missing database or apply the latest bundled POS database script to the selected database.
                      The POS skips recorded upgrades and validates the result.
                    </p>
                    <p className="text-xs font-medium">Back up an existing database first. For a manual update, run the downloaded SQL in the selected POS database.</p>
                    <div className="grid gap-2 pt-1 sm:grid-cols-2">
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => void exportMigrations()}
                      >
                        <Download aria-hidden="true" /> Download latest database update SQL
                      </Button>
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            const authorization = await authorizeDatabaseChange();
                            if (!authorization.ok) return authorization;
                            if (recoveringSavedMigration) return api()!.migrateSavedDatabase();
                            const migrated = await api()!.migrateDatabase(profile);
                            return migrated;
                          })
                        }
                      >
                        <ShieldCheck aria-hidden="true" /> Apply directly and validate again
                      </Button>
                    </div>
                    {migrationExport && !migrationExport.canceled ? <ResultSummary result={migrationExport} /> : null}
                  </div>
                  <Action
                    title={`Validate ${profile.database || "selected database"}`}
                    text="Checks the schema, change tracking, permissions and a test write that rolls back. Validation must pass before saving."
                    busy={busy}
                    onClick={() => run(() => api()!.validateDatabase(profile))}
                    result={result}
                  />
                </div>
              )}
              {step === 6 && (
                <div className="space-y-4">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <ShieldCheck aria-hidden="true" className="size-5 shrink-0 text-emerald-600" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{profile.database} passed validation</span>
                  </p>
                  <Action
                    title="Save and connect"
                    text="Saves the already validated connection, seals the password with Windows DPAPI, and opens the persistent POS connection. It does not migrate or validate again."
                    busy={busy}
                    onClick={() =>
                      run(async () => {
                        const authorization = await authorizeDatabaseChange();
                        if (!authorization.ok) return authorization;
                        await mirrorTerminalConfigToDesktop();
                        const response = await api()!.saveAndConnect(profile);
                        if (response.ok) {
                          setProfile((old) => ({ ...old, password: "" }));
                          try {
                            setState(await api()!.getState());
                          } catch {
                            // Connecting already succeeded. The database status subscription
                            // will refresh this view without falsely reporting setup as failed.
                          }
                          setOpen(false);
                        }
                        return response;
                      })
                    }
                    result={result}
                  />
                </div>
              )}
            </div>
            <div className="flex shrink-0 justify-between items-center gap-1 border-t bg-muted/20 px-3 py-3 sm:px-6 sm:py-4 [@media(max-height:500px)]:py-2">
              <Button
                variant="outline"
                className="px-2 sm:px-4"
                disabled={step === 0 || busy}
                onClick={() => {
                  setResult(null);
                  setStep((value) => value - 1);
                }}
              >
                <ArrowLeft aria-hidden="true" /> Back
              </Button>
              <div className="flex gap-1 sm:gap-2">
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                {step < 6 && <Button
                  className="px-3 sm:min-w-24"
                  disabled={
                    busy ||
                    (step === 1 && Boolean(serverValidation)) ||
                    (step === 3 && !ok) ||
                    (step === 4 && !profile.database) ||
                    (step === 5 && result?.ready !== true) || (step === 5 && !ok)
                  }
                  onClick={() => {
                    setResult(null);
                    setStep((value) => Math.min(6, value + 1));
                  }}
                >
                  {step === 5 ? "Continue to save" : "Next"} <ArrowRight aria-hidden="true" />
                </Button>}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1.5 text-sm">
      <span className="block font-medium">{label}</span>
      {children}
    </label>
  );
}
function Toggle({
  label,
  value,
  change,
}: {
  label: string;
  value: boolean;
  change(value: boolean): void;
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3 py-2">
      <Label>{label}</Label>
      <Switch checked={value} onCheckedChange={change} />
    </div>
  );
}
function Action({
  title,
  text,
  busy,
  onClick,
  result,
}: {
  title: string;
  text: string;
  busy: boolean;
  onClick(): void;
  result: Record<string, unknown> | null;
}) {
  return (
    <div className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-4">
      <p className="text-sm leading-relaxed">{text}</p>
      <Button className="max-w-full max-sm:w-full" disabled={busy} onClick={onClick}>
        {busy ? "Working…" : title}
      </Button>
      {result && <ResultSummary result={result} />}
    </div>
  );
}

function ResultSummary({ result }: { result: Record<string, unknown> }) {
  if (result.ok === false)
    return (
      <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">
        <p className="font-medium">{String(result.error ?? "The check failed.")}</p>
        {result.hint ? <p className="mt-1">{String(result.hint)}</p> : null}
        {result.code ? <p className="mt-1 text-xs">Code: {String(result.code)}</p> : null}
      </div>
    );
  if (typeof result.requiredTables === "number")
    return (() => {
      const missingTables = Array.isArray(result.missingTables) ? result.missingTables.map(String) : [];
      const incompatibleColumns = Array.isArray(result.incompatibleColumns) ? result.incompatibleColumns.map(String) : [];
      const differences = Array.isArray(result.differences) ? result.differences as Array<Record<string, unknown>> : [];
      return <div className="space-y-2 rounded-md bg-muted p-3 text-sm" role="status">
        <div className="grid gap-2 sm:grid-cols-2">
          <span>Required tables: {String(result.requiredTables)}</span>
          <span>Present: {String(result.presentTables ?? 0)}</span>
          <span>Missing: {missingTables.length}</span>
          <span>Columns compatible: {result.columnsCompatible ? "Yes" : "No"}</span>
          <span>Write test: {result.writeTest ? "Passed and rolled back" : "Failed"}</span>
          <span>Status: {result.ready ? "Ready" : String(result.status ?? "Migration required")}</span>
        </div>
        {missingTables.length ? <p className="break-words text-xs text-muted-foreground">Missing tables: {missingTables.join(", ")}</p> : null}
        {incompatibleColumns.length ? <p className="break-words text-xs text-muted-foreground">Table changes required: {incompatibleColumns.join(", ")}</p> : null}
        {differences.length ? <div className="max-h-56 space-y-1 overflow-y-auto rounded border bg-background p-2" aria-label="Schema differences">{differences.map((difference, index) => <div key={`${String(difference.kind)}:${String(difference.table)}:${String(difference.object)}:${index}`} className="text-xs"><span className="font-medium">{[difference.kind, difference.table, difference.object].filter(Boolean).map(String).join(" · ")}</span><span className="text-muted-foreground"> — {String(difference.issue ?? "different")}; expected {String(difference.expected ?? "required")}; actual {String(difference.actual ?? "unknown")}</span></div>)}</div> : null}
      </div>
    })();
  if (result.version || result.edition)
    return (
      <div className="grid gap-2 rounded-md bg-muted p-3 text-sm sm:grid-cols-2" role="status">
        <span>SQL Server: {String(result.version ?? "Detected")}</span>
        <span>Edition: {String(result.edition ?? "Unknown")}</span>
        <span>Login: {String(result.loginName ?? "Verified")}</span>
        <span>Latency: {String(result.latencyMs ?? "—")} ms</span>
        <span>List databases: {result.canListDatabases ? "Allowed" : "Not allowed"}</span>
      </div>
    );
  return (
    <p
      className="rounded-md bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-400"
      role="status"
    >
      {Array.isArray(result.databases)
        ? `${result.databases.length} accessible database${result.databases.length === 1 ? "" : "s"} loaded.`
        : Array.isArray(result.applied)
          ? `${result.applied.length} migration${result.applied.length === 1 ? "" : "s"} applied.`
          : "Completed successfully."}
    </p>
  );
}
