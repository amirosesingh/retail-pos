const { createHash } = require("node:crypto");
const { validatePolicy } = require("./offline-approval-service.cjs");
const deny = (message) => {
  throw Object.assign(new Error(message), { code: "ECLEARANCE_APPROVAL" });
};
const { recordId } = require("./sync/uuid-fields.cjs");
const { toRendererRow } = require("./sync/row-codec.cjs");
const newRows = (ops, table) =>
  ops
    .filter((op) => op.table === table && ["insert", "upsert"].includes(op.kind))
    .flatMap((op) => (op.rows?.length ? op.rows : op.values ? [op.values] : []));
const dateOnly = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : value);
function saleWrites(ops) {
  return ops.some(
    (op) =>
      (op.table === "sale_items" &&
        !(
          op.kind === "update" &&
          Object.keys(op.values ?? {}).every((key) => ["refunded_qty", "row_version"].includes(key))
        )) ||
      (op.table === "sales" && ["insert", "upsert"].includes(op.kind)),
  );
}

async function pricingContext(sql, transaction, branch, terminal, items, scopedSettingsTable) {
  // UUID case can differ across replicas. Branch codes and named clusters keep their exact case.
  const scopeMatch = (
    column,
    param,
  ) => `(${column} COLLATE Latin1_General_100_BIN2=${param} COLLATE Latin1_General_100_BIN2 OR
    (LEN(${column})=36 AND LEN(${param})=36 AND TRY_CONVERT(uniqueidentifier,${column})=TRY_CONVERT(uniqueidentifier,${param})))`;
  const request = new sql.Request(transaction);
  const result = await request.input("branch", branch).input("terminal", terminal).query(`
    DECLARE @clusterId nvarchar(450)=(SELECT group_id FROM dbo.stores WITH(HOLDLOCK) WHERE ${scopeMatch("id", "@branch")});
    SELECT @clusterId AS group_id;
    SELECT [key],value FROM dbo.settings_scoped WITH(HOLDLOCK) WHERE [key] IN('clearance_campaigns_v1','clearance_campaigns_up_to_v1','clearance_campaigns_item_limits_v1')
      AND ((UPPER(scope)='BRANCH' AND ${scopeMatch("scope_id", "@branch")}) OR (UPPER(scope)='CLUSTER' AND ${scopeMatch("scope_id", "@clusterId")}));`);
  const cluster = result.recordsets[0][0]?.group_id,
    campaigns = result.recordsets[1];
  const now = Date.now(),
    ids = new Set(items.map((row) => String(row.product_id ?? "").toLowerCase()));
  const active = campaigns.some((row) =>
    Object.values(JSON.parse(row.value)).some(
      (c) =>
        c.active &&
        (!c.startsAt || Date.parse(c.startsAt) <= now) &&
        (!c.endsAt || now < Date.parse(c.endsAt)) &&
        (!items.length || c.productIds.some((id) => ids.has(id.toLowerCase()))),
    ),
  );
  if (!active) return null;
  const data = await new sql.Request(transaction)
    .input("branch", branch)
    .input("terminal", terminal)
    .input("cluster", cluster ?? "default")
    .input("settingsCluster", cluster || null)
    .input("ids", JSON.stringify([...ids])).query(`
      SELECT id,selling_price,barcode_variants FROM dbo.products WITH(HOLDLOCK) WHERE id IN(SELECT TRY_CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids));
      SELECT [key],scope,value FROM dbo.settings_scoped WITH(HOLDLOCK)
        WHERE [key] COLLATE Latin1_General_100_CI_AS IN(SELECT CONCAT(N'product_price:',value) FROM OPENJSON(@ids))
        AND (LOWER(scope)='global' OR (LOWER(scope)='branch' AND ${scopeMatch("scope_id", "@branch")}) OR (LOWER(scope)='cluster' AND ${scopeMatch("scope_id", "@cluster")})
          OR (LOWER(scope)='terminal' AND ${scopeMatch("scope_id", "@terminal")}));
      SELECT id,promo_type,is_active,start_date,end_date,foc_product_id,code_cluster_id,discount_percent,min_spend
        FROM dbo.promotions WITH(HOLDLOCK) WHERE is_active=1 AND deleted_at IS NULL AND
        (promo_type='foc' OR (promo_type='item_sale' AND foc_product_id IN(SELECT TRY_CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids))));
      SELECT TOP (1) time_zone,integration_settings,enable_tax,tax_mode,tax_percentage FROM dbo.pos_settings WITH(HOLDLOCK) ORDER BY id;
      SELECT [key],value FROM dbo.settings_scoped WITH(HOLDLOCK) WHERE scope=N'GLOBAL' AND scope_id=N''
        AND [key] IN(N'pos_field:enable_tax',N'pos_field:tax_mode',N'pos_field:tax_percentage',N'pos_field:integration_settings');
      SELECT scope,section,patch FROM dbo.settings_overrides WITH(HOLDLOCK) WHERE section IN(N'tax',N'rounding')
        AND ((scope=N'CLUSTER' AND ${scopeMatch("scope_id", "@settingsCluster")}) OR (scope=N'BRANCH' AND ${scopeMatch("scope_id", "@branch")}));
      SELECT section,locked FROM dbo.settings_locks WITH(HOLDLOCK) WHERE section IN(N'tax',N'rounding');`);
  const [products, prices, promotions, settings, fields, overrides, locks] = data.recordsets;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: settings[0]?.time_zone || undefined,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return {
    campaigns,
    products,
    prices,
    cluster,
    day,
    settings: settings[0] ?? {},
    settingFields: fields.map((row) => toRendererRow(scopedSettingsTable, row)),
    settingOverrides: overrides,
    settingLocks: locks,
    promotions: promotions.map((p) => ({
      ...p,
      start_date: dateOnly(p.start_date),
      end_date: dateOnly(p.end_date),
    })),
  };
}

function createClearanceCheckout({ manager, store, captureScope, verifyHosted, now = Date.now }) {
  return async function verify(transaction, ops, aggregate) {
    if (!saleWrites(ops)) return null;
    const items = newRows(ops, "sale_items");
    const context = await pricingContext(
      manager.sql(),
      transaction,
      aggregate.branchId,
      aggregate.terminalId,
      items,
      store.operations.tables.get("settings_scoped"),
    );
    if (!context) {
      if (aggregate.clearanceChoices?.length || aggregate.clearancePermit)
        deny("The clearance campaign changed. Review the bill before charging.");
      return null;
    }
    const sales = newRows(ops, "sales");
    if (
      sales.length !== 1 ||
      !items.length ||
      ops.some((op) => op.table === "sale_items" && !["insert", "upsert"].includes(op.kind))
    )
      deny("Save this clearance item with its complete checkout.");
    const sale = sales[0];
    if (aggregate.bookingHandover) {
      const booking = aggregate.bookingHandover.booking;
      const record = (
        await new (manager.sql().Request)(transaction)
          .input("id", booking.match.id)
          .input("branch", aggregate.branchId)
          .query(
            "SELECT lines,subtotal,discount,tax,total FROM dbo.bookings WITH(UPDLOCK,HOLDLOCK) WHERE id=@id AND store_id=@branch",
          )
      ).recordset[0];
      const lines = JSON.parse(record?.lines ?? "null");
      const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
      if (
        !Array.isArray(lines) ||
        items.length !== lines.length ||
        Number(record.subtotal) !== Number(sale.subtotal_amount) ||
        Number(record.discount) !== Number(sale.discount_amount) ||
        Number(record.tax) !== Number(sale.tax_amount) ||
        Number(record.total) !== Number(sale.total_amount) ||
        items.some((item, index) => {
          const l = lines[index];
          return (
            !same(item.product_id, l.productId) ||
            String(item.variant_code ?? "") !== String(l.variantCode ?? "") ||
            Number(item.quantity) !== l.qty ||
            Number(item.unit_price) !== l.price ||
            Number(item.discount_percent ?? 0) !==
              (l.discountType === "percent" ? (l.discount ?? 0) : 0) ||
            Number(item.discount_amount ?? 0) !==
              (l.discountType === "percent" ? 0 : (l.discount ?? 0)) ||
            Number(item.coupon_discount ?? 0) !== (l.couponDiscount ?? 0) ||
            String(item.coupon_code ?? "") !== String(l.couponCode ?? "") ||
            (item.branch_id && recordId(item.branch_id) !== recordId(sale.store_id)) ||
            !same(item.sale_id, sale.id)
          );
        })
      )
        deny("The clearance items must match the original booking.");
      return null;
    }
    const scope = captureScope();
    scope.assertCurrent();
    if (
      recordId(scope.branchId) !== recordId(aggregate.branchId) ||
      recordId(sale.store_id) !== recordId(scope.branchId) ||
      scope.terminalId !== aggregate.terminalId
    )
      deny("The clearance branch or terminal changed.");
    const permit = aggregate.clearancePermit;
    const choices = aggregate.clearanceChoices ?? [];
    const { assessClearanceSale } = await import("./shared/clearance-sale-policy.mjs");
    const { clearanceMaterial } = await import("./shared/clearance-receipt.mjs");
    let review;
    try {
      review = assessClearanceSale(sale, items, context, choices, now());
    } catch (error) {
      deny(error.message);
    }
    let expiry = Infinity;
    if (review.required) {
      if (
        !permit ||
        permit.payload?.discount_scope !== "clearance" ||
        !Number.isFinite(permit.amount) ||
        permit.amount < review.required
      )
        deny("Manager approval is required for this clearance bill.");
      const digest = createHash("sha256")
        .update(clearanceMaterial(review.bill, review.terms))
        .digest("hex");
      if (permit.auditId) {
        const saved = await store.readPrior(permit.auditId, transaction);
        const row = saved?.row,
          detail = row?.detail;
        expiry = Date.parse(row?.created_at) + 300000;
        if (
          !saved ||
          row.action_key !== "discount_over_limit" ||
          row.outcome !== "approved" ||
          row.store_id !== scope.branchId ||
          row.terminal_id !== scope.terminalId ||
          row.authorized_by !== sale.authorized_by ||
          saved.requesterId !== scope.requesterId ||
          saved.requester !== scope.requester ||
          detail.clearance_digest !== digest ||
          detail.requested_amount !== permit.amount ||
          expiry <= now()
        )
          deny("The local manager approval does not match this bill.");
        const policy = await store.readPolicy(scope, saved.authorizer, transaction);
        const policyHash = await validatePolicy(
          policy,
          {
            actionKey: row.action_key,
            branchId: scope.branchId,
            requestedAmount: permit.amount,
            reason: detail.reason,
          },
          { id: saved.authorizer, username: row.authorized_by },
          scope,
          detail.credential_method,
        );
        if (policyHash !== saved.policyHash) deny("The manager's approval authority changed.");
      } else {
        const grant = await verifyHosted(scope, permit);
        expiry = grant?.exp;
        if (
          grant?.action !== "discount_over_limit" ||
          !grant.approvedBy ||
          grant.approvedBy !== sale.authorized_by ||
          (grant.requestId ?? null) !== (sale.authorization_request_id ?? null) ||
          grant.storeId !== scope.branchId ||
          grant.clearanceProof?.actor !== scope.requester.toLowerCase() ||
          grant.clearanceProof?.digest !== digest ||
          grant.approvedAmount !== permit.amount ||
          !Number.isFinite(expiry)
        )
          deny("The manager approval does not match this clearance bill.");
      }
    }
    return () => {
      scope.assertCurrent();
      if (expiry <= now()) deny("The clearance approval expired before checkout.");
    };
  };
}
module.exports = { createClearanceCheckout, saleWrites, pricingContext };
