const { toCloudRow } = require("./row-codec.cjs");
const { branchPredicate, rendererReadBranchPredicate } = require("../db/branch-scope.cjs");
const { ACTIVITY_TABLES } = require("./event-policy.cjs");
const { recordId } = require("./uuid-fields.cjs");
const { ShiftSyncJournal } = require("../db/shift-sync-journal.cjs");
const {ShiftIntentStore} = require("../db/shift-intents.cjs");
const {exactGraph,exactRows,projection,parseExactJson,isExactNumber}=require("./shift-recovery-exact.cjs");
const {createHash}=require("node:crypto");
const {stableUuid}=require("../db/repositories/aggregates.cjs");
const {prepareFinancialOpening,prepareFinancialHistory,assertFinancialHistoryAcknowledgement}=require("./financial-history-ack.cjs");
const { cashCheckoutForContext } = require("./cash-checkout-route.cjs");
const refundRoute = require("./grouped-refund-native.cjs");
const financialRefund = require("./financial-refund-approval.cjs");
const { readCashRoute, cashTrackingCoverage, assertLegacyCashWrites } = require("../db/sale-event-outbox.cjs");
const bookingUpload = require("../db/booking-upload.cjs");
const SHIFT_GRAPH_TABLES = ["shifts", "shift_cash_counts", "shift_reconciliations", "shift_close_events",
  "shift_notifications", "shift_variance_alerts"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ctVersion = value => { const text=typeof value==='number'&&Number.isSafeInteger(value)?String(value):value;return typeof text === "string" && /^(0|[1-9]\d*)$/.test(text) && BigInt(text) <= 9223372036854775807n ? text : null; };
const financialPrimary = table => {
  const primary=table.columns.filter(column=>column.primaryKey);
  return primary.length===1 && ['id','movement_id'].includes(primary[0].sqlServerColumn) ? primary[0] : null;
};
const financialBusinessPendingError = table => Object.assign(
  new Error("The complete financial transaction is still awaiting acceptance. Saved changes remain pending."),
  { code: "EFINANCIAL_BUSINESS_PENDING", table },
);

class ChangeReader {
  constructor(connectionManager, registry = null, {financialBases=null,financialOperations=null,financialCoverageSource=null,reviewedShiftRecovery=null}={}) {
    this.connectionManager = connectionManager;
    this.financialBases=financialBases;this.financialOperations=financialOperations;
    this.financialCoverageSource=financialCoverageSource;
    this.reviewedShiftRecovery=reviewedShiftRecovery;
    this.financialCoverageCaptures=new Map();this.financialCoverageTokens=new WeakMap();
    this.registry = registry ?? { tables: [] };
    this.tables = new Map((registry?.tables ?? []).map((table) => [table.sqlServerTable, table]));
    this.pendingGraphChecks = new WeakMap();
    this.exactGraphChecks = new WeakMap();
    this.intents = new ShiftIntentStore(connectionManager,registry);
  }
  table(value) {
    const table = typeof value === "string" ? this.tables.get(value) : value;
    if (!table || !this.tables.has(table.sqlServerTable)) throw new Error("Invalid registry table.");
    const primary = table.columns.filter((column) => column.primaryKey).map((column) => column.sqlServerColumn);
    if (!primary.length) throw new Error(`No primary key is registered for ${table.sqlServerTable}.`);
    return { table, primary };
  }
  entityId(primary, source) { return JSON.stringify(Object.fromEntries(primary.map((column) => [column, source[column]]))); }
  async currentVersion() {
    const result = await this.connectionManager.pool.request().query("SELECT CHANGE_TRACKING_CURRENT_VERSION() AS current_version;");
    return Number(result.recordset?.[0]?.current_version ?? 0);
  }
  // A hint for an ordinary idle poll only. Never cache this result, issue a
  // receipt or move a cursor from it. Fall through to changedIds on any doubt.
  async mirrorsIdle(tables, checkpoints) {
    if (!tables.length || tables.length > 200) return false;
    const pool = this.connectionManager.pool;
    if (!pool?.request) return false;
    const request = pool.request();
    const checks = [];
    for (const [i, entry] of tables.entries()) {
      const name = entry.sqlServerTable;
      if (this.tables.get(name) !== entry || !/^[a-z][a-z0-9_]*$/.test(name)) return false;
      const since = ctVersion(checkpoints.get(name)?.change_tracking_version);
      if (since === null || since === "0") return false;
      request.input("v"+i, since);
      checks.push(`
        IF @dirty = 0
        BEGIN
          SET @v = CONVERT(bigint,@v${i});
          SET @minimum = CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(N'dbo.${name}'));
          IF @minimum IS NULL OR @current IS NULL OR @v < @minimum OR @v > @current SET @dirty=1;
          ELSE IF EXISTS(SELECT 1 FROM CHANGETABLE(CHANGES dbo.[${name}], @v) ct) SET @dirty=1;
          ELSE
          BEGIN
            -- Cleanup can move the retained floor during the read. In that
            -- case use the normal gap check instead of reporting an idle pass.
            SET @minimum = CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(N'dbo.${name}'));
            IF @minimum IS NULL OR @v < @minimum SET @dirty=1;
          END;
        END;`);
    }
    try {
      const result = await request.query(`
        DECLARE @v bigint, @minimum bigint, @current bigint=CHANGE_TRACKING_CURRENT_VERSION(), @dirty int=0;
        ${checks.join("\n")}
        SELECT @dirty AS dirty;`);
      return pool === this.connectionManager.pool && result.recordset?.[0]?.dirty === 0;
    } catch {
      // Ordinary reads retain the original SQL error code and affected table.
      return false;
    }
  }
  async changedIds(value, sinceVersion, limit = 500) {
    const { table, primary } = this.table(value);
    const name = table.sqlServerTable;
    const since = ctVersion(sinceVersion ?? 0);
    if (since === null) throw Object.assign(new Error(`The Change Tracking position for ${name} is invalid.`), {
      code: "ESYNC_CT_POSITION_INVALID", table: name,
    });
    const keyColumns = primary.map((column) => `CT.[${column}]`).join(",");
    const keyOrder = primary.map((column) => `bounded.[${column}]`).join(",");
    // Ties are on the commit version alone, so a full page keeps the entire
    // boundary group without a second scan. Sort its keys outside the limit.
    const result = await this.connectionManager.pool.request()
      .input("since", since).input("limit", Math.max(100, Math.min(2000, limit)))
      .input("object", `dbo.${name}`).query(`
        DECLARE @from_version bigint=CONVERT(bigint,@since), @table_id int=OBJECT_ID(@object);
        DECLARE @minimum bigint=CHANGE_TRACKING_MIN_VALID_VERSION(@table_id),
          @upper bigint=CHANGE_TRACKING_CURRENT_VERSION();
        IF @minimum IS NOT NULL AND @upper IS NOT NULL AND (@from_version=0 OR @from_version>=@minimum)
        BEGIN
          SELECT bounded.* FROM (
            SELECT TOP (@limit) WITH TIES CT.SYS_CHANGE_VERSION AS version,
              CT.SYS_CHANGE_OPERATION AS operation, CT.SYS_CHANGE_CONTEXT AS change_context, ${keyColumns}
            FROM CHANGETABLE(CHANGES dbo.[${name}], @from_version) CT
            WHERE CT.SYS_CHANGE_VERSION<=@upper
            ORDER BY CT.SYS_CHANGE_VERSION
          ) bounded ORDER BY bounded.version, ${keyOrder};
        END;
        SELECT CONVERT(varchar(20),@minimum) AS minimum_version,
          CONVERT(varchar(20),CHANGE_TRACKING_MIN_VALID_VERSION(@table_id)) AS final_minimum_version;`);
    const sets = result.recordsets ?? [];
    const bounds = sets.at(-1)?.[0];
    const minimum = ctVersion(bounds?.minimum_version);
    const finalMinimum = ctVersion(bounds?.final_minimum_version);
    // For the initial zero scan, the first observed floor defines the retained
    // window. For a saved cursor, cleanup is safe only up to that cursor.
    if (minimum !== null && finalMinimum !== null && (
      (since !== "0" && BigInt(minimum) > BigInt(since)) ||
      BigInt(finalMinimum) > BigInt(since === "0" ? minimum : since)
    )) throw Object.assign(new Error(`Change Tracking history for ${name} has expired; a scoped bootstrap is required.`), {
      code: "ECHANGEGAP", table: name, minimumVersion: Number(finalMinimum),
    });
    if (minimum === null || finalMinimum === null || sets.length !== 2)
      throw Object.assign(new Error(`Change Tracking is unavailable for ${name}.`), {
        code: "ESYNC_CT_UNAVAILABLE", table: name,
      });
    return sets[0].map((row) => {
      const cashCheckoutId = cashCheckoutForContext(row.change_context);
      const refundId = refundRoute.refundContextOperation(row.change_context);
      const context = Buffer.isBuffer(row.change_context) ? row.change_context.toString("latin1") : "";
      const wholesaleId = context.startsWith("WHOLESALE1:") ? context.slice(11) : null;
      if (wholesaleId !== null && !UUID.test(wholesaleId)) throw new Error("Invalid wholesale tracking context.");
      return { ...row, remote: Boolean(row.change_context) && !cashCheckoutId && !refundId && !wholesaleId,
        ...(wholesaleId ? { wholesaleId } : {}),
        ...(cashCheckoutId ? { cashCheckoutId } : {}),
        ...(refundId ? { refundId } : {}),
        key: Object.fromEntries(primary.map((column) => [column, row[column]])), entityId: this.entityId(primary, row) };
    });
  }
  async wholesalePending(value,changes,tx) {
    const name=this.table(value).table.sqlServerTable;
    if(!["products","stock_delta_applied","item_activity_logs"].includes(name) || !changes.length)return false;
    const key=name==="stock_delta_applied"?"movement_id":"id";
    const ids=changes.map(c=>recordId(String((c.key??c)[key]??""))).filter(id=>UUID.test(id));
    if(!ids.length)return false;
    if (!tx) return this.serializableTransaction(transaction=>this.wholesalePending(value,changes,transaction));
    const result=await this.financialQuery(tx,`DECLARE @held bit=0;
      IF OBJECT_ID(N'dbo.wholesale_documents',N'U') IS NOT NULL
        EXEC sys.sp_executesql N'SELECT @pending=CASE WHEN EXISTS(
          SELECT 1 FROM dbo.wholesale_documents d WITH(HOLDLOCK)
          CROSS APPLY OPENJSON(d.signed_json) WITH(payload nvarchar(max) N''$.bytes'') envelope
          CROSS APPLY OPENJSON(envelope.payload, N''$.paper.lines'')
           WITH(productId uniqueidentifier,movementId uniqueidentifier) line
          JOIN OPENJSON(@ids) wanted ON TRY_CONVERT(uniqueidentifier,wanted.value)=
            CASE WHEN @product=1 THEN line.productId ELSE line.movementId END
          WHERE d.accepted_json IS NULL) THEN 1 ELSE 0 END',
          N'@ids nvarchar(max),@product int,@pending bit OUTPUT',@ids=@wanted,@product=@isproduct,@pending=@held OUTPUT;
      SELECT @held AS held;`,{wanted:JSON.stringify(ids),isproduct:name==="products"?1:0});
    if(result.recordset?.[0]?.held==null)throw financialBusinessPendingError(name);
    return Boolean(result.recordset[0].held);
  }
  async assertWholesaleCoverage(branchId, name, changes) {
    for (const id of new Set(changes.map(change => change.wholesaleId))) {
      const result = await this.connectionManager.pool.request().input("id", id).input("branch", branchId)
        .query(`SELECT d.accepted_json,d.signed_json,k.project_origin,k.terminal_id,k.author_id,k.public_key,k.key_id
          FROM dbo.wholesale_documents d JOIN dbo.wholesale_grants g ON g.grant_id=d.grant_id
          JOIN dbo.pos_sync_shift_author_keys k ON k.key_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(d.signed_json,'$.keyId'))
            AND k.author_id=g.actor_id AND TRY_CONVERT(uniqueidentifier,k.terminal_id)=g.terminal_id
          JOIN dbo.sync_change_journal j
          ON j.aggregate_id=d.operation_id AND j.entity_type=N'wholesale_documents'
          WHERE d.operation_id=@id AND j.branch_id=@branch AND j.acknowledged_at IS NOT NULL`);
      const receipt = JSON.parse(result.recordset[0]?.accepted_json ?? "null");
      const lines = receipt?.doc?.lines;
      if (receipt) require("../security/wholesale-author.cjs").verifyReceipt(result.recordset[0],receipt);
      if (receipt?.doc?.id !== id || receipt.doc.origin?.id !== branchId || !Array.isArray(lines) ||
        changes.filter(c => c.wholesaleId === id).some(c => c.operation === "D" || !lines.some(line =>
          name === "products" ? line.productId === recordId(c.key.id) :
          name === "stock_delta_applied" ? line.movementId === recordId(c.key.movement_id) :
          name === "item_activity_logs" && line.movementId === recordId(c.key.id)))) {
        throw Object.assign(new Error("Pending wholesale stock requires an accepted invoice."), { code: "EWHOLESALE_PENDING" });
      }
    }
  }
  readCashRoute(branchId, operationId) { return readCashRoute(this.connectionManager, branchId, operationId); }
  cashTrackingCoverage(branchId, table, changes) {
    return cashTrackingCoverage(this.connectionManager, branchId, table, changes);
  }
  assertLegacyCashWrites(branchId, keys) { return assertLegacyCashWrites(this.connectionManager, branchId, keys); }
  readRefundRoute(branchId, operationId) { return refundRoute.readRefundRoute(this.connectionManager, branchId, operationId); }
  refundTrackingCoverage(branchId, table, changes) { return refundRoute.refundTrackingCoverage(this.connectionManager, branchId, table, changes); }
  assertLegacyRefundWrites(branchId, keys) { return refundRoute.assertLegacyRefundWrites(this.connectionManager, branchId, keys); }
  async bookingHandoverTracking(branchId, table, changes) {
    const covered = new Set();
    if (!bookingUpload.BOOKING_TABLES.has(table) || !changes.length) return { pending: false, covered };
    const key = table === "stock_delta_applied" ? "movement_id" : "id";
    const ids = [...new Set(changes.map(change => recordId(change.key?.[key])).filter(id => UUID.test(id)))];
    if (!ids.length) return { pending: false, covered };
    const exactVersion = bookingUpload.COVERED_VERSIONS.has(table);
    const result = await this.connectionManager.pool.request().input("branch", branchId).input("table", table)
      .input("ids", JSON.stringify(ids)).query(`
        SELECT wanted.[value] AS id, j.acknowledged_at, j.operation, j.entity_version, r.operation_type,
          ${exactVersion ? "live.row_version" : "NULL"} AS current_version
        FROM dbo.sync_change_journal j
        INNER JOIN dbo.local_operation_receipts r ON r.operation_id=j.aggregate_id
          AND r.operation_type IN(N'booking_handover',N'booking_frozen',N'booking_handover_frozen')
        INNER JOIN OPENJSON(@ids) wanted ON TRY_CONVERT(uniqueidentifier,wanted.[value])=
          TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id END,'$.${key}'))
        ${exactVersion ? `LEFT JOIN dbo.[${table}] live ON live.id=TRY_CONVERT(uniqueidentifier,wanted.[value])` : ""}
        WHERE j.branch_id=@branch AND j.entity_type=@table;`);
    const rows = result.recordset ?? [];
    if (rows.some(row => row.acknowledged_at == null)) return { pending: true, covered };
    const exact = new Set(rows.filter(row => (bookingUpload.TYPES.includes(row.operation_type) ||
      (table === "booking_payments" && row.operation === "insert")) &&
      row.current_version != null && Number(row.current_version) === Number(row.entity_version)).map(row => recordId(row.id)));
    for (const change of changes)
      if (change.operation !== "D" && exact.has(recordId(change.key?.[key]))) covered.add(change);
    return { pending: false, covered };
  }
  async rows(value, changes, { branchId = "", exactFinancial = false } = {}) {
    const { table, primary } = this.table(value);
    if (!changes.length) return [];
    const financialKey=financialPrimary(table);
    const coverage=this.financialCoverageSource&&this.financialOperations?.enabled===true&&!SHIFT_GRAPH_TABLES.includes(table.cloudTable)&&financialKey;
    if(coverage)return this.financialTransaction(async tx=>{
      const source=this.financialCoverageBinding(branchId,this.financialCoverageSource.identity.terminalId),request=new(this.connectionManager.sql().Request)(tx);
      const clauses=changes.map((change,index)=>{request.input('coverage'+index,(change.key??change)[financialKey.sqlServerColumn]);return '@coverage'+index;});
      const scope=branchId&&table.scope==='branch'?(table.cloudTable==='products'?branchPredicate(this.registry,table,'source'):rendererReadBranchPredicate(this.registry,table,'source')):null;
      if(scope)request.input('branch',branchId);
      const result=await request.query(`SELECT source.*,(SELECT ${projection(table)} FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) __financial_row_json FROM dbo.[${table.sqlServerTable}] source WITH(HOLDLOCK) WHERE source.[${financialKey.sqlServerColumn}] IN(${clauses.join(',')})${scope?' AND ('+scope+')':''};`);
      // Keep this check in the same serializable capture as the row read. A
      // refund committed after CT was sampled must not replace an ordinary
      // row snapshot with its still-unaccepted financial side effects.
      if(await this.wholesalePending(table,changes,tx))throw financialBusinessPendingError(table.sqlServerTable);
      if(!exactFinancial && await this.financialBusinessPending(table,changes,branchId,source.identity.terminalId,tx))
        throw financialBusinessPendingError(table.sqlServerTable);
      const rows=(result.recordset??[]).map(value=>{const{__financial_row_json,...physical}=value,exact=JSON.parse(__financial_row_json),wire=this.financialBusinessWire(table,toCloudRow(table,physical),exact,exactFinancial);
        this.captureFinancialBusinessRow(table, wire, exact, source, branchId);
        return wire;});
      source.assertSource();return rows;
    });
    const read = async (tx, source) => {
      const request = tx ? new (this.connectionManager.sql().Request)(tx) : this.connectionManager.pool.request();
      const clauses = changes.map((change, index) => {
        const key = change.key ?? change;
        return `(${primary.map((column, part) => { request.input(`k${index}_${part}`, key[column]); return `[${column}]=@k${index}_${part}`; }).join(" AND ")})`;
      });
      const scope = branchId && table.scope === "branch"
        // Recover unowned legacy purchase headers (and their children) before
        // PushWorker stamps the verified branch. Other branches stay excluded.
        ? table.cloudTable === "products" ? branchPredicate(this.registry, table, "source") : rendererReadBranchPredicate(this.registry, table, "source")
        : null;
      if (scope) request.input("branch", String(branchId));
      const result = await request.query(`SELECT * FROM dbo.[${table.sqlServerTable}] source${tx ? " WITH(HOLDLOCK)" : ""} WHERE (${clauses.join(" OR ")})${scope ? ` AND (${scope})` : ""};`);
      if(tx && await this.wholesalePending(table,changes,tx))throw financialBusinessPendingError(table.sqlServerTable);
      if (tx && table.sqlServerTable==="shifts") {
        // The signed opening can commit after Change Tracking was sampled.
        if (await this.financialBusinessPending(table, changes, branchId, source?.identity.terminalId, tx))
          throw financialBusinessPendingError(table.sqlServerTable);
        source?.assertSource();
      }
      return (result.recordset ?? []).map((row) => toCloudRow(table, row));
    };
    if (table.sqlServerTable === "shifts" && branchId && !exactFinancial) {
      if (this.financialOperations?.enabled !== true)
        return this.serializableTransaction(tx => read(tx));
      return this.financialTransaction(tx => read(tx,
        this.financialCoverageBinding(branchId, this.financialCoverageSource?.identity.terminalId)));
    }
    if (["products","stock_delta_applied","item_activity_logs"].includes(table.sqlServerTable))
      return this.serializableTransaction(tx=>read(tx));
    return read();
  }
  /** Capture current closing facts together; journal entries contain keys, not
   * frozen rows. An offline recount may have superseded an older queued close. */
  async closedShiftGraphs(branchId, shiftIds) {
    const branch = recordId(String(branchId ?? "").trim());
    const ids = [...new Set((shiftIds ?? []).map(value => recordId(String(value ?? "").trim())))].sort();
    const refuse = () => { throw Object.assign(new Error("The current closed shift graph could not be captured safely."), {
      code: "ESHIFT_CLOSURE_SNAPSHOT", table: "shifts",
    }); };
    if (!branch || branch.length > 128 || !ids.length || ids.length > 2000 ||
        ids.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))) refuse();
    const sql = this.connectionManager.sql();
    const transaction = new sql.Transaction(this.connectionManager.pool);
    await transaction.begin(sql.ISOLATION_LEVEL?.SERIALIZABLE);
    try {
      const journal = new ShiftSyncJournal({ connectionManager: this.connectionManager, tables: this.tables });
      const captured = new Map();
      let total = 0;
      // Lock the complete sorted parent set before touching child ranges. The
      // trusted writer takes its parent lock before inserting closing children.
      for (const id of ids) {
        const locked = await new sql.Request(transaction).input("shift", id).input("branch", branch)
          .query("SELECT id FROM dbo.[shifts] WITH (UPDLOCK,HOLDLOCK) WHERE id=@shift AND store_id=@branch;");
        if (locked.recordset?.length !== 1 || recordId(locked.recordset[0].id) !== id) refuse();
      }
      for (const id of ids) {
        const graph = await journal.snapshot(transaction, branch, id, []);
        for (const [table, rows] of graph) {
          const existing = captured.get(table) ?? [];
          if (rows.some(row => existing.some(prior => recordId(prior.id) === recordId(row.id)))) refuse();
          captured.set(table, [...existing, ...rows]);
          total += rows.length;
        }
        if (total > 2000 || Buffer.byteLength(JSON.stringify([...captured]), "utf8") > 6 * 1024 * 1024) refuse();
      }
      await transaction.commit();
      return [...captured].map(([table, rows]) => ({ table, rows }));
    } catch (error) {
      await Promise.resolve(transaction.rollback()).catch(() => undefined);
      throw error;
    }
  }
  async ticketCompletionParents(tickets, branchId, terminalId = "") {
    const results = [];
    for (const ticket of tickets.filter(row => row.status === "completed")) {
      if (ticket.store_id !== branchId) throw new Error("Draft completion belongs to another branch.");
      const bookingId = String(ticket.note ?? "").startsWith("booking:") ? String(ticket.note).slice(8) : null;
      const name = bookingId ? "bookings" : "sales";
      const table = this.tables.get(name);
      if (!table) throw new Error("Draft completion parent is not registered.");
      let result, provedPresent = false;
      if (!bookingId && this.financialOperations?.enabled === true) {
        // A completed draft can be uploaded independently of its sale. Read
        // the sale and check its journal ownership in one serializable capture.
        result = await this.financialTransaction(async tx => {
          const snapshot = await this.financialQuery(tx,
            "SELECT * FROM dbo.sales WITH(HOLDLOCK) WHERE store_id=@branch AND bill_number=@reference;",
            { branch: branchId, reference: ticket.bill_no });
          const sales = snapshot.recordset ?? [];
          if (sales.some(row => recordId(row.store_id) !== recordId(branchId)))
            throw new Error("Draft completion belongs to another branch.");
          const keys = sales.map(row => ({ key: { id: recordId(row.id) } }));
          if (keys.length && (!terminalId || await this.financialBusinessPending(table, keys, branchId, terminalId, tx)))
            throw financialBusinessPendingError(name);
          if (await this.financialBusinessOwnership(table, keys, branchId, terminalId, tx, false)) {
            const covered = await this.acceptedFinancialBusinessChanges(table, keys, branchId, terminalId, tx);
            if (!keys.every(({ key }) => covered.has(key.id))) throw financialBusinessPendingError(name);
            // The canonical financial lane already published the exact sale.
            // The ordinary held-ticket lane can use that parent in place.
            provedPresent = true;
          }
          return snapshot;
        });
      } else {
        const request = this.connectionManager.pool.request().input("branch", branchId).input("reference", bookingId || ticket.bill_no);
        result = await request.query(bookingId
          ? "SELECT * FROM dbo.bookings WHERE store_id=@branch AND CONVERT(nvarchar(36),id)=@reference;"
          : "SELECT * FROM dbo.sales WHERE store_id=@branch AND bill_number=@reference;");
      }
      if (!result.recordset?.length) throw new Error("The completed draft has no saved sale or booking.");
      if (!provedPresent) results.push({ table: name, rows: result.recordset.map(row => toCloudRow(table, row)) });
    }
    return results;
  }
  async pendingAggregates(branchId, limit = 500, excludeAggregateIds = [], { includeActivity = true } = {}) {
    const request = this.connectionManager.pool.request().input("branch", branchId).input("limit", Math.max(1, Math.min(2000, limit))).input("include_activity", includeActivity ? 1 : 0);
    const excluded = excludeAggregateIds.slice(0, 2000).map((id, index) => {
      request.input(`excluded${index}`, id);
      return `@excluded${index}`;
    });
    const result = await request.query(`WITH selected AS (
      SELECT TOP (@limit) aggregate_id,MIN(change_id) first_change
      FROM dbo.sync_change_journal
      WHERE branch_id IN (@branch,'global') AND acknowledged_at IS NULL AND aggregate_id IS NOT NULL
        AND (@include_activity=1 OR EXISTS (
          SELECT 1 FROM dbo.sync_change_journal business_change
          WHERE business_change.aggregate_id=sync_change_journal.aggregate_id
            AND business_change.acknowledged_at IS NULL
            AND business_change.entity_type NOT IN (${[...ACTIVITY_TABLES].map(name => `'${name}'`).join(",")})
        ))
        ${excluded.length ? `AND aggregate_id NOT IN (${excluded.join(",")})` : ""}
      GROUP BY aggregate_id ORDER BY MIN(change_id)
    )
    SELECT journal.change_id,journal.entity_type,journal.entity_id,journal.operation,journal.entity_version,journal.aggregate_id,receipt.operation_type
      FROM dbo.sync_change_journal journal JOIN selected ON selected.aggregate_id=journal.aggregate_id
      LEFT JOIN dbo.local_operation_receipts receipt ON receipt.operation_id=journal.aggregate_id
      WHERE journal.acknowledged_at IS NULL ORDER BY selected.first_change,journal.change_id;`);
    const byAggregate = new Map();
    for (const row of result.recordset ?? []) {
      const id = String(row.aggregate_id);
      if (!byAggregate.has(id)) byAggregate.set(id, { aggregateId: id, changes: [], operationType: row.operation_type });
      let key; try { key = JSON.parse(row.entity_id); } catch { key = { id: row.entity_id }; }
      const { operation_type, ...change } = row;
      byAggregate.get(id).changes.push({ ...change, key });
    }
    return [...byAggregate.values()];
  }
  async bookingUpload(aggregate, branchId, terminalId, financialRequired) {
    const pool = this.connectionManager.pool;
    const result = await pool.request().input("operation", aggregate.aggregateId).query(`
      SELECT payload.payload_json,payload.payload_sha256,LOWER(CONVERT(varchar(36),db.family_guid)) AS family_guid
      FROM ${bookingUpload.TABLE} AS payload CROSS JOIN sys.database_recovery_status AS db
      WHERE payload.operation_id=@operation AND db.database_id=DB_ID();`);
    if (result.recordset?.length !== 1) throw bookingUpload.fail();
    const snapshot = { ...bookingUpload.readBookingPayload(result.recordset[0], { ...aggregate, branchId, terminalId }), pool };
    if (!financialRequired) return snapshot;
    const source = this.financialCoverageBinding(branchId, terminalId);
    for (const [tableName, rows] of snapshot.rows) {
      const { table } = this.table(tableName);
      snapshot.rows.set(tableName, rows.map(({ row, exact }) => {
        if (typeof exact !== "string") throw bookingUpload.fail();
        const physical = JSON.parse(exact);
        const wire = this.financialBusinessWire(table, row, physical, true);
        if (source && financialPrimary(table)) this.captureFinancialBusinessRow(table, wire, physical, source, branchId);
        return { row: wire };
      }));
    }
    return snapshot;
  }
  async acknowledgeBookingUpload(aggregate, snapshot, branchId) {
    if (this.connectionManager.pool !== snapshot.pool) throw bookingUpload.fail();
    const sql = this.connectionManager.sql();
    const transaction = new sql.Transaction(snapshot.pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const result = await transaction.request().input("operation", aggregate.aggregateId).input("branch", branchId)
        .input("checksum", snapshot.checksum).input("family", snapshot.family).input("expected", aggregate.changes.length)
        .query(`
          SET NOCOUNT ON;
          IF NOT EXISTS(SELECT 1 FROM sys.database_recovery_status WHERE database_id=DB_ID() AND family_guid=@family)
            THROW 51041, 'The original booking database changed.', 1;
          DELETE ${bookingUpload.TABLE} WHERE operation_id=@operation AND payload_sha256=@checksum;
          IF @@ROWCOUNT<>1 THROW 51041, 'The original booking payload changed.', 1;
          UPDATE dbo.sync_change_journal SET acknowledged_at=SYSDATETIMEOFFSET(),last_error=NULL
            WHERE aggregate_id=@operation AND branch_id=@branch AND acknowledged_at IS NULL;
          IF @@ROWCOUNT<>@expected THROW 51041, 'The original booking journal changed.', 1;
          SELECT 1 AS acknowledged;`);
      if (result.recordset?.[0]?.acknowledged !== 1 || this.connectionManager.pool !== snapshot.pool) throw bookingUpload.fail();
      await transaction.commit();
    } catch (error) {
      await transaction.rollback().catch(() => undefined);
      throw error;
    }
  }
  async protectedIntent(aggregateId,branchId) {
    const intent=await this.intents.get(aggregateId,branchId);
    if(!intent||this.financialBases?.enabled!==true)return intent;
    const financial=await this.financialBases.get(recordId(aggregateId),branchId);
    return financial?{...intent,...financial}:intent;
  }
  async serializableTransaction(work){
    const sql=this.connectionManager.sql(),tx=new sql.Transaction(this.connectionManager.pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{const result=await work(tx);await tx.commit();return result;}catch(error){await tx.rollback().catch(()=>{});throw error;}
  }
  async financialTransaction(work){
    return this.serializableTransaction(async tx=>{await this.financialOperations.schema(tx);return work(tx);});
  }
  financialQuery(tx,statement,inputs={}){const request=new(this.connectionManager.sql().Request)(tx);for(const[k,v]of Object.entries(inputs))request.input(k,v);return request.query(statement);}
  async financialOpening(aggregateId,branchId,terminalId){
    if(this.financialOperations?.enabled!==true)return null;
    const rows=await this.financialTransaction(async tx=>(await this.financialQuery(tx,"SELECT opening_payload_json,opening_payload_hash,proof_json FROM dbo.pos_sync_shift_financial_origins WHERE branch_id=@branch AND local_aggregate_id=@aggregate AND terminal_id=@terminal AND JSON_VALUE(CASE WHEN ISJSON(proof_json)=1 THEN proof_json ELSE N'{}' END,'$.action')='OPEN';",{branch:branchId,aggregate:aggregateId,terminal:terminalId})).recordset??[]);
    if(rows.length>1)throw Object.assign(new Error('One exact opening is required.'),{code:'EFINANCIAL_HISTORY_INVALID'});
    if(!rows.length)return null;const row=rows[0];if(createHash('sha256').update(row.opening_payload_json,'utf8').digest('hex')!==row.opening_payload_hash)throw Object.assign(new Error('The frozen opening changed.'),{code:'EFINANCIAL_HISTORY_INVALID'});
    return prepareFinancialOpening({openingJson:row.opening_payload_json,proof:JSON.parse(row.proof_json)},branchId,terminalId);
  }
  async financialHistory(branchId,terminalId,limit=100,heldShifts=[]){
    if(this.financialOperations?.enabled!==true)return [];
    if(!Array.isArray(heldShifts)||heldShifts.length>100||heldShifts.some(shift=>!UUID.test(shift)))
      throw Object.assign(new Error("The held financial shift scope is invalid."),{code:"EFINANCIAL_HISTORY_INVALID"});
    const rows=await this.financialTransaction(async tx=>(await this.financialQuery(tx,`SELECT TOP (@limit) e.*,f.computed_merged_hash,f.pending_from_hash,CONVERT(nvarchar(30),e.sequence) sequence_text FROM dbo.pos_sync_shift_financial_events e
      LEFT JOIN dbo.pos_sync_shift_financial_refreshes f ON f.branch_id=e.branch_id AND f.shift_id=e.shift_id AND f.terminal_id=e.terminal_id AND f.operation_id=e.operation_id
      JOIN dbo.pos_sync_shift_financial_origins o ON o.branch_id=e.branch_id AND o.shift_id=e.shift_id AND o.terminal_id=e.terminal_id
      WHERE e.branch_id=@branch AND e.terminal_id=@terminal AND
       NOT EXISTS(SELECT 1 FROM OPENJSON(@heldShifts) h WHERE TRY_CONVERT(uniqueidentifier,h.[value])=e.shift_id) AND
       (JSON_VALUE(e.payload_json,'$.cloudOrigin.serverBasisId') IS NOT NULL OR EXISTS(SELECT 1 FROM dbo.local_operation_receipts r WHERE r.operation_type=N'financial_history_opened' AND r.entity_id=CONVERT(nvarchar(36),o.local_aggregate_id) AND r.note COLLATE Latin1_General_100_BIN2=o.opening_payload_hash COLLATE Latin1_General_100_BIN2+N':'+o.terminal_id))
       AND NOT EXISTS(SELECT 1 FROM dbo.local_operation_receipts r WHERE r.operation_type=N'financial_history_registered' AND r.entity_id=CONVERT(nvarchar(36),e.shift_id)+N':'+CONVERT(nvarchar(36),e.operation_id) AND r.note COLLATE Latin1_General_100_BIN2=e.payload_hash COLLATE Latin1_General_100_BIN2+N':'+e.terminal_id)
      ORDER BY e.shift_id,e.sequence;`,{branch:branchId,terminal:terminalId,limit:Math.max(1,Math.min(100,Number(limit)||100)),heldShifts:JSON.stringify(heldShifts)})).recordset??[]);
    const items=[];
    for(const row of rows){const item={kind:row.event_kind,branchId:row.branch_id,terminalId:row.terminal_id,shiftId:String(row.shift_id).toLowerCase(),operationId:String(row.operation_id).toLowerCase(),sequence:row.sequence_text,payloadJson:row.payload_json,payloadHash:row.payload_hash,proof:JSON.parse(row.proof_json)};
      if(row.action==='REFUND'){
        const payload=JSON.parse(item.payloadJson);
        const saved=(await this.financialRefundApprovals(branchId,terminalId,payload.changes.map(change=>change.saleId))).find(value=>JSON.parse(value.operationJson).operationId===item.operationId);
        if(saved){
        if(saved.operationJson!==item.payloadJson||JSON.stringify(saved.attestation)!==JSON.stringify(item.proof))throw refundRoute.refundHeld();
        item.refundApproval=saved.refundApproval;
        }
      }
      if(item.kind==='OBSERVE'){item.computedMergedHash=row.computed_merged_hash;item.pendingFromHash=row.pending_from_hash;}
      if(item.kind==='CLOSING')item.intent=await this.protectedIntent(item.operationId,branchId);
      items.push(prepareFinancialHistory(item,branchId,terminalId));
    }return items;
  }
  async financialRefundApprovals(branchId,terminalId,saleIds){
    if(this.financialOperations?.enabled!==true||!saleIds.length)return [];
    if(saleIds.length>2000||saleIds.some(id=>typeof id!=='string'||!UUID.test(id)))throw refundRoute.refundHeld();
    const rows=await this.financialTransaction(async tx=>{
      const storage=(await this.financialQuery(tx,"SELECT CASE WHEN COL_LENGTH(N'dbo.local_operation_receipts',N'refund_evidence_json') IS NOT NULL AND COL_LENGTH(N'dbo.local_operation_receipts',N'refund_branch_id') IS NOT NULL THEN 1 ELSE 0 END AS ready;")).recordset?.[0]?.ready;
      if(storage!==1)return [];
      return(await this.financialQuery(tx,`SELECT TOP (101) e.operation_id,e.payload_json,e.proof_json,
      approval.entity_id,approval.refund_branch_id,approval.refund_evidence_json
      FROM dbo.pos_sync_shift_financial_events e
      JOIN dbo.local_operation_receipts approval ON approval.operation_id=e.operation_id AND approval.operation_type=N'refund'
      WHERE e.branch_id=@branch AND e.terminal_id=@terminal AND e.event_kind=N'MUTATION' AND e.action=N'REFUND'
      AND TRY_CONVERT(uniqueidentifier,approval.entity_id) IN(SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@sales))
      ORDER BY e.operation_id;`,{branch:branchId,terminal:terminalId,sales:JSON.stringify([...new Set(saleIds)])})).recordset??[];
    });
    if(rows.length>100)throw refundRoute.refundHeld();
    const result=[],seen=new Set();
    for(const row of rows){
      const saved=financialRefund.readFinancialRefundApproval(row,branchId,terminalId);
      if(!saved)continue; // Old unproven history is retained; the server owns its admission.
      if(seen.has(String(row.operation_id).toLowerCase())||saved.operationJson!==row.payload_json||JSON.stringify(saved.attestation)!==JSON.stringify(JSON.parse(row.proof_json)))throw refundRoute.refundHeld();
      seen.add(String(row.operation_id).toLowerCase());result.push(saved);
    }
    return result;
  }
  async financialAggregateRequired(aggregateId,branchId,terminalId){
    if(this.financialOperations?.enabled!==true)return false;
    return this.financialTransaction(async tx=>Boolean((await this.financialQuery(tx,`SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.pos_sync_shift_financial_events WHERE operation_id=@aggregate AND branch_id=@branch AND terminal_id=@terminal)
      OR EXISTS(SELECT 1 FROM dbo.sync_change_journal j JOIN dbo.pos_sync_shift_financial_sale_lineage l ON l.sale_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id ELSE N'{}' END,'$.id')) WHERE j.aggregate_id=@aggregate AND j.entity_type=N'sales' AND l.branch_id=@branch) OR EXISTS(SELECT 1 FROM dbo.sync_change_journal j JOIN dbo.pos_sync_shift_financial_observations o ON o.sale_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id ELSE N'{}' END,'$.id')) WHERE j.aggregate_id=@aggregate AND j.entity_type=N'sales' AND o.branch_id=@branch AND o.terminal_id=@terminal) THEN 1 ELSE 0 END required;`,{aggregate:aggregateId,branch:branchId,terminal:terminalId})).recordset?.[0]?.required));
  }
  async financialBusinessPending(value,changes,branchId,terminalId,transaction=null){
    if (this.financialOperations?.enabled !== true && this.table(value).table.sqlServerTable === "shifts") {
      const ids = [...new Set(changes.map(change => recordId((change.key ?? change).id)).filter(id => UUID.test(id)))];
      if (!branchId || !ids.length) return false;
      const read = async tx => {
        const result = await this.financialQuery(tx, `DECLARE @pending bit=0;
        IF OBJECT_ID(N'dbo.pos_sync_shift_financial_origins',N'U') IS NOT NULL
          EXEC sys.sp_executesql N'SELECT @found=CASE WHEN EXISTS(
            SELECT 1 FROM dbo.pos_sync_shift_financial_origins o WITH(HOLDLOCK)
            JOIN OPENJSON(@keys) wanted ON o.shift_id=TRY_CONVERT(uniqueidentifier,wanted.[value])
            JOIN dbo.sync_change_journal j WITH(HOLDLOCK) ON j.aggregate_id=o.local_aggregate_id
              AND j.branch_id=o.branch_id AND j.entity_type=N''shifts'' AND j.acknowledged_at IS NULL
              AND o.shift_id=TRY_CONVERT(uniqueidentifier,CASE WHEN ISJSON(j.entity_id)=1
                THEN JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id END,N''$.id'') ELSE j.entity_id END)
            WHERE o.origin_kind=N''OPEN'' AND o.branch_id=@scope) THEN 1 ELSE 0 END;',
            N'@scope nvarchar(128),@keys nvarchar(max),@found bit OUTPUT',@scope=@branch,@keys=@ids,@found=@pending OUTPUT;
        ELSE IF ISNULL(HAS_PERMS_BY_NAME(DB_NAME(),N'DATABASE',N'VIEW DEFINITION'),0)<>1 AND EXISTS(
          SELECT 1 FROM dbo.sync_change_journal j WITH(HOLDLOCK)
          JOIN OPENJSON(@ids) wanted ON TRY_CONVERT(uniqueidentifier,wanted.[value])=
            TRY_CONVERT(uniqueidentifier,CASE WHEN ISJSON(j.entity_id)=1
              THEN JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id END,N'$.id') ELSE j.entity_id END)
          WHERE j.branch_id=@branch AND j.entity_type=N'shifts' AND j.acknowledged_at IS NULL)
          SET @pending=NULL;
        SELECT @pending AS pending;`, { branch: branchId, ids: JSON.stringify(ids) });
        const pending = result.recordset?.[0]?.pending;
        if (pending == null) throw Object.assign(new Error("This connection cannot verify ownership of the pending shift opening."), {
          code: "EFINANCIAL_HISTORY_UNCONFIRMED", table: "shifts",
        });
        return Boolean(pending);
      };
      return transaction ? read(transaction) : this.serializableTransaction(read);
    }
    return this.financialBusinessOwnership(value,changes,branchId,terminalId,transaction,true);
  }
  async financialBusinessOwnership(value,changes,branchId,terminalId,transaction,pendingOnly){
    if(this.financialOperations?.enabled!==true||!changes.length)return false;
    const {table}=this.table(value),primary=financialPrimary(table);if(!primary)return false;
    const ids=[...new Set(changes.map(change=>recordId((change.key??change)[primary.sqlServerColumn])).filter(id=>UUID.test(id)))];
    if(!ids.length)return false;
    // A retained sale can outlive the original journal row. Its immutable
    // lineage or adopted financial observation still owns a raw parent replay.
    const retainedSaleOwnership = !pendingOnly && table.sqlServerTable === "sales" ? `
      UNION ALL SELECT TOP(1) CONVERT(bigint,0) FROM dbo.pos_sync_shift_financial_sale_lineage l WITH(HOLDLOCK)
      JOIN OPENJSON(@ids) wanted ON TRY_CONVERT(uniqueidentifier,wanted.[value])=l.sale_id
      WHERE l.branch_id=@branch
      UNION ALL SELECT TOP(1) CONVERT(bigint,0) FROM dbo.pos_sync_shift_financial_observations o WITH(HOLDLOCK)
      JOIN OPENJSON(@ids) wanted ON TRY_CONVERT(uniqueidentifier,wanted.[value])=o.sale_id
      WHERE o.branch_id=@branch AND o.terminal_id=@terminal` : "";
    const read=async tx=>Boolean((await this.financialQuery(tx,`SELECT TOP(1) j.change_id
      FROM dbo.sync_change_journal j WITH(HOLDLOCK)
      JOIN OPENJSON(@ids) wanted ON TRY_CONVERT(uniqueidentifier,wanted.[value])=TRY_CONVERT(uniqueidentifier,
        CASE WHEN ISJSON(j.entity_id)=1 THEN JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id END,'$.${primary.sqlServerColumn}') ELSE j.entity_id END)
      WHERE j.branch_id=@branch AND j.entity_type=@table ${pendingOnly?"AND j.acknowledged_at IS NULL":""} AND (
        EXISTS(SELECT 1 FROM dbo.pos_sync_shift_financial_events e WHERE e.operation_id=j.aggregate_id AND e.branch_id=@branch AND e.terminal_id=@terminal)
        -- The ordinary route must also hold another terminal's opening on shared SQL.
        OR EXISTS(SELECT 1 FROM dbo.pos_sync_shift_financial_origins o WITH(HOLDLOCK)
          WHERE @table=N'shifts' AND o.origin_kind=N'OPEN' AND o.branch_id=@branch
            AND o.shift_id=TRY_CONVERT(uniqueidentifier,wanted.[value]) AND o.local_aggregate_id=j.aggregate_id)
        OR EXISTS(SELECT 1 FROM dbo.sync_change_journal owner JOIN dbo.pos_sync_shift_financial_sale_lineage l
          ON l.sale_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(owner.entity_id)=1 THEN owner.entity_id ELSE N'{}' END,'$.id'))
          WHERE owner.aggregate_id=j.aggregate_id AND owner.branch_id=@branch AND owner.entity_type=N'sales' AND l.branch_id=@branch)
        OR EXISTS(SELECT 1 FROM dbo.sync_change_journal owner JOIN dbo.pos_sync_shift_financial_observations o
          ON o.sale_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(owner.entity_id)=1 THEN owner.entity_id ELSE N'{}' END,'$.id'))
          WHERE owner.aggregate_id=j.aggregate_id AND owner.branch_id=@branch AND owner.entity_type=N'sales' AND o.branch_id=@branch AND o.terminal_id=@terminal))
      ${retainedSaleOwnership};`,
      {branch:branchId,terminal:terminalId,table:table.sqlServerTable,ids:JSON.stringify(ids)})).recordset?.length);
    return transaction?read(transaction):this.financialTransaction(read);
  }
  async financialHistoryReady(branchId,terminalId,{shiftId=null,aggregateId=null}={}){
    if(this.financialOperations?.enabled!==true)return true;
    return this.financialTransaction(async tx=>!(await this.financialQuery(tx,`SELECT TOP (1) e.operation_id FROM dbo.pos_sync_shift_financial_events e WHERE e.branch_id=@branch AND e.terminal_id=@terminal AND (@shift IS NULL OR e.shift_id=TRY_CONVERT(uniqueidentifier,@shift)) AND (@aggregate IS NULL OR e.shift_id IN(SELECT target.shift_id FROM dbo.pos_sync_shift_financial_events target WHERE target.branch_id=@branch AND target.terminal_id=@terminal AND target.operation_id=TRY_CONVERT(uniqueidentifier,@aggregate)) OR e.shift_id IN(SELECT l.shift_id FROM dbo.sync_change_journal j JOIN dbo.pos_sync_shift_financial_sale_lineage l ON l.sale_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id ELSE N'{}' END,'$.id')) WHERE j.aggregate_id=TRY_CONVERT(uniqueidentifier,@aggregate) AND j.entity_type=N'sales' AND l.branch_id=@branch) OR e.shift_id IN(SELECT o.shift_id FROM dbo.sync_change_journal j JOIN dbo.pos_sync_shift_financial_observations o ON o.sale_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(j.entity_id)=1 THEN j.entity_id ELSE N'{}' END,'$.id')) WHERE j.aggregate_id=TRY_CONVERT(uniqueidentifier,@aggregate) AND j.entity_type=N'sales' AND o.branch_id=@branch AND o.terminal_id=@terminal)) AND NOT EXISTS(SELECT 1 FROM dbo.local_operation_receipts r WHERE r.operation_type=N'financial_history_registered' AND r.entity_id=CONVERT(nvarchar(36),e.shift_id)+N':'+CONVERT(nvarchar(36),e.operation_id) AND r.note COLLATE Latin1_General_100_BIN2=e.payload_hash COLLATE Latin1_General_100_BIN2+N':'+e.terminal_id);`,{branch:branchId,terminal:terminalId,shift:shiftId,aggregate:aggregateId})).recordset?.length);
  }
  async saveFinancialReceipt({type,entityId,payloadHash,terminalId},tx){
    const note=payloadHash+':'+terminalId;
    const operationId=stableUuid({domain:'retail-pos.financial-history-ack.v1',type,entityId,payloadHash,terminalId});
    const prior=(await this.financialQuery(tx,'SELECT operation_type,entity_id,note FROM dbo.local_operation_receipts WITH(UPDLOCK,HOLDLOCK) WHERE operation_id=@id;',{id:operationId})).recordset??[];
    if(prior.length){if(prior.length!==1||prior[0].operation_type!==type||prior[0].entity_id!==entityId||prior[0].note!==note)throw Object.assign(new Error('The metadata acknowledgement differs.'),{code:'EIDEMPOTENCY'});return;}
    await this.financialQuery(tx,'INSERT dbo.local_operation_receipts(operation_id,operation_type,entity_id,note) VALUES(@id,@type,@entity,@hash);',{id:operationId,type,entity:entityId,hash:note});
  }
  async acknowledgeFinancialOpening(opening,ack,branchId,terminalId){
    const verified=prepareFinancialOpening(opening,branchId,terminalId);if(ack?.ok!==true)throw Object.assign(new Error('The opening was not accepted.'),{code:'EFINANCIAL_HISTORY_UNCONFIRMED'});
    return this.financialTransaction(tx=>this.saveFinancialReceipt({type:'financial_history_opened',entityId:verified.operationId,payloadHash:verified.payloadHash,terminalId},tx));
  }
  async acknowledgeFinancialHistory(item,ack){
    const verified=prepareFinancialHistory(item,item.branchId,item.terminalId);assertFinancialHistoryAcknowledgement(verified,ack);
    return this.financialTransaction(async tx=>{
      const rows=(await this.financialQuery(tx,'SELECT payload_hash,payload_json FROM dbo.pos_sync_shift_financial_events WHERE branch_id=@branch AND shift_id=@shift AND terminal_id=@terminal AND operation_id=@operation;',{branch:item.branchId,shift:item.shiftId,terminal:item.terminalId,operation:item.operationId})).recordset??[];
      if(rows.length!==1||rows[0].payload_hash!==item.payloadHash||rows[0].payload_json!==item.payloadJson)throw Object.assign(new Error('The immutable event differs.'),{code:'EFINANCIAL_HISTORY_INVALID'});
      await this.saveFinancialReceipt({type:'financial_history_registered',entityId:item.shiftId+':'+item.operationId,payloadHash:item.payloadHash,terminalId:item.terminalId},tx);
    });
  }
  frozenOpeningRows(aggregateId,branchId) { return this.intents.openingRows(aggregateId,branchId); }
  protectedShiftIds(shiftIds,branchId) { return this.intents.hasIntents(shiftIds,branchId); }
  async predecessorAccepted(intent){
    if(!intent.predecessorIntentId)return true;
    const prior=await this.intents.get(intent.predecessorIntentId,intent.branchId);
    if(!prior || prior.payloadHash!==intent.predecessorIntentHash || prior.shiftId!==intent.shiftId)
      throw Object.assign(new Error("The saved closing predecessor has missing or changed facts."),{code:"EIDEMPOTENCY",table:"shifts"});
    return prior.acknowledged;
  }
  async shiftPrerequisites(intent){
    const initial=!intent.baseToken&&!intent.predecessorIntentId;
    for(const name of ["sales","sale_items","bookings","booking_items","booking_payments","payment_transactions","held_orders"]){
      const table=this.tables.get(name);if(!table)continue;
      const columns=new Set(table.columns.map(column=>column.sqlServerColumn));
      const parentScope=[columns.has("sale_id")?"EXISTS(SELECT 1 FROM dbo.sales parent WHERE parent.id=source.sale_id AND parent.store_id=@branch AND TRY_CONVERT(uniqueidentifier,parent.shift_id)=@shift)":null,
        columns.has("booking_id")?"EXISTS(SELECT 1 FROM dbo.bookings parent WHERE parent.id=source.booking_id AND parent.store_id=@branch AND TRY_CONVERT(uniqueidentifier,parent.shift_id)=@shift)":null].filter(Boolean).join(" OR ");
      const scope=["sales","bookings","held_orders"].includes(name)
        ? `source.store_id=@branch AND (TRY_CONVERT(uniqueidentifier,source.shift_id)=@shift${name==="held_orders"&&initial?" OR source.shift_id IS NULL":""})`
        : columns.has("shift_id")&&columns.has("store_id")
          ? `source.store_id=@branch AND (TRY_CONVERT(uniqueidentifier,source.shift_id)=@shift${parentScope?` OR (source.shift_id IS NULL AND (${parentScope}))`:""})`
          : parentScope;
      if(!scope)continue;
      const request=()=>this.connectionManager.pool.request().input("branch",intent.branchId).input("shift",intent.shiftId).input("entity",name);
      const pending=await request().query(`SELECT TOP(1) journal.change_id FROM dbo.sync_change_journal journal WHERE journal.branch_id=@branch AND journal.entity_type=@entity AND journal.acknowledged_at IS NULL
        AND (EXISTS(SELECT 1 FROM dbo.[${name}] source WHERE source.id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(journal.entity_id)=1 THEN journal.entity_id ELSE N'{}' END,'$.id')) AND (${scope}))
          OR NOT EXISTS(SELECT 1 FROM dbo.[${name}] known WHERE known.id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(journal.entity_id)=1 THEN journal.entity_id ELSE N'{}' END,'$.id'))));`);
      if(pending.recordset?.length)return false;
      const bounds=(await request().input("object",`dbo.${name}`).query(`SELECT (SELECT TOP(1) change_tracking_version FROM dbo.sync_checkpoints WHERE branch_id=@branch AND entity_type=@entity AND direction='push') checkpoint_version,
        CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(@object)) min_version,CHANGE_TRACKING_CURRENT_VERSION() current_version,
        CASE WHEN EXISTS(SELECT 1 FROM dbo.[${name}] source WHERE ${scope}) THEN 1 ELSE 0 END has_rows;`)).recordset?.[0];
      const since=Number(bounds?.checkpoint_version),valid=bounds?.checkpoint_version!=null&&bounds?.min_version!=null&&bounds?.current_version!=null&&Number.isSafeInteger(since)&&since>=Number(bounds.min_version)&&since<=Number(bounds.current_version);
      if(!valid){if(bounds?.has_rows)return false;continue;}
      const tracked=await request().input("since",since).query(`SELECT TOP(1) CT.id FROM CHANGETABLE(CHANGES dbo.[${name}],@since) CT LEFT JOIN dbo.[${name}] source ON source.id=CT.id
        WHERE (CT.SYS_CHANGE_CONTEXT IS NULL OR CT.SYS_CHANGE_CONTEXT<>0x434C4F5544) AND (CT.SYS_CHANGE_OPERATION='D' OR (${scope}));`);
      if(tracked.recordset?.length)return false;
    }
    return true;
  }
  acceptedShiftChanges(table,changes,branchId) { return this.intents.coveredChanges(table,changes,branchId); }
  financialCoverageBinding(branchId,terminalId){
    if(this.financialOperations?.enabled!==true||!this.financialCoverageSource)return null;
    const source=this.financialCoverageSource;source.assertSource();
    if(recordId(source.identity?.branchId)!==recordId(branchId)||recordId(source.identity?.terminalId)!==recordId(terminalId)||!source.identity?.databaseGuid||!source.identity?.projectOrigin||!source.identity?.backend||!source.identity?.activation||!source.identity?.profile)
      throw Object.assign(new Error('The financial row acknowledgement has a different database or device scope.'),{code:'EFINANCIAL_HISTORY_UNCONFIRMED',table:'shifts'});
    return source;
  }
  financialCoverageKey(table,row,source){
    const primary=financialPrimary(table),id=recordId(row[primary.sqlServerColumn]);
    const schemaHash=createHash('sha256').update(JSON.stringify(table.columns.map(c=>[c.sqlServerColumn,c.cloudColumn,c.sqlServerType,c.cloudType]))).digest('hex');
    const rowHash=createHash('sha256').update(JSON.stringify(table.columns.map(c=>[c.sqlServerColumn,String(c.cloudType).toLowerCase()==='uuid'?recordId(row[c.sqlServerColumn]):row[c.sqlServerColumn]]))).digest('hex');
    return{schemaHash,rowHash,id:stableUuid({domain:'retail-pos.financial-business-row-ack.v1',source:source.identity,table:table.cloudTable,id,schemaHash,rowHash}),entity:table.cloudTable+':'+id};
  }
  captureFinancialBusinessRow(table, wire, exact, source, branchId) {
    const primary = financialPrimary(table);
    const key = this.financialCoverageKey(table, exact, source);
    // PushWorker canonicalizes SQL-equivalent branch labels at upload.
    const columns = new Set(table.columns.map(column => column.cloudColumn));
    const branchColumn = table.scope === "branch" && table.direction !== "pull"
      ? ["store_id", "branch_id"].find(column => columns.has(column)) : null;
    const suppliedBranch = branchColumn && String(wire[branchColumn] ?? "").trim();
    const sent = branchColumn && (!suppliedBranch || recordId(suppliedBranch) === recordId(branchId))
      ? { ...wire, [branchColumn]: recordId(branchId) } : wire;
    const captureId = table.cloudTable + ":" + recordId(wire[primary.cloudColumn]) + ":" +
      createHash("sha256").update(JSON.stringify(sent)).digest("hex");
    const prior = this.financialCoverageCaptures.get(captureId);
    if (this.financialCoverageCaptures.size > 10000) this.financialCoverageCaptures.clear();
    this.financialCoverageCaptures.set(captureId, { key, ambiguous: Boolean(prior?.ambiguous || prior && prior.key.rowHash !== key.rowHash) });
  }
  financialBusinessWire(table,ordinary,physical,enabled){
    if(!enabled)return ordinary;
    const raw=value=>{
      if(isExactNumber(value)){
        if(typeof JSON.rawJSON!=='function')throw Object.assign(new Error('This installed runtime cannot preserve exact financial JSON numbers.'),{code:'EFINANCIAL_EXACT_TRANSPORT_UNAVAILABLE'});
        return JSON.rawJSON(value.raw);
      }
      if(Array.isArray(value))return value.map(raw);
      if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,raw(item)]));
      return value;
    };
    const result={...ordinary};
    for(const column of table.columns){const type=String(column.cloudType).toLowerCase(),value=physical[column.sqlServerColumn];
      if(/^(numeric|decimal|money|smallmoney|bigint|integer|smallint|real|double precision|timestamp|date|time)/.test(type))result[column.cloudColumn]=value;
      else if((type==='jsonb'||type.endsWith('[]'))&&typeof value==='string'){
        try{result[column.cloudColumn]=raw(parseExactJson(value));}catch(error){if(table.cloudTable==='settings_scoped'&&column.cloudColumn==='value'&&error.code!=='EFINANCIAL_EXACT_TRANSPORT_UNAVAILABLE')continue;throw error;}
      }
    }
    return result;
  }
  async financialCoverageRows(tx,table,ids,branchId){
    const primary=financialPrimary(table);
    const request=new(this.connectionManager.sql().Request)(tx).input('branch',branchId);
    const keys=ids.map((id,index)=>{request.input('coverage'+index,id);return '@coverage'+index;});
    const scope=table.scope==='branch'?rendererReadBranchPredicate(this.registry,table,'source'):null;
    return(await request.query(`SELECT ${projection(table)} FROM dbo.[${table.sqlServerTable}] source WITH(UPDLOCK,HOLDLOCK) WHERE source.[${primary.sqlServerColumn}] IN(${keys.join(',')})${scope?' AND ('+scope+')':''};`)).recordset??[];
  }
  async financialCoverageReceipts(tx,keys,lock=false){
    const request=new(this.connectionManager.sql().Request)(tx),ids=keys.map((key,index)=>{request.input('receipt'+index,key.id);return '@receipt'+index;});
    const rows=(await request.query(`SELECT operation_id,operation_type,entity_id,note FROM dbo.local_operation_receipts${lock?' WITH(UPDLOCK,HOLDLOCK)':''} WHERE operation_id IN(${ids.join(',')});`)).recordset??[];
    return new Map(rows.map(row=>[recordId(row.operation_id),row]));
  }
  prepareFinancialBusinessCoverage({operations,batchId,branchId,terminalId}){
    const source=this.financialCoverageBinding(branchId,terminalId);if(!source)return null;
    const keys=[];
    for(const operation of operations){if(operation.deletePhase||SHIFT_GRAPH_TABLES.includes(operation.table))continue;
      const table=this.registry.tables.find(table=>table.cloudTable===operation.table),primary=table&&financialPrimary(table);if(!primary)continue;
      for(const row of operation.rows??[]){
      const captureId=operation.table+':'+recordId(row[primary.cloudColumn])+':'+createHash('sha256').update(JSON.stringify(row)).digest('hex'),capture=this.financialCoverageCaptures.get(captureId);
      this.financialCoverageCaptures.delete(captureId);if(capture&&!capture.ambiguous)keys.push(capture.key);
    }}
    const token=Object.freeze({});this.financialCoverageTokens.set(token,{source,batchId:recordId(batchId),branchId,terminalId,keys,payloadHash:createHash('sha256').update(JSON.stringify(operations)).digest('hex')});return token;
  }
  async acknowledgeFinancialBusinessRows({token,operations,batchId,acknowledgement,branchId,terminalId}){
    if(token==null)return;const evidence=this.financialCoverageTokens.get(token);
    if(!evidence||evidence.batchId!==recordId(batchId)||evidence.branchId!==branchId||evidence.terminalId!==terminalId||evidence.payloadHash!==createHash('sha256').update(JSON.stringify(operations)).digest('hex')||acknowledgement?.ok!==true||recordId(acknowledgement.batch_id)!==recordId(batchId))
      throw Object.assign(new Error('The financial business upload was not acknowledged for its exact captured batch.'),{code:'EFINANCIAL_HISTORY_UNCONFIRMED',table:'shifts'});
    evidence.source.assertSource();
    await this.financialTransaction(async tx=>{
      const all=[...new Map(evidence.keys.map(key=>[key.id,key])).values()];
      for(let start=0;start<all.length;start+=100){
        const keys=all.slice(start,start+100),receipts=await this.financialCoverageReceipts(tx,keys,true),missing=[];
        for(const key of keys){const note=key.rowHash+':'+key.schemaHash+':'+recordId(batchId),prior=receipts.get(key.id);
          if(prior){if(prior.operation_type!=='financial_business_row_accepted'||prior.entity_id!==key.entity||!String(prior.note).startsWith(key.rowHash+':'+key.schemaHash+':')||!UUID.test(String(prior.note).slice(130)))throw Object.assign(new Error('A financial row receipt has conflicting saved evidence.'),{code:'EIDEMPOTENCY'});}
          else missing.push({id:key.id,entity:key.entity,note});
        }
        if(missing.length)await this.financialQuery(tx,"INSERT dbo.local_operation_receipts(operation_id,operation_type,entity_id,note) SELECT CONVERT(uniqueidentifier,id),N'financial_business_row_accepted',entity,note FROM OPENJSON(@rows) WITH(id nvarchar(36),entity nvarchar(128),note nvarchar(400));",{rows:JSON.stringify(missing)});
      }
      evidence.source.assertSource();
    });this.financialCoverageTokens.delete(token);
  }
  async acceptedFinancialBusinessChanges(value,changes,branchId,terminalId,transaction=null){
    const source=this.financialCoverageBinding(branchId,terminalId),covered=new Set();if(!source||SHIFT_GRAPH_TABLES.includes(value.cloudTable))return covered;
    const {table}=this.table(value),primary=financialPrimary(table);if(!primary)return covered;
    const ids=changes.filter(change=>change.operation!=='D'&&UUID.test(recordId(change.key?.[primary.sqlServerColumn]))).map(change=>recordId(change.key[primary.sqlServerColumn]));if(!ids.length)return covered;
    const read=async tx=>{for(let start=0;start<ids.length;start+=100){
      const rows=await this.financialCoverageRows(tx,table,ids.slice(start,start+100),branchId),keys=rows.map(row=>this.financialCoverageKey(table,row,source));if(!keys.length)continue;
      const receipts=await this.financialCoverageReceipts(tx,keys);
      for(let index=0;index<keys.length;index++){const key=keys[index],prior=receipts.get(key.id);
        if(prior?.operation_type==='financial_business_row_accepted'&&prior.entity_id===key.entity&&String(prior.note).startsWith(key.rowHash+':'+key.schemaHash+':')&&UUID.test(String(prior.note).slice(130)))covered.add(recordId(rows[index][primary.sqlServerColumn]));
      }
    }source.assertSource();};
    if(transaction)await read(transaction);else await this.financialTransaction(read);
    return covered;
  }
  async acknowledgeProtectedIntent(intent,proof) {
    const sql=this.connectionManager.sql(),transaction=new sql.Transaction(this.connectionManager.pool);
    await transaction.begin(sql.ISOLATION_LEVEL?.SERIALIZABLE);
    try {
      // Use the same parent-first ownership as protected commits/downloads.
      await new sql.Request(transaction).input("shift",intent.shiftId).input("branch",intent.branchId)
        .query("SELECT id FROM dbo.[shifts] WITH(UPDLOCK,HOLDLOCK) WHERE id=@shift AND store_id=@branch;");
      await this.intents.acknowledge(transaction,intent,proof);
      await new sql.Request(transaction).input("aggregate",intent.intentId).input("branch",intent.branchId)
        .query("UPDATE dbo.sync_change_journal SET acknowledged_at=SYSDATETIMEOFFSET(),last_error=NULL WHERE aggregate_id=@aggregate AND branch_id=@branch AND acknowledged_at IS NULL;");
      await transaction.commit();
    }catch(error){await Promise.resolve(transaction.rollback()).catch(()=>undefined);throw error;}
  }
  async acknowledgeAggregate(aggregateId) {
    await this.connectionManager.pool.request().input("aggregate", aggregateId).query("UPDATE dbo.sync_change_journal SET acknowledged_at=SYSDATETIMEOFFSET(),last_error=NULL WHERE aggregate_id=@aggregate AND acknowledged_at IS NULL;");
  }
  async failAggregate(aggregateId, error, branchId = null) {
    await this.connectionManager.pool.request()
      .input("aggregate", aggregateId)
      .input("error", String(error?.message ?? error).slice(0, 1000))
      .input("branch", branchId)
      .query(`UPDATE dbo.sync_change_journal SET retry_count=retry_count+1,last_error=@error
        WHERE aggregate_id=@aggregate AND acknowledged_at IS NULL
          AND (@branch IS NULL OR branch_id COLLATE Latin1_General_100_BIN2=@branch);`);
  }
  async pendingSummary(branchId) {
    const result = await this.connectionManager.pool.request().input("branch", branchId).query(`SELECT
      entity_type,
      SUM(CASE WHEN last_error IS NULL THEN 1 ELSE 0 END) pending,
      SUM(CASE WHEN last_error IS NOT NULL THEN 1 ELSE 0 END) failed,
      MAX(CASE WHEN aggregate_id IS NULL THEN 1 ELSE 0 END) unassigned,
      MAX(last_error) last_error
      FROM dbo.sync_change_journal
      WHERE branch_id IN (@branch,'global') AND acknowledged_at IS NULL
      GROUP BY entity_type;`);
    const queuedTables = (result.recordset ?? []).map(row => ({
      table: row.entity_type, pending:Number(row.pending ?? 0), failed:Number(row.failed ?? 0), error:row.last_error ?? null,
      ...(Number(row.unassigned)===1?{unassigned:true}:{}),
    }));
    return { pending:queuedTables.reduce((sum,row)=>sum+row.pending,0), failed:queuedTables.reduce((sum,row)=>sum+row.failed,0), queuedTables };
  }
  async failedAggregates(branchId, limit = 100) {
    const result = await this.connectionManager.pool.request().input("branch", branchId).input("limit", Math.max(1, Math.min(500, limit))).query(`SELECT TOP (@limit)
      aggregate_id,MAX(entity_type) entity_type,MAX(retry_count) attempts,MAX(last_error) error,
      MIN(created_at) created_at,MAX(created_at) last_attempt_at,COUNT_BIG(*) rows
      FROM dbo.sync_change_journal
      WHERE branch_id IN (@branch,'global') AND acknowledged_at IS NULL AND last_error IS NOT NULL AND aggregate_id IS NOT NULL
      GROUP BY aggregate_id ORDER BY MAX(created_at) DESC;`);
    return result.recordset ?? [];
  }
  exactShiftGraphNoop(transaction,branchId,graph){
    return this.exactGraphChecks.get(transaction)?.get(recordId(String(branchId))+":"+recordId(graph?.shiftId))?.graph===graph && Boolean(exactGraph(graph,branchId,graph?.shiftId));
  }
  exactShiftFingerprint(transaction,branchId,graph){
    return this.exactShiftGraphNoop(transaction,branchId,graph)?this.exactGraphChecks.get(transaction).get(recordId(String(branchId))+":"+recordId(graph.shiftId)).fingerprint:null;
  }
  async proveExactShiftGraph(query,branch,shift,incomingGraph,issue={},extension=null){
    const remote=exactGraph(incomingGraph,branch,shift);
    if(!remote||!Array.isArray(remote.tables)||remote.tables.length!==SHIFT_GRAPH_TABLES.length){
      issue.reason="Complete cloud closing evidence unavailable";
      return false;
    }
    const seen=new Set(),collected=[];let total=0, differs=false;
    for(const name of SHIFT_GRAPH_TABLES){
      const parts=remote.tables.filter(part=>part.table===name);
      if(parts.length!==1||!Array.isArray(parts[0].rows))return false;
      const table=this.tables.get(name);if(!table)return false;
      const local=(await query(`SELECT TOP(2001) ${projection(table)} FROM dbo.[${name}] source WITH(UPDLOCK,HOLDLOCK)
        WHERE ${name==='shifts'?'id':'shift_id'}=@shift ORDER BY id;`,{shift})).recordset??[];
      total+=local.length;if(total>2000)return false;
      if(local.some(row=>recordId(String(row.store_id))!==branch)||parts[0].rows.some(row=>recordId(row.store_id)!==branch||recordId(name==='shifts'?row.id:row.shift_id)!==shift))return false;
      if(!exactRows(table,local,parts[0].rows)){
        const rows=parts[0].rows;
        const label=name.replaceAll("_"," ");
        if(local.length!==rows.length)issue.reason=label+" row count differs";
        else if(!exactRows({columns:[]},local,rows))issue.reason=label+" record identities differ";
        else {
          const field=table.columns.find(column=>!exactRows({columns:[column]},local,rows));
          if(field)issue.reason=label+" differs in "+field.cloudColumn.replaceAll("_"," ");
        }
        if(!extension)return false;
        differs=true;
      }
      seen.add(name);collected.push({table:name,rows:local});
    }
    const unaccepted=await query('SELECT TOP(1) intent_id FROM dbo.pos_sync_shift_intents WITH(UPDLOCK,HOLDLOCK) WHERE branch_id=@branch AND shift_id=@shift AND acknowledged_at IS NULL;',{branch,shift});
    if(differs){
      if(seen.size===SHIFT_GRAPH_TABLES.length && !unaccepted.recordset?.length && incomingGraph.graphToken &&
        require("./shift-extension.cjs").canExtend(this.tables,SHIFT_GRAPH_TABLES,
          new Map(collected.map(part=>[part.table,part.rows])),new Map(remote.tables.map(part=>[part.table,part.rows])))){
        const financial=await query(`SELECT TOP(1) entity_id FROM dbo.sync_change_journal WITH(UPDLOCK,HOLDLOCK)
          WHERE acknowledged_at IS NULL AND (branch_id IN(@branch,'global') OR NULLIF(LTRIM(RTRIM(branch_id)),N'') IS NULL)
          AND entity_type IN ('sales','sale_items','payment_transactions','drawer_events','held_orders')`,{branch});
        if(financial.recordset?.length)throw Object.assign(Error("Waiting for saved shift transactions to upload."),{table:"shifts",code:"ELOCAL_UPLOAD_PENDING"});
        extension.allowed=true;
      }
      return false;
    }
    return seen.size===SHIFT_GRAPH_TABLES.length&&!unaccepted.recordset?.length?createHash('sha256').update(JSON.stringify(collected)).digest('hex'):false;
  }
  async prepareReviewedShiftCoverage(graph, branchId) {
    if (!this.reviewedShiftRecovery) return null;
    const exact=exactGraph(graph,branchId,graph?.shiftId); if(!exact)return null;
    // Read-only hint only. Final admission repeats every check under the
    // download transaction's graph locks; nothing is acknowledged here.
    for(const name of SHIFT_GRAPH_TABLES){
      const table=this.tables.get(name),ids=exact.tables.find(part=>part.table===name)?.rows.map(row=>recordId(row.id));
      if(!table||!ids)return null;
      const bounds=(await this.connectionManager.pool.request().input('branch',branchId).input('entity',name).input('object','dbo.'+name).query(`SELECT
        CONVERT(nvarchar(30),(SELECT TOP(1) change_tracking_version FROM dbo.sync_checkpoints WHERE branch_id=@branch AND entity_type=@entity AND direction='push')) checkpoint_version,
        CONVERT(nvarchar(30),CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(@object))) min_version,CONVERT(nvarchar(30),CHANGE_TRACKING_CURRENT_VERSION()) current_version;`)).recordset?.[0];
      const since=ctVersion(bounds?.checkpoint_version),min=ctVersion(bounds?.min_version),current=ctVersion(bounds?.current_version);
      if(since===null||min===null||current===null||BigInt(since)<BigInt(min)||BigInt(since)>BigInt(current))continue;
      const rows=(await this.connectionManager.pool.request().input('since',since).input('ids',JSON.stringify(ids)).query(`DECLARE @baseline bigint=CONVERT(bigint,@since);
        SELECT TOP(2001) CT.id,CT.SYS_CHANGE_OPERATION operation FROM CHANGETABLE(CHANGES dbo.[${name}],@baseline) CT
        WHERE (CT.SYS_CHANGE_CONTEXT IS NULL OR CT.SYS_CHANGE_CONTEXT<>0x434C4F5544) AND
        (CT.id IN(SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids)) OR CT.SYS_CHANGE_OPERATION='D');`)).recordset??[];
      if(rows.length>2000||rows.some(row=>row.operation==='D'))return null;
      const covered=await this.intents.coveredChanges(table,rows,branchId);
      if(rows.some(row=>!covered.has(recordId(row.id))))return this.reviewedShiftRecovery.prepare(graph);
    }
    return null;
  }
  async pendingShiftGraph(table, entityIds, transaction, { branchId, changes = [], incomingGraph, requireExact = false, extension = null, reviewedCoverage = null } = {}) {
    if (!SHIFT_GRAPH_TABLES.includes(table.cloudTable)) return false;
    const branch = recordId(String(branchId ?? "").trim());
    if (!transaction || !branch || branch.length > 128)
      throw Object.assign(new Error("A verified branch and transaction are required to protect local closing changes."), { code: "EBRANCH", table: table.cloudTable });
    const parseId = key => { try { return recordId(String(JSON.parse(key).id ?? "")); } catch { return ""; } };
    const ids = [...new Set(entityIds.map(parseId))];
    if (!ids.length || ids.length > 2000 || ids.some(id => !UUID.test(id)))
      throw Object.assign(new Error("The closing download has an invalid entity key."), { code: "ESYNC_ENTITY", table: table.cloudTable });
    const sql = this.connectionManager.sql();
    const query = (statement, inputs = {}) => {
      const request = new sql.Request(transaction);
      for (const [name, data] of Object.entries(inputs)) request.input(name, data);
      return request.query(statement);
    };
    // Discover child parents without retaining a child lock before its parent.
    // Revalidate after acquiring the whole graph in parent-first order below.
    const requested = table.cloudTable === "shifts" ? { recordset: [] } : await new sql.Request(this.connectionManager.pool)
      .input("ids", JSON.stringify(ids)).query(`SELECT id,store_id,shift_id FROM dbo.[${table.sqlServerTable}]
      WHERE id IN (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids));`);
    const local = requested.recordset ?? [];
    if (local.some(row => recordId(String(row.store_id ?? "")) !== branch) ||
        changes.some(change => change.row_data && recordId(String(change.row_data.store_id ?? "")) !== branch))
      throw Object.assign(new Error("The closing download does not belong to the verified branch."), { code: "SYNC_BRANCH_FORBIDDEN", table: table.cloudTable });
    const shiftIds = [...new Set(table.cloudTable === "shifts" ? ids :
      [...local.map(row => row.shift_id), ...changes.map(change => change.row_data?.shift_id)].filter(Boolean).map(id => recordId(String(id))))].sort();
    // An absent child tombstone cannot reveal its former parent. Do not infer
    // that an unknown closing history has no pending local work.
    if (shiftIds.some(id => !UUID.test(id))) return true;
    const checked = this.pendingGraphChecks.get(transaction);
    if (!requireExact && !incomingGraph && shiftIds.length && checked?.branch === branch && shiftIds.every(id => checked.shifts.has(id))) return false;
    const graph = new Map();
    let matchedExpired=false,attempted=false;
    const issue={};
    const compareOnce=async()=>{
      if(attempted || shiftIds.length!==1 || !incomingGraph)return;
      attempted=true;
      matchedExpired=await this.proveExactShiftGraph(query,branch,shiftIds[0],incomingGraph,issue,requireExact?extension:null);
    };
    const unverified=(message,name)=>require("./recovery-reason.cjs").note(
      Object.assign(new Error(message),{code:"ELOCAL_PENDING_UNVERIFIED",table:name}),issue.reason);
    let total = 0;
    for (const name of SHIFT_GRAPH_TABLES) {
      const rows = (await query(`SELECT TOP (2001) id,store_id${name === "shifts" ? "" : ",shift_id"} FROM dbo.[${name}] WITH (UPDLOCK,HOLDLOCK)
        WHERE ${name === "shifts" ? "id" : "shift_id"} IN (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@shifts)) ORDER BY id;`,
      { shifts: JSON.stringify(shiftIds) })).recordset ?? [];
      total += rows.length;
      if (total > 2000) return true;
      if (rows.some(row => recordId(String(row.store_id ?? "")) !== branch))
        throw Object.assign(new Error("The saved closing graph crosses the verified branch."), { code: "SYNC_BRANCH_FORBIDDEN", table: name });
      graph.set(name, new Set(rows.map(row => recordId(String(row.id)))));
    }
    if (table.cloudTable !== "shifts") {
      const revalidated = (await query(`SELECT id,store_id,shift_id FROM dbo.[${table.sqlServerTable}] WITH (UPDLOCK,HOLDLOCK)
        WHERE id IN (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids));`, { ids: JSON.stringify(ids) })).recordset ?? [];
      if (revalidated.some(row => !shiftIds.includes(recordId(String(row.shift_id))) || recordId(String(row.store_id)) !== branch)) return true;
    }
    if(requireExact)await compareOnce();
    let reviewed=null;
    for (const name of SHIFT_GRAPH_TABLES) {
      const keys = new Set(graph.get(name));
      if (name === table.cloudTable) ids.forEach(id => keys.add(id));
      const inputs = { branch, entity: name, ids: JSON.stringify([...keys]) };
      // Unknown/deleted journal keys cannot safely be attributed to a former
      // shift from a key-only journal. Keep the queue and defer the download.
      const journal = await query(`SELECT TOP (1) journal.entity_id FROM dbo.sync_change_journal journal WITH (UPDLOCK,HOLDLOCK)
        WHERE journal.entity_type=@entity AND journal.branch_id IN (@branch,'global') AND journal.acknowledged_at IS NULL
        AND (TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(journal.entity_id)=1 THEN journal.entity_id ELSE N'{}' END,'$.id')) IN
          (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids)) OR NOT EXISTS
          (SELECT 1 FROM dbo.[${name}] saved WHERE saved.id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(journal.entity_id)=1 THEN journal.entity_id ELSE N'{}' END,'$.id'))));`, inputs);
      if (journal.recordset?.length) return true;
      const bounds = (await query(`SELECT CONVERT(nvarchar(30),(SELECT TOP (1) change_tracking_version FROM dbo.sync_checkpoints WITH (UPDLOCK,HOLDLOCK)
        WHERE branch_id=@branch AND entity_type=@entity AND direction='push')) AS checkpoint_version,
        CONVERT(nvarchar(30),CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(@object))) AS min_version, CONVERT(nvarchar(30),CHANGE_TRACKING_CURRENT_VERSION()) AS current_version;`,
      { branch, entity: name, object: `dbo.${name}` })).recordset?.[0];
      const since = ctVersion(bounds?.checkpoint_version),minimum=ctVersion(bounds?.min_version),current=ctVersion(bounds?.current_version);
      const valid = since !== null && minimum !== null && current !== null && BigInt(since)>=BigInt(minimum) && BigInt(since)<=BigInt(current);
      // Missing/expired CT evidence is not proof of no local edits. A fresh
      // empty graph may bootstrap without inventing a checkpoint.
      if (!valid) {
        if (graph.get(name).size) {
          await compareOnce();
          if(!matchedExpired && !extension?.allowed)throw unverified("Local closing Change Tracking history is missing or expired. Retained local work must be reviewed before this download can advance.",name);
        }
        continue;
      }
      const tracked = await query(`DECLARE @baseline bigint=CONVERT(bigint,@since);
        SELECT TOP (2001) CT.id, CT.SYS_CHANGE_OPERATION AS operation,CONVERT(nvarchar(30),CT.SYS_CHANGE_VERSION) exact_version FROM CHANGETABLE(CHANGES dbo.[${name}], @baseline) CT
        WHERE (CT.SYS_CHANGE_CONTEXT IS NULL OR CT.SYS_CHANGE_CONTEXT<>0x434C4F5544)
        AND (CT.id IN (SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@ids)) OR CT.SYS_CHANGE_OPERATION='D');`,
      { since, ids: JSON.stringify([...keys]) });
      const trackedRows=tracked.recordset??[];
      const covered=trackedRows.length<=2000 ? await this.intents.coveredChanges(this.tables.get(name),trackedRows,branch,transaction) : new Set();
      const unproved=trackedRows.filter(row=>!covered.has(recordId(String(row.id))));
      if(unproved.length&&trackedRows.length<=2000&&requireExact&&matchedExpired&&reviewedCoverage&&this.reviewedShiftRecovery){
        reviewed??=await this.reviewedShiftRecovery.verify(transaction,reviewedCoverage,incomingGraph,branch);
        if(!ctVersion(reviewed?.beforeCtVersion))throw Object.assign(new Error('The reviewed closing position is invalid.'),{code:'ELOCAL_CT_PENDING',table:name});
      }
      if (unproved.some(row=>!reviewed||row.operation==='D'||!graph.get(name).has(recordId(String(row.id)))||!ctVersion(row.exact_version)||BigInt(row.exact_version)>BigInt(reviewed.beforeCtVersion))) throw Object.assign(new Error("A local closing Change Tracking edit is still beyond its upload checkpoint. Upload or resolve it before retrying this cloud page."),
        { code: "ELOCAL_CT_PENDING", table: name });
    }
    if(requireExact&&!matchedExpired){
      await compareOnce();
      if(!matchedExpired && !extension?.allowed)throw unverified("A retained closing graph no longer exactly matches the verified cloud snapshot.",table.cloudTable);
    }
    if (!matchedExpired && shiftIds.length) this.pendingGraphChecks.set(transaction, { branch, shifts: new Set([
      ...(checked?.branch === branch ? checked.shifts : []), ...shiftIds,
    ]) });
    if(matchedExpired){let proofs=this.exactGraphChecks.get(transaction);if(!proofs){proofs=new Map();this.exactGraphChecks.set(transaction,proofs);}proofs.set(branch+":"+shiftIds[0],{graph:incomingGraph,fingerprint:matchedExpired});}
    return false;
  }
  async unacknowledged(value, entityIds, transaction, options) {
    const { table } = this.table(value);
    if (!entityIds.length) return new Set();
    if (["products","stock_delta_applied","item_activity_logs"].includes(table.sqlServerTable)) {
      const keys=entityIds.map(id=>{
        if(typeof id==="string" && id.startsWith("{"))return JSON.parse(id);
        return { [table.sqlServerTable==="stock_delta_applied"?"movement_id":"id"]:id };
      });
      if (await this.wholesalePending(table,keys,transaction)) return new Set(entityIds);
    }
    if (SHIFT_GRAPH_TABLES.includes(table.cloudTable))
      return new Set(await this.pendingShiftGraph(table, entityIds, transaction, options) ? entityIds : []);
    const request = transaction ? new (this.connectionManager.sql().Request)(transaction) : this.connectionManager.pool.request();
    request.input("entity", table.sqlServerTable);
    const params = entityIds.map((id, index) => { request.input(`id${index}`, id); return `@id${index}`; });
    const result = await request.query(`SELECT entity_id FROM dbo.sync_change_journal WHERE entity_type=@entity AND acknowledged_at IS NULL AND entity_id IN (${params.join(",")});`);
    return new Set((result.recordset ?? []).map((row) => row.entity_id));
  }
}
module.exports = { ChangeReader };
