const { normalizeUuidFields, recordId } = require("../../sync/uuid-fields.cjs");
const { createHash } = require("node:crypto");
const { branchPredicate, rendererReadBranchPredicate } = require("../branch-scope.cjs");
const { isFinancialStockUpdate, assertFinancialStockUpdate } = require("../financial-stock-policy.cjs");
const { capturesBooking, bookingStorage, assertBookingPredecessors, captureBookingUpload } = require("../booking-upload.cjs");
const { stockAdjustmentScope, prepareStockAdjustment, stampStockAdjustments, saveStockAdjustmentReceipts } = require("../stock-adjustment-receipts.cjs");
const { stockMap } = require("../stock-history-contract.cjs");

const { projection } = require("../../sync/shift-recovery-exact.cjs");
const SALE_STOCK_MUTABLE = new Set(["stock_quantity", "stock_by_store", "row_version", "updated_at", "is_archived", "archived_at"]);
const stockRefused = () => { throw Object.assign(new Error("The sale stock write no longer matches its verified branch product."), { code: "SYNC_BRANCH_FORBIDDEN", table: "products" }); };
const stableProduct = (table,row) => JSON.stringify(table.columns.filter(column => !SALE_STOCK_MUTABLE.has(column.sqlServerColumn)).map(column => [column.sqlServerColumn,row[column.sqlServerColumn]]));
const AGGREGATE_KINDS = new Set([
  "sale", "payment", "refund", "shift", "product", "receiving", "stock",
  "transfer", "booking", "held_order", "general", "branch",
]);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}

function stableUuid(value) {
  const hex = createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}

function entityKey(table, row, match = null) {
  const primary = table.columns.filter((column) => column.primaryKey).map((column) => column.sqlServerColumn);
  const source = { ...(match ?? {}), ...(row ?? {}) };
  const key = Object.fromEntries(primary.map((column) => [column, source[column]]));
  if (!primary.length || Object.values(key).some((value) => value == null))
    throw new Error(`A complete stable key is required for ${table.sqlServerTable}.`);
  const encoded = JSON.stringify(key);
  if (encoded.length > 128) throw new Error(`The stable key for ${table.sqlServerTable} is too large.`);
  return encoded;
}

function branchFor(operation, fallback) {
  const row = { ...(operation.match ?? {}), ...(operation.rows?.[0] ?? operation.values ?? {}) };
  return String(row.store_id ?? row.branch_id ?? row.from_store_id ?? row.to_store_id ?? fallback ?? "global").slice(0, 128);
}

function saleActivityPlan(operations, branchId) {
  const inserts = table => operations.filter(operation => operation.table === table && ["insert", "upsert"].includes(operation.kind))
    .flatMap(operation => operation.rows ?? (operation.values ? [operation.values] : []));
  const sales = inserts("sales");
  if (sales.length !== 1 || sales[0].store_id !== branchId || !sales[0].bill_number) return null;
  const counts = new Map();
  for (const { product_id } of inserts("item_activity_logs")) counts.set(product_id, (counts.get(product_id) ?? 0) + 1);
  return counts.size ? { id: sales[0].id, branchId, counts, balances: new Map() } : null;
}

function recordedSaleStock(row, branchId) {
  // The exact product projection casts SQL Server's integer to text.
  if (typeof row.stock_quantity !== "string" || !/^-?(?:0|[1-9]\d{0,9})$/.test(row.stock_quantity)) return null;
  try {
    const stock = stockMap(row.stock_by_store);
    if ([...stock.values()].reduce((total, quantity) => total + quantity, 0n) !== BigInt(row.stock_quantity)) return null;
    const quantity = stock.get(branchId) ?? 0n;
    return quantity >= -2147483648n && quantity <= 2147483647n ? Number(quantity) : null;
  } catch { return null; }
}

class AggregateRepository {
  constructor(connectionManager, operationsRepository, {financialOperations=null, saleOutbox=null, stockHistory=operationsRepository.stockHistory??null} = {}) {
    this.connectionManager = connectionManager;
    this.operationsRepository = operationsRepository;
    this.financialOperations = financialOperations;
    this.saleOutbox = saleOutbox;
    this.stockHistory = stockHistory;
  }

  async assertBranch(transaction, table, record, match, branchId, financialStock = false) {
    if (table.scope !== "branch") return;
    if (!branchId) throw Object.assign(new Error("The terminal branch is not configured."), { code: "EBRANCH" });
    const predicate = financialStock ? rendererReadBranchPredicate(this.operationsRepository.registry, table, "candidate") : branchPredicate(this.operationsRepository.registry, table, "candidate");
    // Some catalogue tables are marked branch-aware but intentionally carry
    // stock for several stores in one shared row. Their generated registry has
    // no row predicate; server-side stock movement RPCs protect those writes.
    if (!predicate) return;
    const primary = table.columns.filter((column) => column.primaryKey).map((column) => column.sqlServerColumn);
    const source = { ...(match ?? {}), ...(record ?? {}) };
    if (!primary.length || primary.some((column) => source[column] == null))
      throw Object.assign(new Error(`A complete stable key is required for ${table.sqlServerTable}.`), { code: "EBRANCH_SCOPE" });
    const request = new (this.connectionManager.sql().Request)(transaction).input("branch", String(branchId));
    const key = primary.map((column, index) => {
      request.input(`scope${index}`, source[column]);
      return `candidate.[${column}]=@scope${index}`;
    }).join(" AND ");
    const result = await request.query(`SELECT CASE WHEN EXISTS(
      SELECT 1 FROM dbo.[${table.sqlServerTable}] candidate WHERE ${key} AND (${predicate})
    ) THEN 1 ELSE 0 END allowed;`);
    if (Number(result.recordset?.[0]?.allowed ?? 0) !== 1)
      throw Object.assign(new Error(`${table.cloudTable} does not belong to this terminal branch.`), {
        code: "SYNC_BRANCH_FORBIDDEN", table: table.cloudTable,
      });
  }

  async captureSaleStock(transaction, table, operation, aggregate, kind) {
    if (kind !== "sale" || !isFinancialStockUpdate(operation, aggregate)) return null;
    const predicate = rendererReadBranchPredicate(this.operationsRepository.registry, table, "source");
    if (!predicate || !aggregate.branchId) stockRefused();
    const result = await new (this.connectionManager.sql().Request)(transaction)
      .input("product", operation.match?.id).input("branch", String(aggregate.branchId))
      .query(`SELECT ${projection(table)} FROM dbo.products source WITH(UPDLOCK,HOLDLOCK) WHERE source.id=@product AND (${predicate});`);
    if (result.recordset?.length !== 1) stockRefused();
    const before = result.recordset[0];
    assertFinancialStockUpdate(operation, aggregate, before);
    return { before, identity: stableProduct(table,before) };
  }

  async confirmSaleStock(transaction, table, operation, aggregate, captured, affected) {
    if (affected !== 1) stockRefused();
    const result = await new (this.connectionManager.sql().Request)(transaction).input("product", operation.match.id)
      .query(`SELECT ${projection(table)} FROM dbo.products source WITH(UPDLOCK,HOLDLOCK) WHERE source.id=@product;`);
    if (result.recordset?.length !== 1 || stableProduct(table,result.recordset[0]) !== captured.identity) stockRefused();
    // Reuse the strict branch-only stock equation against actual persisted
    // values. Ownership/catalogue facts must remain unchanged; consuming the
    // last stock unit may remove the transient read predicate's stock proof.
    assertFinancialStockUpdate({ ...operation, values: { stock_quantity: result.recordset[0].stock_quantity, stock_by_store: result.recordset[0].stock_by_store } }, aggregate, captured.before);
    return result.recordset[0];
  }

  async stampSaleActivity(transaction, operation, plan) {
    if (!plan?.balances.size || operation.table !== "item_activity_logs" || !["insert", "upsert"].includes(operation.kind) ||
        this.operationsRepository.tables.get(operation.table)?.conflictRule !== "movement_delta") return operation;
    if (plan.bill === undefined) {
      const result = await new (this.connectionManager.sql().Request)(transaction).input("sale", plan.id)
        .query("SELECT store_id,bill_number FROM dbo.sales WITH(UPDLOCK,HOLDLOCK) WHERE id=@sale;");
      const saved = result.recordset?.[0];
      plan.bill = saved?.store_id === plan.branchId ? saved.bill_number : null;
    }
    if (!plan.bill) return operation;
    const stamp = row => {
      const stock = plan.balances.get(row.product_id);
      if (!stock || row.store_id !== plan.branchId || row.reference !== plan.bill || row.activity_type !== "sale" ||
          (row.sale_id != null && row.sale_id !== plan.id) || row.quantity_delta !== stock.delta) return row;
      return { ...row, stock_before: stock.before, stock_after: stock.after };
    };
    return operation.rows ? { ...operation, rows: operation.rows.map(stamp) }
      : operation.values ? { ...operation, values: stamp(operation.values) } : operation;
  }

  async assertNewSaleIdentities(transaction, operations) {
    const ids = operations.filter(operation => operation.table === "sales" && ["insert", "upsert"].includes(operation.kind))
      .flatMap(operation => operation.rows ?? (operation.values ? [operation.values] : [])).map(row => row.id);
    // A different operation receipt cannot prove that an existing bill's
    // financial/stock effects are missing. Hold partial legacy states too.
    if (ids.some(value => typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) || new Set(ids).size !== ids.length)
      throw Object.assign(new Error("The sale contains duplicate or invalid saved bill identities."), { code: "EIDEMPOTENCY", table: "sales" });
    for (const saleId of [...ids].sort()) {
      const existing = await new (this.connectionManager.sql().Request)(transaction).input("sale", saleId)
        .query("SELECT id FROM dbo.sales WITH(UPDLOCK,HOLDLOCK) WHERE id=@sale;");
      if (existing.recordset?.length) throw Object.assign(new Error("This sale could not be safely matched to a new local receipt. Check the bill in Sales before retrying; saved records have not been rewritten."), { code: "EEXISTING_SALE_RECONCILIATION", table: "sales" });
    }
  }

  async commit(kind, aggregate) {
    // SQL Server has already rolled back a deadlock victim. Retry the whole
    // atomic operation with the same receipt, never an individual statement
    // or an ambiguous connection/commit timeout.
    for (let attempt = 0; ; attempt += 1) {
      try { return await this.commitOnce(kind,aggregate); }
      catch (error) {
        if (error?.sqlNumber !== 1205 || attempt >= 2) throw error;
        await new Promise(resolve => setTimeout(resolve,100 * (attempt + 1)));
      }
    }
  }

  async assertBookingHandover(transaction, { branchId, bookingHandover }) {
    if (!bookingHandover) return;
    const { sale, booking, tender } = bookingHandover;
    const result = await new (this.connectionManager.sql().Request)(transaction)
      .input("booking", booking.match.id).input("branch", branchId)
      .query(`SELECT b.status,b.total,b.row_version,b.member_id,b.job_status,b.sale_receipt_no,
        (SELECT COALESCE(SUM(p.amount),0) FROM dbo.booking_payments p WITH (HOLDLOCK)
         WHERE p.booking_id=b.id AND p.status='settled') AS settled_paid
        FROM dbo.bookings b WITH (UPDLOCK,HOLDLOCK) WHERE b.id=@booking AND b.store_id=@branch;`);
    const row = result.recordset?.[0];
    if (!row || row.status !== "active" || row.sale_receipt_no || Number(row.row_version) !== booking.match.row_version ||
        (row.member_id ? recordId(row.member_id) : null) !== (sale.member_id ? recordId(sale.member_id) : null))
      throw Object.assign(new Error("BOOKING_CHANGED"), { code: "EBOOKING_CHANGED" });
    const cents = value => Math.round(Number(value) * 100);
    const total = cents(row.total);
    const paid = cents(row.settled_paid);
    const change = cents(sale.change_amount);
    const finalPaid = paid + cents(tender?.amount ?? 0);
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(paid) || !Number.isSafeInteger(change) || change < 0 ||
        cents(sale.total_amount) !== total || cents(sale.paid_amount) !== total ||
        cents(booking.values.paid) !== finalPaid || finalPaid !== total ||
        (change > 0 && sale.payment_type !== "cash") ||
        (tender && cents(tender.change_given) !== change) ||
        (row.job_status ? booking.values.job_status !== "collected" : "job_status" in booking.values))
      throw Object.assign(new Error("BOOKING_CHANGED"), { code: "EBOOKING_CHANGED" });
  }

  async commitOnce(kind, aggregate) {
    aggregate = normalizeUuidFields(aggregate);
    if (!AGGREGATE_KINDS.has(kind)) throw new Error("Unsupported aggregate type.");
    const operations = this.operationsRepository.validate(aggregate?.operations);
    const adjustmentScope = stockAdjustmentScope(kind, operations, aggregate);
    let stockArrival;
    if(aggregate.stockArrival!==undefined){
      if(kind!=="receiving")throw Object.assign(new Error("An arrival time belongs only to receiving stock."),{code:"ESTOCK_ARRIVAL_INVALID"});
      stockArrival=require("../../stock-arrival.cjs").normalizeStockArrival(aggregate.stockArrival);
      if(!this.stockHistory)throw Object.assign(new Error("Update stock history before entering a separate arrival time. The receiving invoice has not been saved."),{code:"ESTOCK_HISTORY_SCHEMA_REQUIRED"});
    }
    const operationId = aggregate?.operationId || stableUuid({ kind, operations });
    if (!/^[0-9a-f-]{36}$/i.test(operationId)) throw new Error("A stable aggregate UUID is required.");
    const payloadHash = createHash("sha256").update(JSON.stringify(canonical({ kind, operations,...(stockArrival?{stockArrival}:{}),...(aggregate.clearanceChoices?.length?{clearanceChoices:aggregate.clearanceChoices}:{}) }))).digest("hex");
    const financialStore=this.financialOperations?.enabled===true?this.financialOperations:null;
    // A durable receipt must still be replayable after the shift closes.
    let sessionFence,sessionError;
    if(operations.some(operation=>operation.table==="shift_sessions")){
      try{sessionFence=await require("../shift-session-guard.cjs").preflight(this.operationsRepository,operations,aggregate);}
      catch(error){sessionError=error;}
    }
    const financialContext=financialStore?await financialStore.prepareContext({branchId:aggregate.branchId,terminalId:aggregate.terminalId,operationId,kind}):null;
    const saleOutbox = kind === "sale" ? this.saleOutbox : null;
    const cashCheckoutContext = saleOutbox?.installedHandoff
      ? require("../../sync/cash-checkout-route.cjs").contextForCashCheckout(operationId) : null;
    let cashAuthor, cashAuthorError;
    try { cashAuthor = await saleOutbox?.prepareCashAuthor?.(); }
    catch (error) { cashAuthorError = error; }
    const sql = this.connectionManager.sql();
    const transaction = new sql.Transaction(this.operationsRepository.pool());
    await transaction.begin(sql.ISOLATION_LEVEL?.SERIALIZABLE);
    let stage = "operation receipt";
    let tableName = null;
    try {
      const prior = await new sql.Request(transaction).input("operation_id", sql.UniqueIdentifier, operationId)
        .query("SELECT note FROM dbo.local_operation_receipts WITH (UPDLOCK,HOLDLOCK) WHERE operation_id=@operation_id;");
      if (prior.recordset?.length) {
        if (prior.recordset[0].note !== payloadHash)
          throw Object.assign(new Error("The operation ID was already used with different data."), { code: "EIDEMPOTENCY" });
        await transaction.commit();
        return { ok: true, operationId, replayed: true, affected: 0 };
      }

      if (sessionError || sessionFence) {
        stage = "shift session verification";
        tableName = "shift_sessions";
      }
      if (sessionError) throw sessionError;
      sessionFence?.();
      if (cashAuthorError) throw cashAuthorError;
      if (aggregate.bookingHandover && saleOutbox)
        throw Object.assign(new Error("This terminal cannot publish a booking handover through its grouped cash feed yet."), { code: "EBOOKING_HANDOVER_SYNC_UNAVAILABLE" });
      const bookingSource = capturesBooking(operations) ? await bookingStorage(transaction) : null;
      await this.assertNewSaleIdentities(transaction, operations);
      await this.assertBookingHandover(transaction, aggregate);
      if (bookingSource && aggregate.bookingHandover)
        await assertBookingPredecessors(transaction, aggregate.branchId, aggregate.bookingHandover.booking.match.id);

      // Close-start takes the same shift row lock. Once counting begins no
      // sale can race the database totals used for reconciliation.
      for (const sale of operations.filter((op) => op.table === "sales" && ["insert", "upsert"].includes(op.kind)).flatMap((op) => op.rows ?? [])) {
        if (sale.coupon_promo_id) {
          const campaign = await new sql.Request(transaction)
            .input("promotion", String(sale.coupon_promo_id)).input("store", String(sale.store_id ?? aggregate.branchId))
            .query("SELECT p.title,p.is_active,p.deleted_at,p.code_scope,p.code_cluster_id,s.group_id FROM dbo.promotions p LEFT JOIN dbo.stores s ON s.id=@store WHERE p.id=TRY_CONVERT(uniqueidentifier,@promotion) AND p.promo_type='code';");
          const code = campaign.recordset?.[0];
          if (code && (!code.is_active || code.deleted_at ||
            String(code.title).trim().toUpperCase() !== String(sale.coupon_code ?? "").trim().toUpperCase() ||
            (code.code_scope || "bill") !== sale.coupon_scope ||
            (code.code_cluster_id && code.code_cluster_id !== code.group_id)))
            throw Object.assign(new Error("The reusable code is no longer valid for this store. Refresh the code before completing the sale."), { code: "ECOUPON_SCOPE" });
        }
        if (!sale.shift_id) continue;
        const shift = await new sql.Request(transaction).input("shift", String(sale.shift_id)).input("branch", aggregate.branchId)
          .query("SELECT state,status,closed_at,terminal_id FROM dbo.shifts WITH (UPDLOCK,HOLDLOCK) WHERE id=TRY_CONVERT(uniqueidentifier,@shift) AND store_id=@branch;");
        const row = shift.recordset?.[0];
        if (!row || row.closed_at || row.status !== "OPEN" || (row.state && row.state !== "ACTIVE"))
          throw Object.assign(new Error("This shift is closing or closed. Refresh the shift status before recording a sale."), { code: "ESHIFT_CLOSED" });
        if (saleOutbox?.installedHandoff) saleOutbox.assertInstalledShift(row.terminal_id);
      }
      let affected = 0;
      const financialTokens=[],openingTokens=new Map();
      if(financialStore){
        const monetary=new Set(['total_amount','payment_type','payments','discount_amount','is_refunded','store_id','shift_id']);
        const sales=operations.filter(op=>op.table==='sales' && (['insert','upsert','delete'].includes(op.kind)||Object.keys(op.values??{}).some(key=>monetary.has(key))));
        const grouped=new Map();
        for(const op of sales){
          const records=op.rows?.length?op.rows:[op.values??op.match];
          for(const record of records){
            const saleId=record?.id??op.match?.id;
            if(typeof saleId!=='string'||! /^[0-9a-f-]{36}$/i.test(saleId))throw Object.assign(new Error('An exact sale identity is required for financial capture.'),{code:'EFINANCIAL_OPERATION_INVALID'});
            const saved=(await new sql.Request(transaction).input('sale',saleId).query('SELECT store_id,shift_id FROM dbo.sales WHERE id=@sale;')).recordset?.[0];
            const branchId=saved?.store_id??record.store_id??aggregate.branchId;
            const shiftId=saved?.shift_id??record.shift_id??null;
            if(branchId!==aggregate.branchId)throw Object.assign(new Error('The financial sale does not belong to this terminal branch.'),{code:'SYNC_BRANCH_FORBIDDEN'});
            const key=shiftId??'';if(!grouped.has(key))grouped.set(key,new Set());grouped.get(key).add(saleId.toLowerCase());
          }
        }
        for(const[shiftId,sales]of [...grouped].sort(([a],[b])=>a.localeCompare(b))){
          const action=kind==='refund'?'REFUND':kind==='payment'?'TENDER':'SALE';
          const token=await financialStore.captureMutation(transaction,{branchId:aggregate.branchId,terminalId:aggregate.terminalId,shiftId:shiftId||null,operationId,action,preparedContext:financialContext,saleIds:[...sales]});financialTokens.push(token);
        }
      }
      // An explicit booking handover has already passed its own locked sale and
      // booking validation. Ordinary receipts use locally verified clearance policy.
      const clearanceFence = aggregate.verifyClearanceCheckout
        ? await aggregate.verifyClearanceCheckout(transaction,operations,aggregate) : null;
      // Keep the existing shift/financial-head lock order before product locks.
      stage = "stock adjustment preimage";
      const adjustmentPlan = adjustmentScope ? await prepareStockAdjustment(sql, transaction, operations, adjustmentScope) : null;
      // The origin capture must read the generated receipt from this same
      // transaction. The regular operation loop must not write it a second time.
      const stockSources = adjustmentPlan?.movements.length
        ? [...operations, { kind: "insert", table: "stock_delta_applied", rows: adjustmentPlan.movements }]
        : operations;
      const financialSaleOrigin = kind === "sale" && financialTokens.length === 1 && financialTokens[0] !== null;
      const stockCapture=this.stockHistory?await this.stockHistory.begin(transaction,stockSources,{
        operationId,branchId:aggregate.branchId,terminalId:aggregate.terminalId,
        actorId:aggregate.activityOperator?.subject,kind,
        groupedCashOrigin: Boolean(saleOutbox?.installedHandoff && cashAuthor),
        financialSaleOrigin,
        ...(stockArrival?{effectiveAt:stockArrival.effectiveAt,arrivalReason:stockArrival.reason}:{}),
      }):null;
      if(stockArrival&&stockCapture==null)throw Object.assign(new Error("The stock-history update is not available. The receiving invoice has not been saved."),{code:"ESTOCK_HISTORY_SCHEMA_REQUIRED"});
      const newOpenings = new Set();
      const confirmedStock = saleOutbox ? new Map() : null;
      // Grouped checkout retains its existing signed movement projection.
      const saleActivity = kind === "sale" && !saleOutbox ? saleActivityPlan(operations, aggregate.branchId) : null;
      const bookingChanges = [];
      for (const requestedOperation of operations) {
        const operation = await this.stampSaleActivity(transaction, stampStockAdjustments(requestedOperation, adjustmentScope), saleActivity);
        stage = "business rows";
        tableName = operation.table;
        if (this.operationsRepository.tables.get(operation.table)?.direction === "pull")
          throw new Error(`${operation.table} is centrally managed and cannot be changed by the local database.`);
        const table = this.operationsRepository.tables.get(operation.table);
        const records = operation.rows?.length ? operation.rows : [operation.values ?? operation.match];
        if(operation.table==="shifts" && ["insert","upsert"].includes(operation.kind))for(const record of records){
          const saved=await new sql.Request(transaction).input("shift",record.id)
            .query("SELECT id FROM dbo.[shifts] WITH(UPDLOCK,HOLDLOCK) WHERE id=@shift;");
          if(!saved.recordset?.length){
            newOpenings.add(record.id);
            if(financialStore&&!openingTokens.has(record.id)){
              openingTokens.set(record.id,await financialStore.captureOpening(transaction,{branchId:aggregate.branchId,terminalId:aggregate.terminalId,shiftId:record.id,operationId,preparedContext:financialContext}));
            }
          }
        }
        // Deletes must be checked while their owner row still exists. Inserts
        // and updates are checked after application so child ownership can be
        // resolved through a parent written earlier in the same aggregate.
        if (operation.kind === "delete") {
          for (const record of records) await this.assertBranch(transaction, table, record, operation.match, aggregate.branchId);
        }
        // OperationsRepository applies the branch predicate inside every SQL
        // MERGE/UPDATE.  Omitting this scope bound @branch to the string
        // "undefined", silently filtered out otherwise valid insert sources,
        // and made the post-write ownership check report a false branch
        // violation for sales, shift sessions, and other aggregates.
        const stockPreimage = await this.captureSaleStock(transaction, table, operation, aggregate, kind);
        if (stockPreimage && saleOutbox?.installedHandoff)
          await saleOutbox.assertInstalledStockBaseline(transaction, operation.match.id, aggregate.branchId);
        const operationAffected = await this.operationsRepository.applyOperation(transaction, operation, {
          branchId: aggregate.branchId,
          terminalId: aggregate.terminalId,
          managementDevice: aggregate.managementDevice === true,
          permissions: aggregate.permissions,
          productWriteKind: aggregate.productWriteKind,
          financialStockDeltas: aggregate.financialStockDeltas,
          enforcePermissions: true,
          isSettingsAdmin: aggregate.isSettingsAdmin === true,
          memberAccrual: aggregate.memberAccrual,
          financialExchangeLinks: aggregate.financialExchangeLinks,
          activityOperator: aggregate.activityOperator,
          ...(cashCheckoutContext ? { cashCheckoutContext } : {}),
        });
        const bookingWriteMustApply = (operation.table === "bookings" && operation.requireMatch) ||
          (operation.table === "booking_payments" && aggregate.bookingHandover);
        if (bookingWriteMustApply && operationAffected !== 1)
          throw Object.assign(new Error("BOOKING_CHANGED"), { code: "EBOOKING_CHANGED" });
        if (operation.requireMatch && operationAffected !== 1)
          throw Object.assign(
            new Error(operation.table === "products"
              ? "A sale product is missing from local SQL Server. Synchronize the catalogue before retrying payment."
              : "The original bill is missing, refunded, or has already been exchanged."),
            { code: operation.table === "products" ? "EPRODUCT_STATE" : "EEXCHANGE_STATE" },
          );
        affected += operationAffected;
        if (operation.kind !== "delete") {
          if (stockPreimage) {
            const saved = await this.confirmSaleStock(transaction, table, operation, aggregate, stockPreimage, operationAffected);
            const productId = recordId(operation.match.id);
            const delta = aggregate.financialStockDeltas.get(productId);
            if (confirmedStock) {
              confirmedStock.set(productId, { delta, product: stockPreimage.before });
            } else if (saleActivity?.counts.get(productId) === 1 && Number.isInteger(delta) && delta < 0) {
              const before = recordedSaleStock(stockPreimage.before, saleActivity.branchId);
              const after = recordedSaleStock(saved, saleActivity.branchId);
              if (before !== null && after !== null && after - before === delta) saleActivity.balances.set(productId, { before, after, delta });
            }
          }
          else for (const record of records) await this.assertBranch(transaction, table, record, operation.match, aggregate.branchId, isFinancialStockUpdate(operation, aggregate));
        }
        for (const record of records) {
          const entity = entityKey(table, record, operation.match);
          const journalOperation = operation.kind === "delete" ? "delete" : operation.kind === "insert" ? "insert" : "update";
          const request = new sql.Request(transaction)
            .input("entity_type", operation.table)
            .input("entity_id", entity)
            .input("operation", journalOperation)
            .input("branch_id", branchFor(operation, aggregate.branchId))
            .input("entity_version", Number(record?.row_version ?? 1))
            .input("aggregate_id", sql.UniqueIdentifier, operationId);
          await request.query(`INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id)
            VALUES(@entity_type,@entity_id,@operation,@branch_id,@entity_version,@aggregate_id);`);
          if (bookingSource) bookingChanges.push({ table: operation.table, entity, op: journalOperation });
        }
      }
      if (adjustmentPlan) {
        stage = "stock adjustment receipt";
        tableName = "stock_delta_applied";
        affected += await saveStockAdjustmentReceipts(sql, transaction, adjustmentPlan, adjustmentScope.branchId, operationId);
      }
      if (saleOutbox) {
        stage = "sale event capture";
        tableName = "pos_sync_sale_outbox_v1";
        await saleOutbox.capture(transaction, {
          operationId, branchId: aggregate.branchId, terminalId: aggregate.terminalId, operations, confirmedStock, cashAuthor,
        });
      }
      stage = "operation receipt";
      if(newOpenings.size){
        const {ShiftIntentStore}=require("../shift-intents.cjs");
        const store=new ShiftIntentStore(this.connectionManager,this.operationsRepository.registry);
        for(const shiftId of newOpenings){await store.freezeOpening(transaction,operationId,aggregate.branchId,shiftId,{exactFinancial:financialStore!==null});if(financialStore)await financialStore.finalizeOpening(transaction,openingTokens.get(shiftId));}
      }
      let finalizedSale;
      for (const token of financialTokens) {
        const finalized = await financialStore.finalizeMutation(transaction, token);
        if (financialSaleOrigin) finalizedSale = finalized;
      }
      if (this.stockHistory) await this.stockHistory.finish(transaction, stockCapture, finalizedSale);
      tableName = "local_operation_receipts";
      await new sql.Request(transaction)
        .input("operation_id", sql.UniqueIdentifier, operationId)
        .input("operation_type", aggregate.bookingHandover
          ? bookingSource ? "booking_handover_frozen" : "booking_handover"
          : bookingSource ? "booking_frozen" : kind)
        .input("entity_id", operationId)
        .input("note", payloadHash)
        .query("INSERT dbo.local_operation_receipts(operation_id,operation_type,entity_id,note) VALUES(@operation_id,@operation_type,@entity_id,@note);");
      if (bookingSource) await captureBookingUpload(transaction, this.operationsRepository.registry, sql, {
        operationId, branchId: aggregate.branchId, terminalId: aggregate.terminalId, family: bookingSource,
        changes: bookingChanges, financial: financialStore !== null, handover: aggregate.bookingHandover,
      });
      if(financialStore)for(const token of [...financialTokens,...openingTokens.values()])financialStore.assertCurrent(transaction,token);
      cashAuthor?.assertCurrent();
      clearanceFence?.();
      sessionFence?.();
      await transaction.commit();
      return { ok: true, operationId, replayed: false, affected };
    } catch (error) {
      const rolledBack = await Promise.resolve(transaction.rollback()).then(() => true, () => false);
      if (rolledBack && error?.table === "held_orders" && ["EHELD_NOT_AVAILABLE", "EHELD_TERMINAL", "EHELD_SHIFT_CLOSED"].includes(error.code))
        throw error;
      if (rolledBack && error?.code === "ESHIFT_SESSION_CLOSED")
        throw Object.assign(new Error("The shift session could not be verified. Refresh Shifts and check the active shift before signing in again."),
          { code: error.code, stage, table: "shift_sessions" });
      if (rolledBack && (sessionError || sessionFence) && ["ESYNC_REQUEST_CONTEXT_CHANGED", "EACTIVATION_BINDING"].includes(error?.code))
        throw Object.assign(new Error("The registered session changed. Check this till and sign in again."),
          { code: error.code, stage, table: "shift_sessions" });
      if (rolledBack && ["ECLEARANCE_APPROVAL", "EAPPROVAL_POLICY", "EAPPROVAL_CONTEXT", "EBOOKING_CHANGED", "EBOOKING_HANDOVER_SYNC_UNAVAILABLE", "EBOOKING_PRIOR_PENDING",
        "EBOOKING_UPLOAD_STORAGE", "EBOOKING_UPLOAD_UNVERIFIED"].includes(error?.code)) throw error;
      if (rolledBack && saleOutbox?.installedHandoff && (error?.code === "ESALE_CASH_LEGACY_ONLY" ||
          (stage === "sale event capture" && error?.code === "ESALE_EVENT_UNVERIFIED")))
        throw Object.assign(new Error("The unsupported cash capture rolled back before the existing sale route."),
          { code: "ESALE_CASH_LEGACY_ONLY" });
      if (["EIDEMPOTENCY", "EEXISTING_SALE_RECONCILIATION", "EBRANCH", "EBRANCH_SCOPE", "SYNC_BRANCH_FORBIDDEN", "EEXCHANGE_STATE", "EPRODUCT_STATE", "PERMISSION_DENIED", "ESHIFT_TERMINAL", "ESALE_EVENT_UNVERIFIED", "ESALE_CASH_BRIDGE_UNVERIFIED",
        "ESTOCK_ADJUSTMENT_UNVERIFIED", "ESTOCK_ARRIVAL_INVALID", "ESTOCK_ARRIVAL_SOURCE_REQUIRED", "ESTOCK_HISTORY_SCHEMA_REQUIRED", "ESTOCK_HISTORY_FUTURE"].includes(error?.code))
        throw error;
      const target = tableName ? ` while writing ${tableName}` : "";
      const native = error?.originalError?.info ?? error?.originalError ?? error;
      const number = ((kind === "shift" || tableName === "held_orders") && require("../sql-error-diagnostic.cjs").sqlErrorDiagnostic(error).sqlNumber)
        || (error?.number ?? native?.number);
      const sqlNumber = number != null && Number.isFinite(Number(number)) && Number(number) > 0 ? Number(number) : null;
      const suffix = sqlNumber == null ? "" : ` (SQL Server ${sqlNumber})`;
      const sqlDetail = String(native?.message ?? error?.message ?? "")
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\s{2,}/g, " ")
        .slice(0, 500);
      const uniqueName = [2601,2627].includes(sqlNumber)
        ? /(?:index|constraint) ['"]([A-Za-z0-9_]{1,128})['"]/i.exec(sqlDetail)?.[1] : null;
      const message = [2601,2627].includes(sqlNumber)
        ? `A duplicate value conflicts with an existing record in ${tableName ?? "the local database"}${uniqueName ? ` (${uniqueName})` : ""}. No changes were committed. Review the document reference or other unique fields and retry.`
        : `Local SQL Server ${kind} commit failed${target}${suffix}.`;
      throw Object.assign(
        new Error(message),
        { code: "ESQLSERVER_WRITE", stage, table: tableName, sqlNumber, sqlDetail, cause: error },
      );
    }
  }
}

module.exports = { AggregateRepository, AGGREGATE_KINDS, stableUuid, canonical };
