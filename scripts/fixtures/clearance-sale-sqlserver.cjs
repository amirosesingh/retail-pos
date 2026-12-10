const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { AggregateRepository } = require("../../electron/db/repositories/aggregates.cjs");
const { createClearanceCheckout } = require("../../electron/clearance-checkout.cjs");

module.exports = async function run({
  manager,
  registry,
  operations,
  store,
  service,
  captureScope,
  credential,
  branchId,
}) {
  const pool = manager.pool,
    product = randomUUID(),
    campaign = randomUUID(),
    revision = randomUUID();
  for (const name of [
    "stores",
    "settings_scoped",
    "products",
    "promotions",
    "pos_settings",
    "sales",
    "sale_items",
    "payment_transactions",
    "item_activity_logs",
    "shifts",
  ]) {
    const t = registry.tables.find((row) => row.sqlServerTable === name);
    const cols = t.columns.map(
      (c) => `[${c.sqlServerColumn}] ${c.sqlServerType} ${c.primaryKey ? "NOT NULL" : "NULL"}`,
    );
    const keys = t.columns.filter((c) => c.primaryKey).map((c) => `[${c.sqlServerColumn}]`);
    await pool
      .request()
      .batch(`CREATE TABLE dbo.[${name}] (${cols.join(",")},PRIMARY KEY (${keys.join(",")}));`);
  }
  const req = pool
    .request()
    .input("branch", branchId)
    .input("product", product)
    .input(
      "value",
      JSON.stringify({
        [campaign]: { active: true, percent: 20, revision, productIds: [product] },
      }),
    );
  await req.query(`INSERT dbo.stores(id,group_id) VALUES(@branch,N'west');
    INSERT dbo.products(id,selling_price,stock_by_store,stock_quantity,owner_store_id) VALUES(@product,100,N'{}',10,@branch);
    INSERT dbo.settings_scoped(scope,scope_id,[key],value) VALUES('CLUSTER','west','clearance_campaigns_up_to_v1',@value);`);
  const verify = createClearanceCheckout({
    manager,
    store,
    captureScope,
    verifyHosted: () => {
      throw Error("Unexpected hosted approval in offline fixture");
    },
  });
  const aggregate = new AggregateRepository(manager, operations);
  function receipt(unit, coupon = 0) {
    const id = randomUUID(),
      bill = "C-" + id,
      total = unit - coupon;
    const row = {
      id,
      bill_number: bill,
      client_transaction_id: id,
      store_id: branchId,
      subtotal_amount: unit,
      discount_amount: coupon,
      tax_amount: 0,
      total_amount: total,
      rounding_adjustment: 0,
      paid_amount: total,
      change_amount: 0,
      payment_type: "cash",
      payments: [],
      coupon_code: coupon ? "CLEAR" : null,
    };
    const item = {
      id: randomUUID(),
      sale_id: id,
      branch_id: branchId,
      product_id: product,
      quantity: 1,
      unit_price: unit,
      coupon_discount: 0,
      discount_percent: 0,
      discount_amount: 0,
      is_foc: false,
    };
    return {
      kind: "sale",
      operationId: id,
      branchId,
      terminalId: "terminal-a",
      verifyClearanceCheckout: verify,
      operations: [
        { kind: "upsert", table: "sales", rows: [row] },
        { kind: "upsert", table: "sale_items", rows: [item] },
        {
          kind: "upsert",
          table: "payment_transactions",
          rows: [
            {
              id: randomUUID(),
              sale_id: id,
              store_id: branchId,
              amount: total,
              method: "cash",
              kind: "payment",
            },
          ],
        },
      ],
    };
  }
  const counts = async () =>
    Object.values(
      (
        await pool
          .request()
          .query(
            "SELECT (SELECT COUNT(*) FROM dbo.sales) sales,(SELECT COUNT(*) FROM dbo.sale_items) items,(SELECT COUNT(*) FROM dbo.payment_transactions) payments,(SELECT COUNT(*) FROM dbo.local_operation_receipts WHERE operation_type='sale') receipts;",
          )
      ).recordset[0],
    );
  assert((await aggregate.commit("sale", receipt(90))).ok);
  assert((await aggregate.commit("sale", receipt(80))).ok);
  const above = receipt(80, 1),
    sale = above.operations[0].rows[0];
  above.operations.push(
    {
      kind: "update",
      table: "products",
      match: { id: product },
      requireMatch: true,
      values: { stock_quantity: 9, stock_by_store: { [branchId]: 9 } },
    },
    {
      kind: "upsert",
      table: "item_activity_logs",
      rows: [
        {
          id: randomUUID(),
          store_id: branchId,
          product_id: product,
          activity_type: "sale",
          quantity_delta: -1,
          reference: sale.bill_number,
          unit_cost: 0,
          created_at: new Date().toISOString(),
        },
      ],
    },
  );
  const stock = async () =>
    Number(
      (
        await pool
          .request()
          .input("product", product)
          .query("SELECT stock_quantity FROM dbo.products WHERE id=@product")
      ).recordset[0].stock_quantity,
    );

  await assert.rejects(aggregate.commit("sale", above), { code: "ECLEARANCE_APPROVAL" });
  assert.deepEqual(await counts(), [2, 2, 2, 2]);
  assert.equal(await stock(), 10);
  const terms = [{ index: 0, sku: product, base: 100, limit: 20, campaign, revision }];
  const payload = {
    bill_no: sale.bill_number,
    discount_scope: "clearance",
    coupon_code: "CLEAR",
    clearance_terms: JSON.stringify(terms),
  };
  const snapshot = {
    billNo: sale.bill_number,
    ticketId: sale.bill_number,
    storeId: branchId,
    terminalId: "terminal-a",
    cashier: "fixture-cashier",
    lines: [
      {
        sku: product,
        qty: 1,
        unitPrice: 80,
        discount: 0,
        discountType: "amount",
        couponDiscount: 0,
        lineTotal: 80,
      },
    ],
    subtotal: 80,
    discount: 1,
    tax: 0,
    serviceCharge: 0,
    total: 79,
    cartDiscount: 0,
    cartDiscountType: "amount",
    promoDiscount: 1,
  };
  const approval = await service.authorize({
    requestId: randomUUID(),
    actionKey: "discount_over_limit",
    registeredTerminalId: "terminal-a",
    branchId,
    username: "fixture-manager",
    credential,
    reason: "Synthetic clearance approval",
    requestedAmount: 21,
    snapshot,
    payload,
  });
  assert(approval.ok);
  sale.authorized_by = approval.authorizer.id;
  above.clearancePermit = {
    auditId: approval.auditId,
    payload,
    amount: 21,
    snapshotHash: "fixture",
  };
  const changed = receipt(79);
  changed.clearancePermit = above.clearancePermit;
  await assert.rejects(aggregate.commit("sale", changed), { code: "ECLEARANCE_APPROVAL" });
  assert((await aggregate.commit("sale", above)).ok);
  assert.equal(await stock(), 9);
  delete above.clearancePermit;
  assert((await aggregate.commit("sale", above)).replayed);
  assert.equal(await stock(), 9);
  assert.deepEqual(await counts(), [3, 3, 3, 3]);
  await pool
    .request()
    .input(
      "campaign",
      JSON.stringify({
        [campaign]: { active: true, percent: 20, revision, productIds: [product] },
      }),
    )
    .query(
      "UPDATE dbo.settings_scoped SET [key]='clearance_campaigns_v1', value=@campaign WHERE scope='CLUSTER' AND scope_id='west';",
    );
  await assert.rejects(
    aggregate.commit("sale", receipt(90)),
    /fixed clearance price|review|commit/i,
  );
  assert.deepEqual(await counts(), [3, 3, 3, 3]);
  assert((await aggregate.commit("sale", receipt(80))).ok);
  await pool
    .request()
    .input("product", product)
    .query("UPDATE dbo.products SET selling_price=0.05 WHERE id=@product;");
  await pool
    .request()
    .input(
      "rounding",
      JSON.stringify({
        rounding: { enabled: true, unit: 0.1, direction: "down", appliesTo: "cash" },
      }),
    )
    .query(
      "INSERT dbo.pos_settings(id,time_zone,integration_settings,enable_tax) VALUES(1,'Asia/Brunei',@rounding,0);",
    );
  const small = receipt(0.04);
  Object.assign(small.operations[0].rows[0], {
    total_amount: 0,
    paid_amount: 0,
    rounding_adjustment: -0.04,
  });
  small.operations = small.operations.filter((op) => op.table !== "payment_transactions");
  assert((await aggregate.commit("sale", small)).ok);
  assert.deepEqual(await counts(), [5, 5, 4, 5]);
  console.log("PASS native fixed price and automatic cash rounding to zero");
  console.log(
    "PASS native SQL sale transaction: below and at limit, coupon above limit refused atomically, manager PIN accepted for exact bill, changed bill refused, retry without duplicate payment",
  );
};
