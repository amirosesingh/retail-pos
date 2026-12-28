const { performance } = require("node:perf_hooks");
const { isDeepStrictEqual } = require("node:util");
const { safeError } = require("./errors.cjs");

function escapeOdbc(value) {
  return `{${String(value ?? "").replaceAll("}", "}}")}}`;
}

function connectionString(profile, database = profile.database || "master") {
  const directPort = Number.isInteger(profile.port) && profile.port > 0;
  const server = directPort
    ? `tcp:${profile.host},${profile.port}`
    : `tcp:${profile.host}\\${profile.instanceName}`;
  const parts = [
    "Driver={ODBC Driver 18 for SQL Server}",
    `Server=${server}`,
    `Database=${escapeOdbc(database)}`,
    `Encrypt=${profile.encrypt ? "Yes" : "No"}`,
    `TrustServerCertificate=${profile.trustServerCertificate ? "Yes" : "No"}`,
    `Connection Timeout=${Math.max(1, Math.ceil(profile.connectionTimeoutMs / 1000))}`,
  ];
  if (profile.authMode === "windows") parts.push("Trusted_Connection=Yes");
  else parts.push(`UID=${escapeOdbc(profile.username)}`, `PWD=${escapeOdbc(profile.password)}`);
  return `${parts.join(";")};`;
}

function defaultDriver() {
  return require("mssql/msnodesqlv8");
}

class ConnectionManager {
  #opening = null;
  constructor({ driver = null } = {}) {
    this.driver = driver;
    this.pool = null;
    this.profile = null;
  }
  sql() {
    return this.driver ?? defaultDriver();
  }
  async open(profile) {
    const sql = this.sql();
    const pool = new sql.ConnectionPool({
      connectionString: connectionString(profile),
      pool: { min: 0, max: 10, idleTimeoutMillis: 30_000 },
      requestTimeout: profile.requestTimeoutMs,
    });
    try {
      await pool.connect();
    } catch (error) {
      await pool.close().catch(() => undefined);
      throw error;
    }
    pool.on?.("error", () => { pool.__posConnectionFaulted = true; });
    const previous = this.pool;
    this.pool = pool;
    this.profile = { ...profile, password: undefined };
    // Swap only after the replacement is connected. Reads already in flight
    // may finish on the former pool while every new read sees the new owner.
    if (previous && previous !== pool) await previous.close().catch(() => undefined);
    return pool;
  }
  // Only the initial ODBC login overlaps the local web server launch. Keep the
  // candidate private until validateStartup has checked the saved target again.
  preconnect(profile) {
    if (this.pool || this.#opening) return;
    const candidate = new ConnectionManager({ driver: this.driver });
    const opened = candidate.open(profile).then(() => ({}), error => ({ error }));
    this.#opening = { profile: { ...profile }, candidate, opened };
    return opened.then(() => undefined);
  }
  async discardPreconnect() {
    const opening = this.#opening;
    this.#opening = null;
    if (!opening) return;
    await opening.opened;
    await opening.candidate.close().catch(() => undefined);
  }
  // Validate a private candidate. No application reader or writer can reach
  // its pool until the full schema and write probe both succeed.
  async validateStartup(profile, validate, current) {
    const opening = this.#opening;
    this.#opening = null;
    const reuse = opening && isDeepStrictEqual(opening.profile, profile);
    const candidate = reuse ? opening.candidate : new ConnectionManager({driver:this.driver});
    try {
      if (opening) {
        const { error } = await opening.opened;
        if (!reuse) await opening.candidate.close().catch(() => undefined);
        if (!current() || this.pool) return {ok:false, ready:false, status:"changed", code:"ECURRENT_LOCAL_CONTEXT"};
        if (reuse && error) throw error;
      }
      const pool = reuse && candidate.isConnected() ? candidate.pool : await candidate.open(profile);
      const result = await validate({temporary: async (target, database, work) => {
        if (profile !== target || database !== profile.database) throw new Error("Unexpected validation target.");
        return work(pool);
      }}, profile);
      if (!current() || this.pool) return {ok:false, ready:false, status:"changed", code:"ECURRENT_LOCAL_CONTEXT"};
      if (result.ok && result.ready && candidate.isConnected()) {
        this.pool = pool;
        this.profile = candidate.profile;
        candidate.pool = null;
      }
      return result;
    } finally {
      await candidate.close().catch(() => undefined);
    }
  }
  isConnected() {
    const pool = this.pool;
    if (!pool || pool.__posConnectionFaulted) return false;
    if (typeof pool.connected === "boolean") return pool.connected;
    if (typeof pool.healthy === "boolean") return pool.healthy;
    return true;
  }
  markFaulted() {
    if (this.pool) this.pool.__posConnectionFaulted = true;
  }
  async close() {
    if (this.#opening) await this.discardPreconnect();
    const pool = this.pool;
    this.pool = null;
    this.profile = null;
    if (pool) await pool.close();
  }
  async temporary(profile, database, work) {
    const sql = this.sql();
    const pool = new sql.ConnectionPool({
      connectionString: connectionString(profile, database),
      pool: { min: 0, max: 1, idleTimeoutMillis: 1000 },
      requestTimeout: profile.requestTimeoutMs,
    });
    try {
      await pool.connect();
      return await work(pool);
    } finally {
      await pool.close().catch(() => undefined);
    }
  }
  async testServer(profile) {
    const start = performance.now();
    try {
      return await this.temporary(profile, "master", async (pool) => {
        const result = await pool.request().query(`SELECT
          CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS version,
          CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition,
          ORIGINAL_LOGIN() AS login_name,
          HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW ANY DATABASE') AS can_list_databases`);
        const row = result.recordset?.[0] ?? {};
        return {
          ok: true,
          version: row.version,
          edition: row.edition,
          loginName: row.login_name,
          canListDatabases: Boolean(row.can_list_databases),
          latencyMs: Math.round(performance.now() - start),
        };
      });
    } catch (error) {
      return { ...safeError(error), latencyMs: Math.round(performance.now() - start) };
    }
  }
}

module.exports = { ConnectionManager, connectionString, escapeOdbc };
