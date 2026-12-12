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
    "settings_overrides",
    "settings_locks",
    "bookings",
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
  await pool.request().input("branch", branchId)
    .query(`INSERT dbo.pos_settings(id,time_zone,integration_settings,enable_tax) VALUES(1,'Asia/Brunei',N'{}',0);
      INSERT dbo.settings_scoped(scope,scope_id,[key],value) VALUES
        (N'GLOBAL',N'',N'pos_field:integration_settings',N'{"rounding":{"enabled":false,"unit":0.1,"appliesTo":"cash"}}');
      INSERT dbo.settings_overrides(scope,scope_id,section,patch) VALUES
        (N'CLUSTER',N'west',N'rounding',N'{"integrations":{"rounding":{"direction":"down"}}}'),
        (N'BRANCH',@branch,N'rounding',N'{"integrations":{"rounding":{"enabled":true}}}'),
        (N'TERMINAL',N'terminal-a',N'rounding',N'{"integrations":{"rounding":{"enabled":false}}}'),
        (N'BRANCH',N'unrelated',N'rounding',N'{"integrations":{"rounding":{"enabled":false}}}');`);
  const small = receipt(0.04);
  Object.assign(small.operations[0].rows[0], {
    total_amount: 0,
    paid_amount: 0,
    rounding_adjustment: -0.04,
  });
  small.operations = small.operations.filter((op) => op.table !== "payment_transactions");
  assert((await aggregate.commit("sale", small)).ok);
  assert.deepEqual(await counts(), [5, 5, 4, 5]);
  console.log(
    "PASS native fixed price and branch cash rounding to zero, inheriting the cluster direction and global unit",
  );

  await pool.request().input("product", product).input("branch", branchId).query(`
    UPDATE dbo.products SET selling_price=100 WHERE id=@product;
    INSERT dbo.settings_scoped(scope,scope_id,[key],value) VALUES
      (N'GLOBAL',N'',N'pos_field:enable_tax',N'true'),(N'GLOBAL',N'',N'pos_field:tax_percentage',N'5');
    INSERT dbo.settings_overrides(scope,scope_id,section,patch) VALUES
      (N'CLUSTER',N'west',N'tax',N'{"tax":{"rate":10,"mode":"inclusive"}}'),
      (N'BRANCH',@branch,N'tax',N'{"tax":{"rate":15}}');`);
  const taxed = receipt(80);
  Object.assign(taxed.operations[0].rows[0], { tax_amount: 10.43 });
  assert((await aggregate.commit("sale", taxed)).ok);
  await pool
    .request()
    .query("INSERT dbo.settings_locks(section,locked) VALUES(N'tax',1),(N'rounding',1);");
  const locked = receipt(80);
  Object.assign(locked.operations[0].rows[0], { tax_amount: 4, total_amount: 84, paid_amount: 84 });
  locked.operations[2].rows[0].amount = 84;
  assert((await aggregate.commit("sale", locked)).ok);
  assert.deepEqual(await counts(), [7, 7, 6, 7]);
  console.log(
    "PASS native branch tax inherits the cluster mode and the global section lock restores the global field values",
  );

  const booked = receipt(80);
  const bookedSale = booked.operations[0].rows[0],
    bookedItem = booked.operations[1].rows[0];
  bookedItem.coupon_code = "ITEM-CODE";
  bookedItem.coupon_discount = 1;
  bookedSale.discount_amount = 1;
  bookedSale.total_amount = 79;
  const bookingId = randomUUID();
  await pool
    .request()
    .input("id", bookingId)
    .input("branch", branchId)
    .input(
      "lines",
      JSON.stringify([
        {
          productId: product,
          price: 80,
          qty: 1,
          discount: 0,
          couponCode: "ITEM-CODE",
          couponDiscount: 1,
        },
      ]),
    )
    .query(
      "INSERT dbo.bookings(id,store_id,lines,subtotal,discount,tax,total) VALUES(@id,@branch,@lines,80,1,0,79)",
    );
  const bookingScope = { ...booked, bookingHandover: { booking: { match: { id: bookingId } } } };
  const transaction = new (manager.sql().Transaction)(pool);
  await transaction.begin(manager.sql().ISOLATION_LEVEL.SERIALIZABLE);
  try {
    assert.equal(await verify(transaction, booked.operations, bookingScope), null);
    bookedItem.coupon_code = "OTHER-CODE";
    await assert.rejects(verify(transaction, booked.operations, bookingScope), {
      code: "ECLEARANCE_APPROVAL",
    });
    bookedItem.coupon_code = "ITEM-CODE";
    bookedItem.branch_id = "unrelated";
    await assert.rejects(verify(transaction, booked.operations, bookingScope), {
      code: "ECLEARANCE_APPROVAL",
    });
  } finally {
    await transaction.rollback();
  }
  const mug = randomUUID();
  const newRule = {
    [campaign]: {
      active: true,
      percent: 10,
      revision,
      productIds: [product, mug],
      itemLimits: { [product]: 30, [mug]: 50 },
    },
  };
  await pool
    .request()
    .input("mug", mug)
    .input("branch", branchId)
    .input("limits", JSON.stringify(newRule))
    .query(
      "INSERT dbo.products(id,selling_price,stock_by_store,stock_quantity,owner_store_id) VALUES(@mug,100,N'{}',10,@branch); UPDATE dbo.settings_scoped SET [key]='clearance_campaigns_item_limits_v1',value=@limits WHERE [key]='clearance_campaigns_v1'; DELETE FROM dbo.settings_scoped WHERE [key] LIKE 'pos_field:%'; DELETE FROM dbo.settings_overrides; UPDATE dbo.pos_settings SET enable_tax=0,integration_settings=N'{}';",
    );
  await pool
    .request()
    .input("p", product)
    .query("UPDATE dbo.products SET selling_price=100 WHERE id=@p");
  function cappedReceipt(unit, id) {
    const op = receipt(unit);
    op.operations.find((o) => o.table === "sale_items").rows[0].product_id = id;
    return op;
  }
  for (const [id, allowed] of [
    [product, 70],
    [mug, 50],
  ]) {
    assert((await aggregate.commit("sale", cappedReceipt(allowed, id))).ok);
    await assert.rejects(aggregate.commit("sale", cappedReceipt(allowed - 1, id)), {
      code: "ECLEARANCE_APPROVAL",
    });
  }
  console.log("PASS native checkout enforces individual 30 and 50 percent limits");
  console.log("PASS original booking coupon accepted and changed coupon or branch refused");
  console.log(
    "PASS native SQL sale transaction: below and at limit, coupon above limit refused atomically, manager PIN accepted for exact bill, changed bill refused, retry without duplicate payment",
  );
};
