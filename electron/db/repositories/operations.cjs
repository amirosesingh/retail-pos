const { normalizeUuidFields, recordId } = require("../../sync/uuid-fields.cjs");
const { loadRegistry } = require("../schema-registry.cjs");
const { assertFinancialWrite } = require("../financial-write-policy.cjs");
const { isFinancialStockUpdate, assertFinancialStockUpdate } = require("../financial-stock-policy.cjs");
const { catalogueStoreIdsProjection } = require("../catalogue-scope.cjs");
const {
  branchPredicate,
  rendererReadBranchPredicate,
  settingsScopePredicate,
} = require("../branch-scope.cjs");
const { toRendererRow, normalizeSettingsScope } = require("../../sync/row-codec.cjs");
const { assertLegacyApply: assertSettingsHandoff } = require("../../sync/grouped-settings-handoff.cjs");
const { cashCheckoutForContext } = require("../../sync/cash-checkout-route.cjs");

const MAX_BATCH_ROWS = 2000;
const MAX_ENCODED_BYTES = 6 * 1024 * 1024;
const MAX_QUERY_ROWS = 2000;
const SNAPSHOT_PAGE_ROWS = 2000;
const MAX_SNAPSHOT_ROWS = 500000;
const DEDICATED_WRITE_TABLES = new Set(["authorization_actions", "authorization_action_history"]);

// Renderer reads are intentionally narrower than the synchronization registry.
// Credentials, recovery secrets, PIN attempts and internal sync tables must
// never become readable merely because a renderer knows their table name.
const SAFE_RENDERER_TABLES = new Set([
  "activity_events", "audit_logs", "authorization_actions", "booking_payments", "bookings",
  "coupon_campaigns", "coupon_events", "coupon_redemptions", "expenses", "held_orders", "issued_vouchers",
  "item_activity_logs", "membership_tiers", "members", "payment_types",
  "pos_settings", "pos_store_settings", "product_barcodes", "product_categories",
  "products", "promotions", "public_flags", "purchase_order_items", "purchase_orders", "nav_pins",
  "receiving_items", "receivings", "sale_items", "sales", "settings_locks",
  "settings_overrides", "settings_scoped", "shift_sessions", "shifts",
  "shift_notifications", "shift_cash_counts", "shift_close_events", "shift_reconciliations", "shift_variance_alerts",
  "stock_adjustments", "stock_count_drafts", "stock_movements",
  "staff_roles", "stock_transfer_items", "stock_transfers", "stores", "suppliers", "terminal_commands", "uom_units",
]);

const { normalizeProductLifecycle, productLifecyclePermission } = require("../../product-lifecycle.cjs");
const writeRows = op => op.kind === "update" ? [op.values ?? {}]
  : op.kind === "delete" ? [] : op.rows ?? (op.values ? [op.values] : []);

function valueForSql(value) {
  if (value === undefined) return null;
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return value;
}

function columnValueForSql(table, name, value) {
  const column = table.columns.find((item) => item.sqlServerColumn === name);
  const type = String(column?.cloudType ?? "").toLowerCase();
  return value !== null && (type === "jsonb" || type.endsWith("[]"))
    ? JSON.stringify(value)
    : valueForSql(value);
}

class OperationsRepository {
  constructor(connectionManager, registry = loadRegistry(), {stockHistory=null,sessionGuard=null}={}) {
    this.sessionGuard=sessionGuard;
    this.connectionManager = connectionManager;
    this.registry = registry;
    this.stockHistory = stockHistory;
    this.tables = new Map((registry.tables ?? []).map((table) => [table.sqlServerTable, table]));
    this.cloudTables = new Map((registry.tables ?? []).map((table) => [table.cloudTable, table]));
  }
  pool() {
    if (!this.connectionManager.pool) throw Object.assign(new Error("SQL Server is not connected."), { code: "EDATABASE" });
    return this.connectionManager.pool;
  }
  validate(ops) {
    if (!Array.isArray(ops) || !ops.length || ops.length > 200) throw new Error("A batch must contain 1 to 200 operations.");
    const encodedBytes = Buffer.byteLength(JSON.stringify(ops), "utf8");
    if (encodedBytes > MAX_ENCODED_BYTES) {
      const largest = ops
        .map((operation) => ({
          table: String(operation?.table ?? "unknown"),
          bytes: Buffer.byteLength(JSON.stringify(operation), "utf8"),
        }))
        .sort((left, right) => right.bytes - left.bytes)[0];
      throw Object.assign(new Error("The operation batch exceeds 6 MiB."), {
        code: "EBATCH_SIZE",
        table: largest?.table ?? null,
        encodedBytes,
        sqlDetail: `encodedBytes=${encodedBytes}; largestBytes=${largest?.bytes ?? 0}`,
      });
    }
    for (const op of ops) {
      if (op.rows) op.rows = normalizeUuidFields(op.rows);
      if (op.values) op.values = normalizeUuidFields(op.values);
      if (op.match) op.match = normalizeUuidFields(op.match);
      if (op.table === "settings_scoped" && [...(op.rows ?? []), op.values, op.match].some(r => ["clearance_campaigns_v1", "clearance_campaigns_up_to_v1", "clearance_campaigns_item_limits_v1"].includes(String(r?.key ?? "").trimEnd().toLowerCase())))
        throw new Error("Use Marketing to update a clearance campaign online.");
      const table = this.tables.get(op?.table);
      if (!table) throw new Error("Unsupported business table.");
      if (["settings_scoped", "settings_overrides"].includes(op.table)) {
        if (op.rows) op.rows = op.rows.map(row => normalizeSettingsScope(op.table, row));
        if (op.values) op.values = normalizeSettingsScope(op.table, op.values);
        if (op.match) op.match = normalizeSettingsScope(op.table, op.match);
      }
      if (!["insert", "upsert", "update", "delete"].includes(op.kind)) throw new Error("Unsupported business operation.");
      if (op.requireMatch !== undefined && typeof op.requireMatch !== "boolean")
        throw new Error("The required-match flag must be a boolean.");
      // Acknowledgement is mutable notification state, not an edit to the
      // append-only event. Its content, audience and identity stay immutable.
      const notificationClear = op.table === "activity_events" && op.kind === "update" &&
        Object.keys(op.values ?? {}).length === 1 && Object.hasOwn(op.values, "cleared_by") &&
        Object.keys(op.match ?? {}).length === 1 && typeof op.match.id === "string" &&
        op.match.id.length > 0 && op.requireMatch === true;
      if (notificationClear) {
        let acknowledgements;
        try { acknowledgements = JSON.parse(op.values.cleared_by); } catch { /* reject below */ }
        if (!Array.isArray(acknowledgements) || !acknowledgements.length || acknowledgements.length > 100 ||
            acknowledgements.some(value => typeof value !== "string" || !value.trim() || value.length > 128))
          throw new Error("A valid notification acknowledgement is required.");
      }
      if (table.updateRule === "append_only" && ["update", "delete"].includes(op.kind) && !notificationClear)
        throw new Error(`${op.table} is append-only and cannot be changed after insertion.`);
      const allowed = new Set(table.columns.map((column) => column.sqlServerColumn));
      const rows = writeRows(op);
      if (rows.length > MAX_BATCH_ROWS) throw Object.assign(new Error("A batch cannot exceed 2,000 rows."), { code: "EBATCH_SIZE", table: op.table });
      for (const row of rows) {
        if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Business rows must be objects.");
        if (op.table === "products") normalizeProductLifecycle(row);
        for (const key of Object.keys(row)) if (!allowed.has(key)) throw new Error(`Unsupported column for ${op.table}.`);
      }
      for (const key of Object.keys(op.match ?? {})) if (!allowed.has(key)) throw new Error(`Unsupported match column for ${op.table}.`);
    }
    return ops;
  }
  assertWriteScope(ops, scopeContext) {
    const { branchId, terminalId } = normalizeUuidFields(scopeContext);
    if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
    const branch = String(branchId);
    const terminal = String(terminalId ?? "");
    for (const op of ops) {
      if (DEDICATED_WRITE_TABLES.has(op.table))
        throw Object.assign(new Error("Authorization rules must use the protected authorization-rule writer."), { code: "EWRITE_SCOPE" });
      const table = this.tables.get(op.table);
      const names = new Set(table.columns.map((column) => column.sqlServerColumn));
      const inserting = op.kind === "insert" || op.kind === "upsert";
      for (const row of inserting ? (op.rows ?? (op.values ? [op.values] : [])) : []) {
        if (names.has("store_id") && recordId(String(row.store_id ?? "")) !== branch)
          throw Object.assign(new Error(`${op.table} must belong to this terminal's branch.`), { code: "EWRITE_SCOPE" });
        if (names.has("branch_id") && recordId(String(row.branch_id ?? "")) !== branch)
          throw Object.assign(new Error(`${op.table} must belong to this terminal's branch.`), { code: "EWRITE_SCOPE" });
        if (names.has("from_store_id") && names.has("to_store_id") && ![row.from_store_id, row.to_store_id].map(value => recordId(String(value))).includes(branch))
          throw Object.assign(new Error("A stock transfer must involve this terminal's branch."), { code: "EWRITE_SCOPE" });
      }
      if (op.table === "pos_settings") {
        if (scopeContext.enforcePermissions !== true || scopeContext.permissions?.can_access_pos_settings !== true || scopeContext.isSettingsAdmin !== true)
          throw Object.assign(new Error("POS settings require a verified settings operator."), { code: "EWRITE_SCOPE" });
        if (op.kind === "delete" || (inserting && (op.rows ?? []).some((row) => Number(row.id) !== 1)) ||
            (op.kind === "update" && Number(op.match?.id) !== 1))
          throw Object.assign(new Error("Only the shared POS settings row may be saved."), { code: "EWRITE_SCOPE" });
      }
      if (["settings_overrides", "settings_scoped"].includes(op.table)) {
        const candidates = inserting ? (op.rows ?? (op.values ? [op.values] : [])) : [op.match ?? {}];
        for (const row of candidates) {
          const scope = String(row.scope ?? "").toLowerCase();
          const scopeId = recordId(String(row.scope_id ?? ""));
          const globalField = op.table === "settings_scoped" && scope === "global" &&
            scopeId === "" && String(row.key ?? "").startsWith("pos_field:") &&
            scopeContext.enforcePermissions === true &&
            scopeContext.permissions?.can_access_pos_settings === true && scopeContext.isSettingsAdmin === true;
          const allowed = globalField || (scope === "branch" && scopeId === branch) || (scopeContext.isSettingsAdmin === true && ((scope === "terminal" && terminal && scopeId === terminal) || (scope === "cluster" && scopeId)));
          if (!allowed) throw Object.assign(new Error("A terminal may only write its own branch or terminal settings."), { code: "EWRITE_SCOPE" });
        }
      }
    }
  }
  async apply(context, operations, scope = {}, beforeCommit, beforeWrite, beforeFinalize) {
    // This callback stays inside Main; IPC handlers pass three arguments and
    // never accept a renderer-controlled trust flag or transaction callback.
    if ((beforeCommit !== undefined && typeof beforeCommit !== "function") ||
        (beforeWrite !== undefined && typeof beforeWrite !== "function") ||
        (beforeFinalize !== undefined && typeof beforeFinalize !== "function"))
      throw new Error("The transaction callback must be an internal function.");
    const ops = this.validate(operations);
    this.assertWriteScope(ops, scope);
    const sessionFence=await require("../shift-session-guard.cjs").preflight(this,ops,scope);
    sessionFence?.();
    const sql = this.connectionManager.sql();
    const transaction = new sql.Transaction(this.pool());
    await transaction.begin(sql.ISOLATION_LEVEL?.SERIALIZABLE);
    let affected = 0;
    let clearanceFence;
    const finalize = () => {
      sessionFence?.();
      clearanceFence?.();
      // No await may separate this Main-only epoch check from commit().
      if (beforeFinalize?.()?.then) throw new Error("The final transaction guard must be synchronous.");
    };
    try {
      if (beforeWrite && await beforeWrite(transaction, ops) === false) {
        // Only Main supplies this callback. A proven protected receipt replay
        // must not re-run an older parent UPDATE over a later recount.
        finalize();
        await transaction.commit();
        return {ok:true,context:String(context ?? "").slice(0,160),affected:0,replayed:true};
      }
      if(scope.verifyClearanceCheckout) clearanceFence=await scope.verifyClearanceCheckout(transaction,ops,scope);
      const history=this.stockHistory?await this.stockHistory.begin(transaction,ops,{
        operationId:require('node:crypto').randomUUID(),branchId:scope.branchId,terminalId:scope.terminalId,
        actorId:scope.activityOperator?.subject,kind:scope.productWriteKind??'general',
      }):null;
      for (const op of ops) affected += await this.applyOperation(transaction, op, scope);
      if (beforeCommit) await beforeCommit(transaction, ops);
      if(this.stockHistory)await this.stockHistory.finish(transaction,history);
      finalize();
      await transaction.commit();
      return { ok: true, context: String(context ?? "").slice(0, 160), affected };
    } catch (error) {
      await Promise.resolve(transaction.rollback()).catch(() => undefined);
      throw error;
    }
  }
  async assertProductPermissions(transaction, op, scope = {}) {
    if (op.table !== "products" || scope.enforcePermissions !== true || scope.isSettingsAdmin === true) return;
    const permissions = scope.permissions ?? {};
    const refuse = () => { throw Object.assign(new Error("Product field permission is required."), { code: "PERMISSION_DENIED" }); };
    if (op.kind === "delete") {
      if (permissions.can_archive_product !== true) refuse();
      return;
    }
    const table = this.tables.get("products");
    const metadata = new Set(["id", "created_at", "updated_at", "row_version"]);
    const stock = new Set(["stock_quantity", "stock_by_store"]);
    if (op.kind === "update" && Object.hasOwn(op.match ?? {}, "cost_price") &&
        !["can_view_inventory", "can_bulk_edit_products", "can_edit_product_price", "can_view_cost_margin"]
          .every(flag => permissions[flag] === true)) refuse();
    const prices = new Set(["selling_price", "cost_price", "ecom_price", "landing_pct"]);
    const canonical = value => Array.isArray(value) ? value.map(canonical)
      : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
    const same = (name, left, right) => {
      if (left == null || right == null) return left == null && right == null;
      const type = String(table.columns.find(column => column.sqlServerColumn === name)?.cloudType ?? "");
      if (/numeric|decimal|integer|bigint|smallint|real|double/.test(type)) return Number(left) === Number(right);
      if (type === "uuid") return recordId(left) === recordId(right);
      return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
    };
    for (const values of writeRows(op)) {
      normalizeProductLifecycle(values);
      const match = ["insert", "upsert"].includes(op.kind) ? { id: values.id } : op.match ?? {};
      if (!Object.keys(match).length || Object.values(match).some(value => value === undefined)) refuse();
      const request = new (this.connectionManager.sql().Request)(transaction);
      const where = Object.entries(match).map(([name, value], index) => {
        if (value === null) return `[${name}] IS NULL`;
        request.input(`product_match_${index}`, valueForSql(value));
        return `[${name}]=@product_match_${index}`;
      }).join(" AND ");
      const result = await request.query(`SELECT * FROM dbo.products WITH (UPDLOCK,HOLDLOCK) WHERE ${where};`);
      if (!result.recordset?.length && ["insert", "upsert"].includes(op.kind)) {
        if (permissions.can_add_new_product !== true) refuse();
        continue;
      }
      for (const current of result.recordset ?? []) {
        const existing = toRendererRow(table, current);
        for (const [field, value] of Object.entries(values)) {
          if (metadata.has(field) || stock.has(field) || same(field, value, existing[field])) continue;
          if (field === "ecom_price" && permissions.can_publish_product !== true) refuse();
          const permitted = prices.has(field)
            ? permissions.can_edit_product_price === true ||
              (field === "cost_price" && scope.productWriteKind === "receiving" && permissions.can_receive_purchase_order === true)
            : productLifecyclePermission(field, value) ? permissions[productLifecyclePermission(field, value)] === true
            : ["ecom_visible", "ecom_enabled", "is_published"].includes(field) ? permissions.can_publish_product === true
            : ["barcode_aliases", "barcode_variants"].includes(field) ? permissions.can_link_product_barcode === true
            : permissions.can_edit_product_details === true;
          if (!permitted) refuse();
        }
      }
    }
  }
  async assertMemberPermissions(transaction, op, scope = {}) {
    if (op.table !== "members" || scope.enforcePermissions !== true) return;
    const permissions = scope.permissions ?? {};
    const rows = writeRows(op).map(row => ({ ...(op.match ?? {}), ...row }));
    if (scope.memberAccrual?.size && ['insert','upsert'].includes(op.kind)) {
      for (const row of rows) {
        const accrual = scope.memberAccrual.get(String(row.id).toLowerCase());
        if (!accrual) throw Object.assign(new Error("The member is unrelated to this sale."), {code:"PERMISSION_DENIED"});
        const current = await new (this.connectionManager.sql().Request)(transaction).input('member',row.id)
          .query('SELECT * FROM dbo.members WITH (UPDLOCK,HOLDLOCK) WHERE id=@member;');
        const existing=current.recordset?.[0] ? toRendererRow(this.tables.get('members'), current.recordset[0]) : null;
        if (!existing) throw Object.assign(new Error("Create the member before taking this sale."), {code:"PERMISSION_DENIED"});
        for (const field of Object.keys(row)) {
          if (['id','updated_at','row_version','loyalty_points','total_spent'].includes(field)) continue;
          if ((field === 'tier_id' ? String(row[field] ?? '').toLowerCase() : String(row[field] ?? '')) !==
              (field === 'tier_id' ? String(existing[field] ?? '').toLowerCase() : String(existing[field] ?? '')))
            throw Object.assign(new Error("A sale cannot edit member details or tier."), {code:"PERMISSION_DENIED"});
        }
        const expectedPoints=Number(existing.loyalty_points ?? 0)+accrual.points;
        const expectedSpent=Number(existing.total_spent ?? 0)+accrual.spent;
        if (!Number.isFinite(Number(row.loyalty_points)) || !Number.isFinite(Number(row.total_spent)) || expectedPoints<0 || Math.abs(Number(row.loyalty_points)-expectedPoints)>0.001 ||
            Math.abs(Number(row.total_spent)-expectedSpent)>0.001)
          throw Object.assign(new Error("Member balance changed. Reload the member and retry."), {code:"EMEMBER_BALANCE"});
      }
      return;
    }
    if (permissions.can_add_member !== true) {
      throw Object.assign(new Error("Member management permission is required."), {
        code: "PERMISSION_DENIED",
      });
    }
    if (op.kind === "delete" || permissions.can_edit_member_points === true) return;
    if (op.kind === "update") {
      const protectedValues = Object.fromEntries(
        Object.entries(op.values ?? {}).filter(([column]) =>
          ["loyalty_points", "total_spent", "tier_id"].includes(column)),
      );
      if (!Object.keys(protectedValues).length) return;
      const match = Object.entries(op.match ?? {});
      if (!match.length) return;
      const request = new (this.connectionManager.sql().Request)(transaction);
      match.forEach(([, value], index) => {
        if (value !== null) request.input(`member_match_${index}`, valueForSql(value));
      });
      const where = match.map(([column, value], index) =>
        value === null ? `[${column}] IS NULL` : `[${column}]=@member_match_${index}`).join(" AND ");
      const current = await request.query(
        `SELECT loyalty_points,total_spent,tier_id FROM dbo.members WITH (UPDLOCK,HOLDLOCK) WHERE ${where};`,
      );
      const changed = (current.recordset ?? []).some((existing) =>
        (protectedValues.loyalty_points !== undefined && Number(protectedValues.loyalty_points) !== Number(existing.loyalty_points)) ||
        (protectedValues.total_spent !== undefined && Number(protectedValues.total_spent) !== Number(existing.total_spent)) ||
        (protectedValues.tier_id !== undefined && String(protectedValues.tier_id ?? "") !== String(existing.tier_id ?? "")),
      );
      if (changed) {
        throw Object.assign(new Error("Member points and tier permission is required."), {
          code: "PERMISSION_DENIED",
        });
      }
      return;
    }
    for (const row of rows) {
      if (!row?.id) continue;
      const current = await new (this.connectionManager.sql().Request)(transaction)
        .input("member_id", row.id)
        .query("SELECT loyalty_points,total_spent,tier_id FROM dbo.members WITH (UPDLOCK,HOLDLOCK) WHERE id=@member_id;");
      const existing = current.recordset?.[0];
      const changesProtectedValue = existing
        ? (row.loyalty_points !== undefined && Number(row.loyalty_points) !== Number(existing.loyalty_points)) ||
          (row.total_spent !== undefined && Number(row.total_spent) !== Number(existing.total_spent)) ||
          (row.tier_id !== undefined && String(row.tier_id ?? "") !== String(existing.tier_id ?? ""))
        : Number(row.loyalty_points ?? 0) !== 0 || Number(row.total_spent ?? 0) !== 0;
      if (changesProtectedValue) {
        throw Object.assign(new Error("Member points and tier permission is required."), {
          code: "PERMISSION_DENIED",
        });
      }
    }
  }
  async assertSettingsPermissions(transaction, op, scope = {}) {
    if (scope.enforcePermissions !== true) return;
    const admin = scope.isSettingsAdmin === true;
    if (["pos_settings", "settings_locks", "public_flags", "payment_types"].includes(op.table) && !admin)
      throw Object.assign(new Error("Global settings require an administrator."), {code:"PERMISSION_DENIED"});
    if (!["settings_overrides", "settings_scoped"].includes(op.table)) return;
    const records = ["insert", "upsert"].includes(op.kind) ? writeRows(op) : [{...(op.match ?? {}), ...(op.values ?? {})}];
    for (const row of records) {
      const tier = String(row.scope ?? "").toLowerCase();
      if (!admin && op.table === "settings_scoped" && tier === "global")
        throw Object.assign(new Error("Global settings require an administrator."), {code:"PERMISSION_DENIED"});
      if (op.table !== "settings_overrides") continue;
      if (!admin && (scope.permissions?.can_access_pos_settings !== true || tier !== "branch" || String(row.scope_id ?? "").toLowerCase() !== String(scope.branchId ?? "").toLowerCase()))
        throw Object.assign(new Error("Only permitted settings for this branch may be changed."), {code:"PERMISSION_DENIED"});
      if (!admin) {
        if (!row.section) throw Object.assign(new Error("A settings section is required."), {code:"PERMISSION_DENIED"});
        const lock = await new (this.connectionManager.sql().Request)(transaction).input("section", row.section)
          .query("SELECT locked FROM dbo.settings_locks WITH (UPDLOCK,HOLDLOCK) WHERE section=@section;");
        if (lock.recordset?.[0]?.locked)
          throw Object.assign(new Error("This setting is locked by an administrator."), {code:"PERMISSION_DENIED"});
      }
    }
  }
  async assertShiftOpening(transaction, op, scope = {}) {
    if (op.table !== "shifts" || scope.enforcePermissions !== true) return;
    if (scope.permissions?.can_open_shift !== true)
      throw Object.assign(new Error("Opening a shift requires permission."), { code: "PERMISSION_DENIED" });
    if (!["insert", "upsert"].includes(op.kind))
      throw Object.assign(new Error("Shift closing must use the protected cash-count workflow."), { code: "PERMISSION_DENIED" });
    for (const row of writeRows(op)) {
      if (row.closed_at != null || row.counted_cash != null || row.closing_float != null ||
          (row.status != null && row.status !== "OPEN") || (row.state != null && row.state !== "ACTIVE"))
        throw Object.assign(new Error("Shift closing must use the protected cash-count workflow."), { code: "PERMISSION_DENIED" });
      if (!Number.isFinite(Number(row.opening_float)) || Number(row.opening_float) < 0)
        throw Object.assign(new Error("Opening float must be a finite non-negative amount."), { code: "ESHIFT_INPUT" });
      const { readShiftRules } = require('../shift-sharing.cjs');
      const rules = await readShiftRules(this.connectionManager, transaction, scope.branchId);
      const sharing = rules.sharing || scope.managementDevice === true;
      if (!sharing && (!scope.terminalId || String(row.terminal_id).toLowerCase() !== String(scope.terminalId).toLowerCase()))
        throw Object.assign(new Error('A shift must be opened for this registered till.'), { code: 'ESHIFT_TERMINAL' });
      const current = await new (this.connectionManager.sql().Request)(transaction)
        .input("branch", scope.branchId)
        .input('terminal', scope.terminalId ?? null)
        .input('sharing', sharing)
        .query("SELECT id FROM dbo.shifts WITH (UPDLOCK,HOLDLOCK) WHERE store_id=@branch AND closed_at IS NULL AND status=N'OPEN' AND (@sharing=1 OR terminal_id=@terminal);");
      if (current.recordset?.length)
        throw Object.assign(new Error("A shift is already open for this branch. Refresh the shift status to continue it."), { code: "ESHIFT_OPEN" });
    }
  }
  async assertCheckoutShift(transaction, op, scope = {}) {
    if (op.table !== 'sales' || scope.enforcePermissions !== true || scope.managementDevice === true || !['insert', 'upsert'].includes(op.kind)) return;
    const { readShiftRules, requireOwnShift } = require('../shift-sharing.cjs');
    const rules = await readShiftRules(this.connectionManager, transaction, scope.branchId);
    if (rules.sharing) return;
    for (const row of writeRows(op)) {
      const result = await new (this.connectionManager.sql().Request)(transaction)
        .input('sale', row.id).input('shift', row.shift_id ?? null).input('branch', scope.branchId)
        .query("IF EXISTS(SELECT 1 FROM dbo.sales WITH(UPDLOCK,HOLDLOCK) WHERE id=TRY_CONVERT(uniqueidentifier,@sale)) SELECT CAST(1 AS bit) already_saved; ELSE SELECT terminal_id FROM dbo.shifts WITH(UPDLOCK,HOLDLOCK) WHERE id=TRY_CONVERT(uniqueidentifier,@shift) AND store_id=@branch;");
      if (result.recordset?.[0]?.already_saved) continue;
      requireOwnShift(result.recordset?.[0], scope.terminalId, false);
    }
  }
  async assertLegacyExchange(transaction, op, scope = {}) {
    if (op.table !== "sales") return;
    for (const row of writeRows(op)) {
      const reference = String(row.original_bill_number ?? "");
      if (!reference.startsWith("OLDPOS:")) continue;
      if (scope.enforcePermissions === true && scope.isSettingsAdmin !== true)
        throw Object.assign(new Error("Only an administrator can enter an old POS exchange."), {code:"PERMISSION_DENIED"});
      if (!row.id || !row.is_exchange || reference.length <= 7 || reference.length > 107 || reference !== reference.toUpperCase() || !Number.isFinite(Number(row.total_amount)) || Number(row.total_amount) < 0 || !(Number(row.exchange_credit) > 0))
        throw Object.assign(new Error("Invalid old POS exchange. Add an equal or higher-value replacement."), {code:"EEXCHANGE_STATE"});
      const duplicate = await new (this.connectionManager.sql().Request)(transaction)
        .input("reference", reference).input("branch", String(scope.branchId ?? row.store_id ?? "")).input("saleId", row.id)
        .query("SELECT id FROM dbo.sales WITH (UPDLOCK,HOLDLOCK) WHERE store_id=@branch AND original_bill_number=@reference AND id<>@saleId;");
      if (duplicate.recordset?.length)
        throw Object.assign(new Error("This old POS receipt has already been exchanged at this branch."), {code:"EEXCHANGE_STATE"});
    }
  }
  async applyOperation(transaction, op, scope = {}) {
    scope = normalizeUuidFields(scope);
    if (op.table === "pos_store_settings") await assertSettingsHandoff(transaction, scope.branchId);
    if (op.table === "products" && scope.enforcePermissions === true && writeRows(op).some(row => Object.hasOwn(row, "catalogue_store_ids")))
      throw Object.assign(new Error("Catalogue transfer provenance is centrally managed."), { code: "PERMISSION_DENIED" });
    const financialStock = isFinancialStockUpdate(op, scope);
    if (financialStock) {
      const current = await new (this.connectionManager.sql().Request)(transaction)
        .input("product", op.match.id).input("branch", scope.branchId)
        .query(`SELECT source.* FROM dbo.products source WITH (UPDLOCK,HOLDLOCK) WHERE source.id=@product AND (${rendererReadBranchPredicate(this.registry, this.tables.get("products"), "source")});`);
      assertFinancialStockUpdate(op, scope, current.recordset?.[0]);
    }
    const replacementSaleId = scope.enforcePermissions === true ? assertFinancialWrite(op, scope) : null;
    if (replacementSaleId) {
      // An immutable upsert can be a no-op. Verify the persisted replacement,
      // not merely the renderer's proposed exchange header, in this transaction.
      const replacement = await new (this.connectionManager.sql().Request)(transaction)
        .input("replacement", replacementSaleId).input("branch", scope.branchId)
        .input("bill", op.values.exchanged_to_bill_number).input("original", op.match.bill_number)
        .query("SELECT id FROM dbo.sales WITH (UPDLOCK,HOLDLOCK) WHERE id=@replacement AND store_id=@branch AND bill_number=@bill AND original_bill_number=@original AND is_exchange=1 AND is_refunded=0;");
      if (!replacement.recordset?.length)
        throw Object.assign(new Error("The matching replacement exchange bill is not saved."), { code: "PERMISSION_DENIED" });
    }
    if (op.table === "activity_events" && op.kind === "update") {
      const operator = scope.activityOperator;
      if (!operator?.subject || !scope.branchId)
        throw Object.assign(new Error("A verified notification operator is required."), { code: "PERMISSION_DENIED" });
      const Request = this.connectionManager.sql().Request;
      const account = await new Request(transaction).input("subject", operator.subject)
        .query("SELECT TOP(1) id,user_id,email FROM dbo.app_users WHERE is_active=1 AND (user_id=@subject OR email=@subject);");
      const person = account.recordset?.[0];
      const ids = [operator.subject, person?.id, person?.user_id, person?.email].filter(Boolean).map(value => String(value).toLowerCase());
      const result = await new Request(transaction).input("event", op.match.id)
        .query("SELECT store_id,terminal_id,event_type,meta,cleared_by FROM dbo.activity_events WITH (UPDLOCK,HOLDLOCK) WHERE id=@event;");
      const event = result.recordset?.[0];
      if (!event) throw Object.assign(new Error("Notification not found."), { code: "PERMISSION_DENIED" });
      let meta = event.meta;
      if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = {}; } }
      meta = meta && typeof meta === "object" ? meta : {};
      const values = value => Array.isArray(value) ? value.map(item => String(item).toLowerCase()) : [];
      const audience = String(meta.audience ?? "").toLowerCase();
      const users = values(meta.audience_user_ids);
      if (audience && audience !== "configured_approvers") users.push(audience);
      const roles = values(meta.audience_roles);
      const terminal = String(meta.audience_terminal_id ?? "").toLowerCase();
      const sameBranch = !event.store_id || String(event.store_id).toLowerCase() === String(scope.branchId).toLowerCase();
      const targeted = !!audience || users.length || roles.length || !!terminal;
      const operational = ["stock_request_received","transfer_sent","transfer_received","po_finalised"].includes(event.event_type);
      const sensitive = ["sale_complete","sale_refund","sale_void","shift_open","shift_close","shift_cash_variance","drawer_open","xreport_print"].includes(event.event_type);
      const legacyVisible = targeted
        ? sameBranch && (users.some(id => ids.includes(id)) || roles.includes(operator.role) || (terminal && terminal === String(scope.terminalId ?? "").toLowerCase()))
        : operational ? !!event.store_id && sameBranch
        : sensitive ? operator.role === "admin"
        : operator.mayViewGeneralActivity && (operator.role === "admin" || sameBranch);
      // Saved channel routes supersede the legacy audience (which can contain
      // push-only recipients). A terminal app route is also a valid recipient.
      const routes = meta.notification_routes;
      const routed = routes && typeof routes === "object";
      const selected = routed && (values(routes.app).some(id => ids.includes(id)) ||
        (scope.terminalId && values(routes.terminalApp).includes(String(scope.terminalId).toLowerCase())));
      const visible = routed ? selected && (sameBranch || operator.role === "admin")
        : meta.in_app_disabled !== true && legacyVisible;
      if (!visible) throw Object.assign(new Error("Notification access denied."), { code: "PERMISSION_DENIED" });
      // columnValueForSql owns JSON encoding for text[] columns. Supplying a
      // pre-encoded string here double-encodes it and violates ISJSON checks.
      let acknowledged = event.cleared_by;
      if (typeof acknowledged === "string") { try { acknowledged = JSON.parse(acknowledged); } catch { acknowledged = []; } }
      const previous = Array.isArray(acknowledged) ? acknowledged.filter(value => typeof value === "string" && value) : [];
      op = { ...op, values: { cleared_by: [...new Set([...previous, String(person?.id ?? operator.subject)])] } };
    }
    await this.assertLegacyExchange(transaction, op, scope);
    await this.assertProductPermissions(transaction, op, scope);
    await this.assertSettingsPermissions(transaction, op, scope);
    await this.assertShiftOpening(transaction, op, scope);
    if (op.table === "held_orders" && this.sessionGuard && scope.enforcePermissions === true)
      await require("../held-draft-guard.cjs").assertDraft(this, transaction, op, writeRows(op), scope.branchId);
    if(op.table==="shift_sessions" && this.sessionGuard){
      if(!["insert","upsert"].includes(op.kind))throw Object.assign(new Error("Use the shift session writer."),{code:"ESHIFT_SESSION_CLOSED"});
      for(const row of writeRows(op))await require("../shift-session-guard.cjs").assertLocal(this,transaction,row,scope.branchId);
    }
    await this.assertCheckoutShift(transaction, op, scope);
    const { branchId, terminalId } = scope;
    await this.assertMemberPermissions(transaction, op, scope);
    const table = this.tables.get(op.table);
    const primary = table.columns.filter((column) => column.primaryKey).map((column) => column.sqlServerColumn);
    const hasRowVersion = table.columns.some((column) => column.sqlServerColumn === "row_version");
    const cashContext = scope.cashCheckoutContext;
    if (cashContext && !cashCheckoutForContext(cashContext)) throw new Error("Invalid cash checkout tracking context.");
    const taggedQuery = (request, statement, declaration = "") => {
      if (!cashContext) return request.query(declaration + statement);
      request.input("cashCheckoutContext", this.connectionManager.sql().VarBinary(128), cashContext);
      return request.query(`${declaration}WITH CHANGE_TRACKING_CONTEXT (@cashCheckoutContext) ${statement}`);
    };
    if (op.kind === "insert" || op.kind === "upsert") {
      let affected = 0;
      for (const row of op.rows ?? (op.values ? [op.values] : [])) {
        // Every versioned record starts at revision 1. Some legacy SQL Server
        // tables still have a DEFAULT 0, and omitting the value here allowed a
        // brand-new offline product to reach the cloud at revision 0.
        const normalizedRow = hasRowVersion && row.row_version == null
          ? { ...row, row_version: 1 }
          : row;
        const columns = Object.keys(normalizedRow);
        if (!columns.length || primary.some((key) => normalizedRow[key] == null)) throw new Error(`A complete stable key is required for ${op.table}.`);
        const request = new (this.connectionManager.sql().Request)(transaction);
        request.input("branch", String(branchId));
        request.input("terminal", String(terminalId ?? ""));
        columns.forEach((column, index) => request.input(`v${index}`, columnValueForSql(table, column, normalizedRow[column])));
        const source = columns.map((column, index) => `@v${index} AS [${column}]`).join(",");
        const on = primary.map((column) => `target.[${column}]=source.[${column}]`).join(" AND ");
        const updates = columns.filter((column) => !primary.includes(column) && column !== "row_version").map((column) =>
          op.table === "products" && column === "owner_store_id"
            ? "target.[owner_store_id]=COALESCE(NULLIF(LTRIM(RTRIM(source.[owner_store_id])),N''),target.[owner_store_id])"
            : `target.[${column}]=source.[${column}]`);
        if (hasRowVersion) updates.push("target.[row_version]=COALESCE(target.[row_version],0)+1");
        const update = updates.join(",");
        const insertColumns = columns.map((column) => `[${column}]`).join(",");
        const insertValues = columns.map((column) => `source.[${column}]`).join(",");
        const matched = op.kind === "upsert" && update && !["immutable_reversal", "movement_delta"].includes(table.conflictRule) ? `WHEN MATCHED THEN UPDATE SET ${update}` : "";
        const ownership = this.branchPredicate(table, "candidate");
        const scopedSource = ownership ? `(SELECT * FROM (SELECT ${source}) candidate WHERE ${ownership})` : `(SELECT ${source})`;
        const savedProductScope = op.table === "products" && op.kind === "upsert" ? this.branchPredicate(table, "saved") : null;
        // The candidate's owner only authorizes an insert. Check the saved
        // owner before a matching upsert and before the aggregate can journal it.
        const productScopeGuard = savedProductScope ? `IF EXISTS (
          SELECT 1 FROM dbo.products saved WITH (UPDLOCK,HOLDLOCK)
          WHERE ${primary.map(column => `saved.[${column}]=@v${columns.indexOf(column)}`).join(" AND ")}
            AND NOT (${savedProductScope})
        ) BEGIN SELECT 1 AS product_scope_denied; RETURN; END;` : "";
        const result = await taggedQuery(request, `MERGE dbo.[${op.table}] WITH (HOLDLOCK) AS target USING ${scopedSource} AS source ON ${on} ${matched} WHEN NOT MATCHED THEN INSERT (${insertColumns}) VALUES (${insertValues});`, productScopeGuard);
        if (result.recordset?.[0]?.product_scope_denied === 1)
          throw Object.assign(new Error("The saved product belongs to another branch."), { code: "SYNC_BRANCH_FORBIDDEN", table: "products" });
        affected += result.rowsAffected?.reduce((sum, count) => sum + count, 0) ?? 0;
      }
      return affected;
    }
    const match = Object.entries(op.match ?? {});
    if (!match.length) throw new Error("Update and delete operations require a match.");
    const request = new (this.connectionManager.sql().Request)(transaction);
    request.input("branch", String(branchId));
    request.input("terminal", String(terminalId ?? ""));
    match.forEach(([, value], index) => { if (value !== null) request.input(`m${index}`, valueForSql(value)); });
    const where = match.map(([column, value], index) => value === null ? `[${column}] IS NULL` : `[${column}]=@m${index}`).join(" AND ");
    let query, declaration;
    const ownership = financialStock ? rendererReadBranchPredicate(this.registry, table, "source") : this.branchPredicate(table, "source");
    const writableSetting = op.table === "settings_scoped" ? " AND source.[key] NOT IN (N'clearance_campaigns_v1',N'clearance_campaigns_up_to_v1',N'clearance_campaigns_item_limits_v1')" : "";
    const restrictedWhere = `${where}${ownership ? ` AND (${ownership})` : ""}${writableSetting}`;
    if (op.kind === "delete" && table.deleteRule === "tombstone" && table.columns.some((column) => column.sqlServerColumn === "deleted_at")) {
      request.input("deletedAt", new Date().toISOString());
      const setters = ["[deleted_at]=@deletedAt"];
      if (table.columns.some((column) => column.sqlServerColumn === "updated_at")) setters.push("[updated_at]=@deletedAt");
      if (hasRowVersion) setters.push("[row_version]=COALESCE([row_version],0)+1");
      query = `UPDATE source SET ${setters.join(",")} FROM dbo.[${op.table}] source WHERE ${restrictedWhere};`;
    }
    else if (op.kind === "delete") query = `DELETE source FROM dbo.[${op.table}] source WHERE ${restrictedWhere};`;
    else {
      const values = Object.entries(op.values ?? {}).filter(([column]) => column !== "row_version");
      if (!values.length && !hasRowVersion) return 0;
      values.forEach(([column, value], index) => request.input(`v${index}`, columnValueForSql(table, column, value)));
      const setters = values.map(([column], index) => `[${column}]=@v${index}`);
      if (cashContext && financialStock) {
        const { stockLifecycleDeclaration, stockLifecycleAssignments } = require("../../sync/grouped-live-stock.cjs");
        const total = values.findIndex(([column]) => column === "stock_quantity");
        setters.push(stockLifecycleAssignments("source", `@v${total}`));
        declaration = stockLifecycleDeclaration;
      }
      if (hasRowVersion) setters.push("[row_version]=COALESCE([row_version],0)+1");
      query = `UPDATE source SET ${setters.join(",")} FROM dbo.[${op.table}] source WHERE ${restrictedWhere};`;
    }
    const result = await taggedQuery(request, query, declaration);
    return result.rowsAffected?.reduce((sum, count) => sum + count, 0) ?? 0;
  }
  branchPredicate(table, alias = "source", seen = new Set()) {
    return branchPredicate(this.registry, table, alias, seen);
  }
  async inventoryCatalogueTotals(branchId) {
    const predicate = rendererReadBranchPredicate(this.registry, this.tables.get("products"), "source");
    const result = await this.pool().request().input("branch", branchId).query(`
      IF NOT EXISTS(SELECT 1 FROM dbo.stores WHERE id=@branch)
        THROW 51001, 'The catalogue location is not present in this local database.', 1;
      SELECT @branch AS branchId,COUNT_BIG(*) AS total,
        COUNT_BIG(CASE WHEN balance.quantity>0 THEN 1 END) AS active
      FROM dbo.products source
      OUTER APPLY (
        SELECT SUM(TRY_CONVERT(decimal(38,8),stock.[value])) AS quantity
        FROM OPENJSON(CASE WHEN ISJSON(source.stock_by_store)=1
          THEN source.stock_by_store ELSE N'{}' END) stock
        WHERE LTRIM(RTRIM(stock.[key])) COLLATE Latin1_General_100_BIN2=@branch COLLATE Latin1_General_100_BIN2
          OR (LEN(@branch)=36 AND TRY_CONVERT(uniqueidentifier,@branch) IS NOT NULL
            AND LOWER(LTRIM(RTRIM(stock.[key]))) COLLATE DATABASE_DEFAULT=LOWER(@branch) COLLATE DATABASE_DEFAULT)
      ) balance
      WHERE source.deleted_at IS NULL AND (${predicate});
    `);
    const row = result.recordset?.[0];
    const total = Number(row?.total), active = Number(row?.active);
    if (row?.branchId !== branchId || !Number.isSafeInteger(total) || !Number.isSafeInteger(active) ||
        active < 0 || total < active) throw new Error("SQL Server did not confirm the catalogue totals.");
    return { branchId, total, active, archived: total - active };
  }
  // Only the workspace limit matters on login. Inventory still calculates
  // exact stock totals on demand. Use the same branch scope as the page read.
  async checkCatalogueCapacity(branchId) {
    const predicate = rendererReadBranchPredicate(this.registry, this.tables.get("products"), "source");
    if (!predicate) throw new Error("The catalogue scope is unavailable.");
    const result = await this.pool().request()
      .input("branch", branchId)
      .input("probe", MAX_SNAPSHOT_ROWS + 1)
      .query(`
        IF NOT EXISTS(SELECT 1 FROM dbo.stores WHERE id=@branch)
          THROW 51001, 'The catalogue location is not present in this local database.', 1;
        SELECT @branch AS branchId, COUNT_BIG(*) AS total
        FROM (
          SELECT TOP (@probe) 1 AS present FROM dbo.products source
          WHERE source.deleted_at IS NULL AND (${predicate})
        ) eligible;
      `);
    const row = result.recordset?.[0];
    const total = Number(row?.total);
    if (row?.branchId !== branchId || row?.total == null || !Number.isSafeInteger(total) || total < 0)
      throw new Error("SQL Server did not confirm the catalogue size.");
    if (total > MAX_SNAPSHOT_ROWS)
      throw Object.assign(new Error("Use Inventory to view the exact database catalogue totals. The full terminal snapshot exceeds the workspace limit."),
        { code: "ESNAPSHOT_LIMIT", table: "products" });
  }
  async snapshotRows(name, branchId = null, onProgress = () => {}) {
    const table = this.tables.get(name);
    if (!table) return [];
    const names = new Set(table.columns.map((column) => column.sqlServerColumn));
    const where = [];
    if (names.has("deleted_at")) where.push("deleted_at IS NULL");
    const isProductCatalogue = name === "products";
    if (isProductCatalogue) where.push(rendererReadBranchPredicate(this.registry, table, "source"));
    let afterProductId = null;
    const sql = this.connectionManager.sql();
    const transaction = new sql.Transaction(this.pool());
    await transaction.begin(sql.ISOLATION_LEVEL?.READ_COMMITTED);
    const rows = [];
    try {
      for (let offset = 0; offset <= MAX_SNAPSHOT_ROWS; offset += SNAPSHOT_PAGE_ROWS) {
        const request = new sql.Request(transaction)
          .input("offset", isProductCatalogue ? 0 : offset).input("limit", SNAPSHOT_PAGE_ROWS);
        const pageWhere = [...where];
        if (isProductCatalogue) {
          request.input("branch", branchId == null ? null : String(branchId));
          // Concurrent deletes or inserts before this cursor must not shift
          // the remaining SQL Server pages. Compare in native GUID order.
          if (afterProductId !== null) {
            request.input("afterProductId", afterProductId);
            pageWhere.push("source.[id]>CONVERT(uniqueidentifier,@afterProductId)");
          }
        }
        const page = await request.query(`SELECT ${isProductCatalogue ? `source.*,${catalogueStoreIdsProjection(this.registry)} AS [_catalogue_store_ids]` : "*"} FROM dbo.[${name}]${isProductCatalogue ? " source" : ""} ${pageWhere.length ? `WHERE ${pageWhere.join(" AND ")}` : ""} ORDER BY [id] OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;`);
        const pageRows = page.recordset ?? [];
        // The extra empty page proves that exactly MAX_SNAPSHOT_ROWS is safe;
        // any row beyond it must fail visibly instead of being silently omitted.
        if (offset >= MAX_SNAPSHOT_ROWS) {
          if (pageRows.length === 0) {
            await transaction.commit();
            return rows;
          }
          break;
        }
        rows.push(...pageRows.map((row) => toRendererRow(table, row)));
        onProgress({ table: name, completed: rows.length });
        if (pageRows.length < SNAPSHOT_PAGE_ROWS) {
          await transaction.commit();
          return rows;
        }
        if (isProductCatalogue) {
          const lastId = pageRows.at(-1)?.id;
          if (typeof lastId !== "string" || !lastId || lastId === afterProductId) {
            throw Object.assign(new Error("SQL Server returned an invalid product catalogue cursor."), {
              code: "ESNAPSHOT_CURSOR",
              table: name,
            });
          }
          afterProductId = lastId;
        }
        // Large catalogues must leave time for IPC and other Main-process work
        // between SQL pages instead of chaining immediately resolved queries.
        await new Promise((resolve) => setImmediate(resolve));
      }
      throw Object.assign(new Error(`${name} exceeds the supported 500,000-row terminal snapshot.`), {
        code: "ESNAPSHOT_LIMIT",
        table: name,
      });
    } catch (error) {
      await Promise.resolve(transaction.rollback()).catch(() => undefined);
      throw error;
    }
  }
  async query(branchId, tableName, options = {}, terminalId = null) {
    const table = this.cloudTables.get(String(tableName ?? ""));
    if (!table || !SAFE_RENDERER_TABLES.has(table.cloudTable)) {
      throw Object.assign(new Error("Unsupported local business read."), { code: "EQUERY_TABLE" });
    }
    if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
    const byCloud = new Map(table.columns.map((column) => [column.cloudColumn, column]));
    const requested = String(options.columns ?? "*").trim();
    const columns = requested === "*"
      ? table.columns
      : requested.split(",").map((name) => byCloud.get(name.trim())).filter(Boolean);
    if (!columns.length || (requested !== "*" && columns.length !== requested.split(",").length)) {
      throw Object.assign(new Error("Unsupported local query column."), { code: "EQUERY_COLUMN" });
    }
    const request = this.pool().request()
      .input("branch", String(branchId))
      .input("terminal", String(terminalId ?? ""));
    const where = [];
    const scope = settingsScopePredicate(table) ??
      rendererReadBranchPredicate(this.registry, table);
    if (scope) where.push(scope);
    let parameter = 0;
    for (const [cloudColumn, value] of Object.entries(options.match ?? {})) {
      const column = byCloud.get(cloudColumn);
      if (!column) throw Object.assign(new Error("Unsupported local match column."), { code: "EQUERY_COLUMN" });
      if (value === null) where.push(`source.[${column.sqlServerColumn}] IS NULL`);
      else {
        const name = `match${parameter++}`;
        request.input(name, valueForSql(value));
        where.push(`source.[${column.sqlServerColumn}]=@${name}`);
      }
    }
    if (options.in) {
      const column = byCloud.get(options.in.column);
      const values = Array.isArray(options.in.values) ? options.in.values.slice(0, MAX_QUERY_ROWS) : [];
      if (!column) throw Object.assign(new Error("Unsupported local list column."), { code: "EQUERY_COLUMN" });
      if (!values.length) return { ok: true, rows: [] };
      const names = values.map((value) => {
        const name = `in${parameter++}`;
        request.input(name, valueForSql(value));
        return `@${name}`;
      });
      where.push(`source.[${column.sqlServerColumn}] IN (${names.join(",")})`);
    }
    if (options.dateRange) {
      const column = byCloud.get(options.dateRange.column);
      const start = Date.parse(options.dateRange.from);
      const end = Date.parse(options.dateRange.to);
      if (!column || !Number.isFinite(start) || !Number.isFinite(end) || start > end)
        throw Object.assign(new Error("Invalid local query date range."), { code: "EQUERY_RANGE" });
      request.input("rangeFrom", new Date(start).toISOString());
      request.input("rangeTo", new Date(end).toISOString());
      where.push(`source.[${column.sqlServerColumn}]>=@rangeFrom AND source.[${column.sqlServerColumn}]<=@rangeTo`);
    }
    const primary = table.columns.find((column) => column.primaryKey) ?? table.columns[0];
    const orderColumn = options.orderBy?.column ? byCloud.get(options.orderBy.column) : primary;
    if (!orderColumn) throw Object.assign(new Error("Unsupported local order column."), { code: "EQUERY_COLUMN" });
    const limit = Math.max(1, Math.min(MAX_QUERY_ROWS, Number(options.limit ?? MAX_QUERY_ROWS) || MAX_QUERY_ROWS));
    const offset = Math.max(0, Number(options.offset ?? 0) || 0);
    const direction = options.orderBy?.ascending === false ? "DESC" : "ASC";
    if (options.cursor) {
      const cursorColumn = byCloud.get(options.cursor.column);
      if (!cursorColumn || cursorColumn.cloudColumn !== orderColumn.cloudColumn) throw Object.assign(new Error("The local query cursor does not match its order."), { code: "EQUERY_CURSOR" });
      const operator = direction === "DESC" ? "<" : ">";
      request.input("cursorValue", valueForSql(options.cursor.value));
      request.input("cursorId", valueForSql(options.cursor.id));
      where.push(`(source.[${cursorColumn.sqlServerColumn}]${operator}@cursorValue OR (source.[${cursorColumn.sqlServerColumn}]=@cursorValue AND source.[${primary.sqlServerColumn}]${operator}@cursorId))`);
    }
    request.input("limit", limit);
    request.input("offset", offset);
    const select = columns.map((column) => `source.[${column.sqlServerColumn}] AS [${column.cloudColumn}]`).join(",") + (tableName === "products" && columns.some(column => column.cloudColumn === "stock_by_store") ? `,${catalogueStoreIdsProjection(this.registry)} AS [_catalogue_store_ids]` : "");
    const tieOrder = primary.sqlServerColumn === orderColumn.sqlServerColumn ? "" : `,source.[${primary.sqlServerColumn}] ${direction}`;
    const result = await request.query(`SELECT ${select} FROM dbo.[${table.sqlServerTable}] source ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY source.[${orderColumn.sqlServerColumn}] ${direction}${tieOrder} OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;`);
    return { ok: true, rows: (result.recordset ?? []).map((row) => toRendererRow(table, row)) };
  }
  /**
   * Database-side tender aggregation for a shift close. This stays bounded in
   * Node/renderer memory even when a shift contains millions of sales; SQL
   * Server scans/aggregates the matching rows and returns one record.
   */
  async shiftExpectedTotals(branchId, shiftId, transaction = null) {
    if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
    const request = (transaction
      ? new (this.connectionManager.sql().Request)(transaction)
      : this.pool().request())
      .input("branch", String(branchId))
      .input("shift", String(shiftId));
    const result = await request.query(`
      SELECT
        COUNT(s.id) transactions,
        CAST(COALESCE(SUM(COALESCE(s.discount_amount,0)),0) AS decimal(38,12)) discounts,
        (SELECT COALESCE(SUM(sr.total_amount),0) FROM dbo.sales sr WHERE sr.store_id=@branch AND sr.shift_id=CONVERT(nvarchar(36),sh.id) AND sr.is_refunded=1) refunds,
        CAST(COALESCE(SUM(CASE WHEN COALESCE(s.is_refunded,0)=0 THEN COALESCE(s.total_amount,0) ELSE 0 END),0) AS decimal(38,12)) total_sales,
        CAST(COALESCE(sh.opening_float,0) + COALESCE(SUM(
          CASE
            WHEN ISJSON(s.payments)=1 AND LEFT(LTRIM(s.payments),1)='[' AND LEN(REPLACE(REPLACE(REPLACE(s.payments,' ',''),CHAR(10),''),CHAR(13),''))>2 THEN CASE WHEN COALESCE(j.cash,0)>0 THEN COALESCE(j.cash,0) - CASE WHEN COALESCE(j.paid,0)>COALESCE(s.total_amount,0) THEN CASE WHEN j.paid-s.total_amount>j.cash THEN j.cash ELSE j.paid-s.total_amount END ELSE 0 END ELSE COALESCE(j.cash,0) END
            WHEN LOWER(COALESCE(s.payment_type,''))='cash' THEN COALESCE(s.total_amount,0)
            ELSE 0
          END),0) AS decimal(38,12)) expected_cash,
        CAST(COALESCE(SUM(
          CASE
            WHEN ISJSON(s.payments)=1 AND LEFT(LTRIM(s.payments),1)='[' AND LEN(REPLACE(REPLACE(REPLACE(s.payments,' ',''),CHAR(10),''),CHAR(13),''))>2 THEN COALESCE(j.card,0)
            WHEN LOWER(COALESCE(s.payment_type,''))='card' THEN COALESCE(s.total_amount,0)
            ELSE 0
          END),0) AS decimal(38,12)) expected_card,
        CAST(COALESCE(SUM(
          CASE
            WHEN ISJSON(s.payments)=1 AND LEFT(LTRIM(s.payments),1)='[' AND LEN(REPLACE(REPLACE(REPLACE(s.payments,' ',''),CHAR(10),''),CHAR(13),''))>2 THEN COALESCE(j.digital,0)
            WHEN LOWER(COALESCE(s.payment_type,'')) IN ('wallet','bank_transfer','transfer','qr','online','ewallet') THEN COALESCE(s.total_amount,0)
            ELSE 0
          END),0) AS decimal(38,12)) expected_digital
      FROM dbo.shifts sh
      LEFT JOIN dbo.sales s ON s.shift_id=CONVERT(nvarchar(36),sh.id) AND s.store_id=sh.store_id AND COALESCE(s.is_refunded,0)=0
      OUTER APPLY (
        SELECT
          SUM(COALESCE(p.amount,0)) paid,
          SUM(CASE WHEN LOWER(COALESCE(p.method,''))='cash' THEN COALESCE(p.amount,0) ELSE 0 END) cash,
          SUM(CASE WHEN LOWER(COALESCE(p.method,''))='card' THEN COALESCE(p.amount,0) ELSE 0 END) card,
          SUM(CASE WHEN LOWER(COALESCE(p.method,'')) IN ('wallet','bank_transfer','transfer','qr','online','ewallet') THEN COALESCE(p.amount,0) ELSE 0 END) digital
        FROM OPENJSON(CASE WHEN ISJSON(s.payments)=1 AND LEFT(LTRIM(s.payments),1)='[' AND LEN(REPLACE(REPLACE(REPLACE(s.payments,' ',''),CHAR(10),''),CHAR(13),''))>2 THEN s.payments ELSE N'[]' END)
        WITH (method nvarchar(64) '$.method', amount decimal(38,12) '$.amount') p
      ) j
      WHERE sh.id=TRY_CONVERT(uniqueidentifier,@shift) AND sh.store_id=@branch
      GROUP BY sh.id,sh.opening_float;
    `);
    const row = result.recordset?.[0];
    if (!row) throw Object.assign(new Error("That shift does not exist in this branch."), { code: "ESHIFT" });
    return { ok: true, ...row };
  }
  async snapshot(branchId = null, terminalId = null, options = {}) {
    // Branch-owned rows are loaded separately with an explicit predicate.
    // The list below contains only shared catalogue/reference data.
    const names = options.salesOnly ? [] : ["products", "members", "stores", "promotions", "membership_tiers"];
    const output = {};
    if (!options.salesOnly && branchId && this.tables.has("products")) {
      await this.checkCatalogueCapacity(branchId);
    }
    for (const name of names) {
      if (!this.tables.has(name)) continue;
      output[name === "membership_tiers" ? "tiers" : name] = await this.snapshotRows(name, branchId, options.onProgress);
    }
    if (this.tables.has("settings_scoped") && output.products?.length) {
      const request = this.pool().request()
        .input("branch", branchId == null ? null : String(branchId))
        .input("terminal", terminalId == null ? null : String(terminalId));
      const result = await request.query(`
        SELECT [scope],scope_id,[key],[value]
        FROM dbo.settings_scoped
        WHERE [key] LIKE N'product_price:%'
          AND (LOWER([scope])=N'global'
            OR (LOWER([scope])=N'branch' AND scope_id=@branch)
            OR (LOWER([scope])=N'terminal' AND scope_id=@terminal)
            OR (LOWER([scope])=N'cluster' AND scope_id=(
              SELECT TOP (1) COALESCE(NULLIF(group_id,N''),N'default') FROM dbo.stores WHERE id=@branch
            )));
      `);
      const priority = { global: 0, cluster: 1, branch: 2, terminal: 3 };
      const byProduct = new Map();
      for (const row of result.recordset ?? []) {
        const productId = String(row.key ?? "").slice("product_price:".length);
        if (!productId) continue;
        let value = row.value;
        try { if (typeof value === "string") value = JSON.parse(value); } catch { continue; }
        if (!value || typeof value !== "object") continue;
        const candidate = { priority: priority[String(row.scope ?? "").toLowerCase()] ?? -1, value };
        if (candidate.priority >= (byProduct.get(productId)?.priority ?? -1)) byProduct.set(productId, candidate);
      }
      if (byProduct.size) output.products = output.products.map((product) => {
        const override = byProduct.get(String(product.id))?.value;
        if (!override) return product;
        return {
          ...product,
          ...(Number.isFinite(Number(override.selling_price)) ? { selling_price: Number(override.selling_price) } : {}),
          ...(Number.isFinite(Number(override.ecom_price)) ? { ecom_price: Number(override.ecom_price) } : {}),
        };
      });
    }
    if (!options.salesOnly) Object.assign(output, await this.workspaceSettings(branchId, terminalId));
    if (this.tables.has("sales")) {
      if (!branchId) {
        output.sales = [];
      } else {
        // A receipt is a graph, not just its header. Return the children in the
        // same SQL batch so the renderer can display/reprint a locally committed
        // sale immediately, including while the cloud is unavailable.
        const hasItems = this.tables.has("sale_items");
        const hasPayments = this.tables.has("payment_transactions");
        const result = await this.pool().request().input("branch", String(branchId)).query(`
          DECLARE @recent_sales TABLE (id uniqueidentifier PRIMARY KEY);
          INSERT @recent_sales(id)
            SELECT TOP (500) id FROM dbo.sales WHERE store_id=@branch ORDER BY created_at DESC,id;
          SELECT s.* FROM dbo.sales s JOIN @recent_sales r ON r.id=s.id ORDER BY s.created_at DESC,s.id;
          ${hasItems ? "SELECT i.* FROM dbo.sale_items i JOIN @recent_sales r ON r.id=i.sale_id ORDER BY i.sale_id,i.id;" : "SELECT TOP (0) CAST(NULL AS uniqueidentifier) sale_id;"}
          ${hasPayments ? "SELECT p.* FROM dbo.payment_transactions p JOIN @recent_sales r ON r.id=p.sale_id ORDER BY p.sale_id,p.created_at,p.id;" : "SELECT TOP (0) CAST(NULL AS uniqueidentifier) sale_id;"}
        `);
        const recordsets = result.recordsets ?? [result.recordset ?? [], [], []];
        const sales = recordsets[0] ?? [];
        const items = recordsets[1] ?? [];
        const payments = recordsets[2] ?? [];
        const bySale = (rows) => {
          const grouped = new Map();
          for (const row of rows) {
            const key = String(row.sale_id ?? "");
            if (!key) continue;
            const group = grouped.get(key) ?? [];
            group.push(row);
            grouped.set(key, group);
          }
          return grouped;
        };
        const itemsBySale = bySale(items);
        const paymentsBySale = bySale(payments);
        const jsonArray = (value) => {
          if (Array.isArray(value)) return value;
          if (typeof value !== "string" || !value.trim()) return [];
          try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
          catch { return []; }
        };
        output.sales = sales.map((sale) => {
          const embedded = jsonArray(sale.payments);
          const ledger = (paymentsBySale.get(String(sale.id)) ?? []).map((payment) => {
            const metadata = (() => {
              try { return typeof payment.metadata === "string" ? JSON.parse(payment.metadata) : (payment.metadata ?? {}); }
              catch { return {}; }
            })();
            return {
              id: String(payment.id ?? ""),
              method: String(payment.method ?? payment.payment_method ?? "cash"),
              amount: Number(payment.amount ?? 0),
              reference: payment.reference ?? payment.transaction_reference ?? undefined,
              referenceNote: metadata.reference_note ?? undefined,
              bankName: metadata.bank ?? undefined,
            };
          });
          return {
            ...sale,
            sale_items: itemsBySale.get(String(sale.id)) ?? [],
            payments: embedded.length ? embedded : ledger,
          };
        });
      }
    }
    return { ok: true, ...output };
  }

  // One driver round trip. Keep every original SELECT, limit and scope,
  // including installations where only a subset of tables is registered.
  async workspaceSettings(branchId, terminalId) {
    const settings = this.tables.get("pos_settings");
    const scoped = this.tables.get("settings_scoped");
    const shifts = this.tables.has("shifts");
    const output = {};
    const statements = [];
    if (settings) statements.push("SELECT TOP (1) * FROM dbo.pos_settings ORDER BY id;");
    if (scoped) {
      const scope = settingsScopePredicate(scoped);
      if (!scope) throw new Error("The settings scope is unavailable.");
      statements.push(
        `SELECT TOP (200) * FROM dbo.settings_scoped source WHERE [key] LIKE N'pos_field:%' AND [scope]=N'GLOBAL' AND [scope_id]=N'' AND ${scope} ORDER BY [key];`,
        `SELECT [scope],scope_id,[key],[value] FROM dbo.settings_scoped source WHERE [key] IN (N'clearance_campaigns_v1',N'clearance_campaigns_up_to_v1',N'clearance_campaigns_item_limits_v1') AND ${scope};`,
      );
    }
    if (shifts && branchId) statements.push("SELECT TOP (2000) * FROM dbo.shifts WHERE store_id=@branch ORDER BY [id];");
    if (shifts && !branchId) output.shifts = [];
    if (!statements.length) return output;
    const result = await this.pool().request()
      .input("branch", String(branchId ?? ""))
      .input("terminal", String(terminalId ?? ""))
      .query(statements.join("\n"));
    const sets = result.recordsets ?? [result.recordset];
    if (sets.length !== statements.length || !sets.every(Array.isArray))
      throw new Error("SQL Server returned incomplete workspace settings.");
    let next = 0;
    if (settings) {
      const row = sets[next++][0];
      output.settings = row ? toRendererRow(settings, row) : null;
    }
    if (scoped) {
      output.settingFields = sets[next++].map(row => toRendererRow(scoped, row));
      output.clearanceBuckets = sets[next++].map(row => toRendererRow(scoped, row));
    }
    if (shifts && branchId) output.shifts = sets[next];
    return output;
  }
}

module.exports = { OperationsRepository, MAX_BATCH_ROWS, MAX_ENCODED_BYTES, MAX_QUERY_ROWS, SAFE_RENDERER_TABLES };
