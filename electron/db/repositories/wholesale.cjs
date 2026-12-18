"use strict";
// Main-only storage. Admission, signature and receipt verification are required
// capabilities supplied by Main. No renderer-supplied identity or SQL context.
const { createHash, randomUUID } = require("node:crypto");
const digest = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const uuid = (value) =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const normalize = (value) =>
  Array.isArray(value)
    ? value.map(normalize)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, normalize(value[k])]),
        )
      : value;
const canonical = (value) => JSON.stringify(normalize(value));
const ensure = (condition, code = "EWHOLESALE_PROOF") => {
  if (!condition)
    throw Object.assign(new Error("The verified wholesale reservation or receipt is required."), { code });
};
const bounded = (n, max) => Number.isSafeInteger(n) && n >= 1 && n <= max;
function validateGrant(grant, scope) {
  ensure(
    uuid(grant.id) &&
      grant.origin.id === scope.branchId &&
      grant.terminal === scope.terminalId &&
      grant.installation === scope.installation &&
      grant.actor === scope.actor &&
      /^[a-f0-9]{64}$/.test(grant.registration) &&
      [grant.actor, grant.terminal, grant.installation].every(uuid),
    "EWHOLESALE_SCOPE",
  );
  ensure(
    Array.isArray(grant.numbers) &&
      bounded(grant.numbers.length, 100) &&
      new Set(grant.numbers).size === grant.numbers.length &&
      grant.numbers.every((n) => typeof n === "string" && /^[1-9][0-9]{0,17}$/.test(n)),
  );
  ensure(
    Array.isArray(grant.items) &&
      bounded(grant.items.length, 500) &&
      new Set(grant.items.map((item) => item.id)).size === grant.items.length &&
      grant.items.every(
        (item) =>
          uuid(item.id) &&
          bounded(item.quantity, 999999) &&
          Number.isSafeInteger(item.retail) &&
          item.retail >= 0 &&
          item.retail <= 999999999999,
      ),
  );
}
function calculate(grant, input) {
  ensure(
    input.action === "issue" &&
      input.source === grant.origin.id &&
      input.mode === "wholesale" &&
      !input.shipmentId &&
      uuid(input.operationId) &&
      typeof input.customer === "string" &&
      input.customer.trim() &&
      input.customer.length <= 180 &&
      typeof input.address === "string" &&
      input.address.length <= 500 &&
      typeof input.description === "string" &&
      input.description.length <= 500 &&
      Object.keys(input).every((key) =>
        [
          "action",
          "source",
          "mode",
          "operationId",
          "customer",
          "address",
          "description",
          "entries",
          "payment",
        ].includes(key),
      ),
  );
  ensure(
    Array.isArray(input.entries) &&
      bounded(input.entries.length, 500) &&
      new Set(input.entries.map((e) => e.productId)).size === input.entries.length,
  );
  let total = 0;
  const lines = input.entries.map((line) => {
    const product = grant.items.find((item) => item.id === line.productId);
    ensure(
      product &&
        line.retail === product.retail &&
        bounded(line.quantity, product.quantity) &&
        typeof line.value === "string" &&
        /^\d{1,10}(\.\d{1,2})?$/.test(line.value) &&
        ["discount", "price"].includes(line.method) &&
        Object.keys(line).length === 5,
    );
    const [whole, fraction = ""] = line.value.split(".");
    const rate = BigInt(whole + fraction.padEnd(2, "0"));
    ensure(line.method === "price" || rate <= 10000n);
    const unit = Number(
      line.method === "price" ? rate : (BigInt(product.retail) * (10000n - rate) + 5000n) / 10000n,
    );
    const amount = unit * line.quantity;
    total += amount;
    ensure(Number.isSafeInteger(total) && total <= 999999999999);
    const snapshot = { ...product };
    delete snapshot.quantity;
    return { ...line, product: snapshot, unit, amount, movementId: randomUUID() };
  });
  const payment = input.payment;
  if (payment !== undefined) {
    ensure(
      payment &&
        bounded(payment.amount, total) &&
        ["bank", "card", "cash"].includes(payment.method) &&
        typeof payment.reference === "string" &&
        payment.reference.length <= 120 &&
        (payment.method === "cash" || payment.reference.trim().length > 0) &&
        Object.keys(payment).every((key) =>
          ["method", "amount", "reference", "accountId", "cardType"].includes(key),
        ),
    );
    if (payment.method === "card") {
      const machine = grant.machines.find((m) => m.id === payment.accountId);
      ensure(
        machine &&
          (machine.acceptedCards.length
            ? machine.acceptedCards.includes(payment.cardType)
            : !payment.cardType),
      );
    } else ensure(!payment.accountId && !payment.cardType);
  }
  return { lines, total };
}

class WholesaleRepository {
  constructor(manager, authority, stockHistory) {
    this.manager = manager;
    this.authority = authority;
    this.stockHistory = stockHistory;
  }
  async transact(purpose, callback) {
    const sql = this.manager.sql(),
      pool = this.manager.pool;
    const scope = await this.authority.prepare(purpose);
    const tx = new sql.Transaction(pool);
    const request = () => new sql.Request(tx);
    const assertCurrent = () => {
      ensure(
        pool === this.manager.pool &&
          scope.registered === true &&
          scope.role === "admin" &&
          scope.purpose === purpose &&
          scope.branchId &&
          scope.actor,
        "EWHOLESALE_SCOPE",
      );
      scope.assertCurrent();
    };
    assertCurrent();
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const staff = (
        await request().input("actor", sql.UniqueIdentifier, scope.actor)
          .query(`SELECT full_name,store_id,role,role_slug FROM dbo.app_users WITH(HOLDLOCK)
          WHERE id=@actor AND is_active=1`)
      ).recordset[0];
      ensure(
        staff &&
          (staff.role === "admin" || staff.role_slug === "admin") &&
          (!staff.store_id || staff.store_id === scope.branchId),
        "EWHOLESALE_SCOPE",
      );
      const result = await callback({ request, tx, scope, sql, staff, assertCurrent });
      assertCurrent();
      await tx.commit();
      return result;
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  }
  async plan(action, { id, items, stock, own = true } = {}) {
    return this.transact("reservation", async ({ request, scope, sql }) => {
      const bound = () =>
        request()
          .input("branch", scope.branchId)
          .input("terminal", sql.UniqueIdentifier, scope.terminalId)
          .input("actor", sql.UniqueIdentifier, scope.actor)
          .input("installation", sql.UniqueIdentifier, scope.installation);
      const filter =
        "branch_id=@branch AND terminal_id=@terminal AND installation=@installation AND (own_plan=0 OR actor_id=@actor)";
      if (action === "list") {
        const rows = (
          await bound().query(
            "SELECT TOP(501) * FROM dbo.wholesale_plans WHERE " +
              filter +
              " AND phase<>'closed' ORDER BY grant_id",
          )
        ).recordset;
        ensure(rows.length <= 500);
        return rows.map((row) => ({
          id: String(row.grant_id).toLowerCase(),
          items: JSON.parse(row.lines),
          own: !!row.own_plan,
          phase: row.phase,
        }));
      }
      ensure(uuid(id));
      const byId = () => bound().input("id", sql.UniqueIdentifier, id);
      const prior = (
        await byId().query(
          "SELECT * FROM dbo.wholesale_plans WITH(UPDLOCK,HOLDLOCK) WHERE grant_id=@id AND " + filter,
        )
      ).recordset[0];
      if (action === "intent" || action === "protected") {
        ensure(
          Array.isArray(items) &&
            bounded(items.length, 100) &&
            new Set(items.map((i) => i.productId)).size === items.length &&
            items.every(
              (i) => uuid(i.productId) && bounded(i.quantity, 100) && Object.keys(i).length === 2,
            ) &&
            bounded(
              items.reduce((sum, i) => sum + i.quantity, 0),
              100,
            ),
        );
        if (prior) {
          ensure(
            prior.lines === canonical(items) &&
              Boolean(prior.own_plan) === own &&
              ["intent", "protected", "granted"].includes(prior.phase),
            "EIDEMPOTENCY",
          );
          if (action === "protected" && prior.phase === "intent")
            await byId().query("UPDATE dbo.wholesale_plans SET phase='protected' WHERE grant_id=@id");
        } else {
          await byId()
            .input("lines", sql.NVarChar(sql.MAX), canonical(items))
            .input("own", sql.Bit, own)
            .input("phase", action)
            .query(`INSERT dbo.wholesale_plans(grant_id,branch_id,terminal_id,installation,actor_id,own_plan,lines,phase)
              VALUES(@id,@branch,@terminal,@installation,@actor,@own,@lines,@phase)`);
        }
        if (action === "protected") {
          const check = await byId()
            .query(`SELECT TOP(1) 1 AS fail FROM dbo.wholesale_free f WITH(UPDLOCK,HOLDLOCK)
              JOIN dbo.wholesale_plans p WITH(HOLDLOCK) ON f.branch_id=p.branch_id
              CROSS APPLY OPENJSON(p.lines) WITH(productId uniqueidentifier) l
              WHERE p.grant_id=@id AND f.product_id=l.productId AND (f.free_units<0 OR f.free_units IS NULL)
            UNION ALL SELECT TOP(1) 1 FROM dbo.sync_change_journal WITH(HOLDLOCK) WHERE acknowledged_at IS NULL`);
          ensure(!check.recordset.length, "EWHOLESALE_UPLOAD");
        }
        return;
      }
      ensure(prior);
      if (action === "returning") {
        ensure(prior.own_plan && prior.phase !== "closed");
        const docs = (
          await byId().query(
            "SELECT operation_id,accepted_json,signed_json FROM dbo.wholesale_documents WITH(UPDLOCK,HOLDLOCK) WHERE grant_id=@id",
          )
        ).recordset;
        const accepted = [];
        for (const row of docs) {
          ensure(row.accepted_json, "EWHOLESALE_PENDING");
          const wire = JSON.parse(row.signed_json),
            { paper, frozen } = scope.verifyIssue(wire);
          const receipt = scope.verifyAcceptance(JSON.parse(row.accepted_json), wire);
          ensure(
            receipt.id === paper.id &&
              frozen.grantId === id &&
              paper.id === String(row.operation_id).toLowerCase(),
          );
          accepted.push(paper.id);
        }
        await byId().query("UPDATE dbo.wholesale_plans SET phase='returning' WHERE grant_id=@id");
        return accepted.sort();
      }
      ensure(
        action === "closed" && (!prior.own_plan || prior.phase === "returning" || prior.phase === "closed"),
      );
      if (!prior.own_plan) {
        const lines=JSON.parse(prior.lines);
        ensure(stock && lines.every(line=>Number.isSafeInteger(stock[line.productId])));
        const actual=(await byId().query(`SELECT p.id,p.stock_by_store FROM dbo.wholesale_plans g
          CROSS APPLY OPENJSON(g.lines) WITH(productId uniqueidentifier) l
          JOIN dbo.products p WITH(UPDLOCK,HOLDLOCK) ON p.id=l.productId WHERE grant_id=@id`)).recordset;
        if(actual.length!==lines.length || !actual.every(row=>
          JSON.parse(row.stock_by_store)[scope.branchId]===stock[String(row.id).toLowerCase()])) {
          await byId().query("UPDATE dbo.wholesale_plans SET phase='checking' WHERE grant_id=@id");
          return;
        }
      }
      await byId().query(`UPDATE dbo.wholesale_grants SET closed=1 WHERE grant_id=@id;
        UPDATE dbo.wholesale_plans SET phase='closed' WHERE grant_id=@id;`);
    });
  }
  async receive(grantEnvelope) {
    return this.transact("receive", async ({ request, scope, sql }) => {
      const grant = await scope.verifyGrant(grantEnvelope);
      validateGrant(grant, scope);
      const data = canonical(grant),
        hash = digest(data);
      const previous = (
        await request()
          .input("id", sql.UniqueIdentifier, grant.id)
          .query("SELECT grant_digest FROM dbo.wholesale_grants WITH(UPDLOCK,HOLDLOCK) WHERE grant_id=@id")
      ).recordset[0];
      if (previous) {
        ensure(previous.grant_digest === hash, "EIDEMPOTENCY");
        return false;
      }
      const change = await request()
        .input("id", sql.UniqueIdentifier, grant.id)
        .input("actor", sql.UniqueIdentifier, scope.actor)
        .input("installation", sql.UniqueIdentifier, scope.installation)
        .input("branch", scope.branchId)
        .input("terminal", sql.UniqueIdentifier, scope.terminalId)
        .query(
          "UPDATE dbo.wholesale_plans SET phase='granted' WHERE grant_id=@id AND phase='protected' AND own_plan=1 AND actor_id=@actor AND terminal_id=@terminal AND installation=@installation AND branch_id=@branch",
        );
      ensure(change.rowsAffected[0] === 1);
      await request()
        .input("id", sql.UniqueIdentifier, grant.id)
        .input("terminal", sql.UniqueIdentifier, grant.terminal)
        .input("actor", sql.UniqueIdentifier, grant.actor)
        .input("install", sql.UniqueIdentifier, grant.installation)
        .input("branch", scope.branchId)
        .input("payload", sql.NVarChar(sql.MAX), canonical(grantEnvelope))
        .input("hash", hash)
        .query(`INSERT dbo.wholesale_grants(grant_id,branch_id,terminal_id,installation,actor_id,grant_json,grant_digest)
          VALUES(@id,@branch,@terminal,@install,@actor,@payload,@hash)`);
      for (const item of grant.items)
        await request()
          .input("id", sql.UniqueIdentifier, grant.id)
          .input("item", sql.UniqueIdentifier, item.id)
          .input("quantity", sql.Int, item.quantity)
          .query("INSERT dbo.wholesale_units(grant_id,product_id,units) VALUES(@id,@item,@quantity)");
      return true;
    });
  }
  async read() {
    return this.transact("read", async ({ scope, request, sql }) => {
      const result = await request()
        .input("branch", scope.branchId)
        .input("terminal", sql.UniqueIdentifier, scope.terminalId)
        .input("actor", sql.UniqueIdentifier, scope.actor)
        .input("installation", sql.UniqueIdentifier, scope.installation)
        .query(`SELECT TOP(50) g.grant_id,g.grant_json,g.grant_digest,
            (SELECT u.product_id,u.units FROM dbo.wholesale_units u WHERE u.grant_id=g.grant_id FOR JSON PATH) as balances,
            (SELECT COUNT(*) FROM dbo.wholesale_documents d WHERE d.grant_id=g.grant_id) AS spent
          FROM dbo.wholesale_grants g WHERE g.branch_id=@branch AND g.terminal_id=@terminal AND g.actor_id=@actor
            AND g.installation=@installation AND g.closed=0
            AND EXISTS(SELECT 1 FROM dbo.wholesale_units u WHERE u.grant_id=g.grant_id AND u.units>0)
          ORDER BY g.grant_id;
          SELECT TOP(50) d.signed_json,d.accepted_json FROM dbo.wholesale_documents d JOIN dbo.wholesale_grants g
            ON g.grant_id=d.grant_id WHERE g.branch_id=@branch AND g.terminal_id=@terminal AND g.actor_id=@actor
            AND g.installation=@installation ORDER BY d.document_no DESC;`);
      const grants = [],
        documents = [];
      for (const row of result.recordsets[0]) {
        const grant = await scope.verifyGrant(JSON.parse(row.grant_json));
        validateGrant(grant, scope);
        ensure(
          digest(canonical(grant)) === row.grant_digest && grant.id === String(row.grant_id).toLowerCase(),
        );
        const balances = new Map(
          JSON.parse(row.balances).map((item) => [item.product_id.toLowerCase(), item.units]),
        );
        grants.push({
          id: grant.id,
          origin: grant.origin,
          machines: grant.machines,
          numbers: grant.numbers.length - row.spent,
          products: grant.items
            .map(({ quantity, ...p }) => ({ ...p, available: balances.get(p.id) }))
            .filter((p) => p.available > 0),
        });
      }
      for (const row of result.recordsets[1]) {
        const wire = JSON.parse(row.signed_json);
        const { paper } = await scope.verifyIssue(wire);
        if (row.accepted_json) await scope.verifyAcceptance(JSON.parse(row.accepted_json), wire);
        documents.push({ paper, pending: !row.accepted_json });
      }
      return { grants, documents };
    });
  }
  async issue(grantId, command) {
    const input = JSON.parse(canonical(command));
    ensure(uuid(grantId) && uuid(input.operationId));
    const hash = digest(canonical([grantId, input]));
    return this.transact("issue", async ({ scope, request, sql, tx, staff, assertCurrent }) => {
      const op = input.operationId;
      const byId = () =>
        request().input("op", sql.UniqueIdentifier, op).input("id", sql.UniqueIdentifier, grantId);
      const row = (
        await byId().query("SELECT * FROM dbo.wholesale_grants WITH(UPDLOCK,HOLDLOCK) WHERE grant_id=@id")
      ).recordset[0];
      ensure(row);
      const grant = await scope.verifyGrant(JSON.parse(row.grant_json));
      validateGrant(grant, scope);
      ensure(grant.id === grantId && digest(canonical(grant)) === row.grant_digest);
      const duplicate = (
        await byId().query(
          "SELECT * FROM dbo.wholesale_documents WITH(UPDLOCK,HOLDLOCK) WHERE operation_id=@op",
        )
      ).recordset[0];
      if (duplicate) {
        ensure(duplicate.command_digest === hash, "EIDEMPOTENCY");
        const prior = await scope.verifyIssue(JSON.parse(duplicate.signed_json));
        ensure(prior.frozen.grantId === grantId && canonical(prior.command) === canonical(input));
        return prior.paper;
      }
      const plan = (
        await byId().query("SELECT phase FROM dbo.wholesale_plans WITH(UPDLOCK,HOLDLOCK) WHERE grant_id=@id")
      ).recordset[0];
      ensure(!row.closed && plan?.phase === "granted", "EWHOLESALE_CLOSED");
      const used = (
        await byId().query(
          "SELECT count(*) AS spent FROM dbo.wholesale_documents WITH(UPDLOCK,HOLDLOCK) WHERE grant_id=@id",
        )
      ).recordset[0].spent;
      const number = grant.numbers[Number(used)];
      ensure(number, "EWHOLESALE_NUMBERS");
      const { total, lines } = calculate(grant, input);
      const issuedAt = new Date().toISOString();
      const paper = {
        id: op,
        mode: input.mode,
        reference: "WH-" + number,
        delivery: "DO-" + number,
        origin: grant.origin,
        customer: input.customer,
        address: input.address,
        description: input.description,
        issuedAt,
        operator: staff.full_name,
        lines,
        total,
        collections: input.payment
          ? [{ ...input.payment, id: op, at: issuedAt, operator: staff.full_name }]
          : [],
      };
      const frozen = {
        grantId,
        number,
        issuedAt,
        terminal: scope.terminalId,
        installation: scope.installation,
        registration: grant.registration,
        total,
        movements: Object.fromEntries(lines.map((l) => [l.productId, l.movementId])),
      };
      const evidence = { command: input, frozen, paper };
      const signed = await scope.signIssue(evidence);
      ensure(canonical(await scope.verifyIssue(signed)) === canonical(evidence));
      const ops = lines.map((l) => ({
        table: "products",
        kind: "update",
        match: { id: l.productId },
        values: { stock_by_store: null },
      }));
      ops.push({
        table: "stock_delta_applied",
        kind: "insert",
        rows: lines.map((l) => ({
          movement_id: l.movementId,
          product_id: l.productId,
          store_id: scope.branchId,
          delta: -l.quantity,
        })),
      });
      ops.push({
        table: "item_activity_logs",
        kind: "insert",
        rows: lines.map((l) => ({
          id: l.movementId,
          product_id: l.productId,
          store_id: scope.branchId,
          quantity_delta: -l.quantity,
        })),
      });
      const capture = await this.stockHistory.begin(tx, ops, {
        kind: "stock",
        branchId: scope.branchId,
        terminalId: scope.terminalId,
        actorId: scope.actor,
        operationId: op,
        effectiveAt: issuedAt,
      });
      for (const line of [...lines].sort((a, b) => (a.productId < b.productId ? -1 : 1))) {
        const item = () =>
          byId()
            .input("item", sql.UniqueIdentifier, line.productId)
            .input("quantity", sql.Int, line.quantity)
            .input("branch", scope.branchId)
            .input("move", sql.UniqueIdentifier, line.movementId);
        const change = await item()
          .query(`UPDATE dbo.wholesale_units WITH(UPDLOCK,HOLDLOCK) SET units=units-@quantity
          WHERE grant_id=@id AND product_id=@item AND units>=@quantity`);
        ensure(change.rowsAffected[0] === 1, "EWHOLESALE_UNITS");
        const product = (
          await item().query(`SELECT stock_by_store FROM dbo.products WITH(UPDLOCK,HOLDLOCK)
          WHERE id=@item AND is_archived=0 AND deleted_at IS NULL`)
        ).recordset[0];
        ensure(product, "EWHOLESALE_STOCK");
        const stock = JSON.parse(product.stock_by_store);
        ensure(
          Object.hasOwn(stock, scope.branchId) &&
            Object.values(stock).every(Number.isSafeInteger) &&
            stock[scope.branchId] >= line.quantity,
          "EWHOLESALE_STOCK",
        );
        stock[scope.branchId] -= line.quantity;
        const count = Object.values(stock).reduce((sum, n) => sum + n, 0);
        ensure(Number.isSafeInteger(count));
        await item()
          .input("tag", sql.VarBinary(128), Buffer.from("WHOLESALE1:" + op, "ascii"))
          .input("map", sql.NVarChar(sql.MAX), JSON.stringify(stock))
          .input("count", sql.Int, count)
          .input("staff", staff.full_name)
          .input("ref", paper.reference)
          .input("after", sql.Int, stock[scope.branchId])
          .query(`WITH CHANGE_TRACKING_CONTEXT (@tag) UPDATE dbo.products SET stock_by_store=@map,stock_quantity=@count,
            row_version=ISNULL(row_version,0)+1,updated_at=SYSDATETIMEOFFSET() WHERE id=@item;
          ;WITH CHANGE_TRACKING_CONTEXT (@tag) INSERT dbo.stock_delta_applied(movement_id,product_id,store_id,delta,applied_at)
            VALUES(@move,@item,@branch,-@quantity,SYSDATETIMEOFFSET());
          ;WITH CHANGE_TRACKING_CONTEXT (@tag) INSERT dbo.item_activity_logs(id,product_id,store_id,activity_type,reference,quantity_delta,stock_before,stock_after,
            staff_name,note,created_at,row_version) VALUES(@move,@item,@branch,N'sale',@ref,-@quantity,@after+@quantity,
            @after,@staff,N'Wholesale invoice',SYSDATETIMEOFFSET(),1);`);
      }
      await this.stockHistory.finish(tx, capture);
      assertCurrent();
      await byId()
        .input("number", number)
        .input("payload", sql.NVarChar(sql.MAX), canonical(signed))
        .input("hash", hash)
        .input("branch", scope.branchId)
        .input("entity", JSON.stringify({ id: op })).query(`
          INSERT dbo.wholesale_documents(operation_id,grant_id,document_no,command_digest,signed_json)
            VALUES(@op,@id,CONVERT(bigint,@number),@hash,@payload);
          INSERT dbo.local_operation_receipts(operation_id,operation_type,entity_id,note)
            VALUES(@op,N'wholesale_issue',@entity,@hash);
          INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id)
            VALUES(N'wholesale_documents',@entity,N'insert',@branch,1,@op);`);
      return paper;
    });
  }
  async push(aggregate, branch, terminal, submit) {
    const id = String(aggregate.aggregateId).toLowerCase();
    ensure(
      aggregate.operationType === "wholesale_issue" &&
        aggregate.changes.length === 1 &&
        aggregate.changes[0].entity_type === "wholesale_documents" &&
        aggregate.changes[0].key.id === id,
    );
    const envelope = await this.evidence(id);
    if (envelope === null) return true;
    const scope = await this.authority.prepare("replay");
    const evidence = await scope.verifyIssue(envelope);
    scope.assertCurrent();
    ensure(
      evidence.command.source === branch &&
        scope.branchId === branch &&
        evidence.frozen.terminal === terminal &&
        scope.terminalId === terminal &&
        scope.actor &&
        scope.registered &&
        scope.installation === evidence.frozen.installation,
    );
    const receipt = await submit(envelope);
    scope.assertCurrent();
    ensure(receipt);
    return (await this.evidence(id, receipt)) === null;
  }
  async evidence(operationId, acceptance) {
    ensure(uuid(operationId));
    return this.transact("replay", async ({ scope, request, sql }) => {
      const byId = () =>
        request().input("op", sql.UniqueIdentifier, operationId).input("branch", scope.branchId);
      const row = (
        await byId().query(`SELECT d.signed_json,d.command_digest,d.accepted_json,g.grant_json,g.grant_digest
        FROM dbo.wholesale_documents d WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.wholesale_grants g ON d.grant_id=g.grant_id
        JOIN dbo.local_operation_receipts r ON r.operation_id=d.operation_id AND r.operation_type=N'wholesale_issue'
          AND r.note=d.command_digest WHERE d.operation_id=@op AND g.branch_id=@branch`)
      ).recordset[0];
      ensure(row);
      const grant = await scope.verifyGrant(JSON.parse(row.grant_json));
      validateGrant(grant, scope);
      const envelope = JSON.parse(row.signed_json);
      const evidence = await scope.verifyIssue(envelope);
      ensure(
        grant.id === evidence.frozen.grantId &&
          evidence.command.operationId === operationId &&
          row.grant_digest === digest(canonical(grant)) &&
          row.command_digest === digest(canonical([grant.id, evidence.command])),
      );
      if (!acceptance && !row.accepted_json) return envelope;
      const saved = row.accepted_json ? JSON.parse(row.accepted_json) : acceptance;
      const receipt = await scope.verifyAcceptance(saved, envelope);
      const doc = evidence.paper;
      ensure(
        receipt.id === operationId &&
          receipt.origin.id === scope.branchId &&
          receipt.reference === doc.reference &&
          receipt.delivery === doc.delivery &&
          receipt.total === doc.total &&
          receipt.customer === doc.customer &&
          receipt.address === doc.address &&
          receipt.description === doc.description &&
          receipt.mode === doc.mode &&
          Date.parse(receipt.issuedAt) === Date.parse(doc.issuedAt) &&
          canonical(receipt.lines) === canonical(doc.lines) &&
          receipt.collections.length === doc.collections.length &&
          receipt.collections.every(
            (p, i) =>
              p.id === operationId &&
              ["amount", "method", "accountId", "cardType", "reference"].every(
                (k) => p[k] === doc.collections[i][k],
              ),
          ),
        "EWHOLESALE_RECEIPT",
      );
      if (row.accepted_json) {
        ensure(!acceptance || canonical(acceptance) === canonical(saved));
        return null;
      }
      const changed = await byId().input("receipt", sql.NVarChar(sql.MAX), canonical(saved)).query(`
        UPDATE dbo.wholesale_documents SET accepted_json=@receipt WHERE operation_id=@op AND accepted_json IS NULL;
        UPDATE dbo.sync_change_journal SET acknowledged_at=SYSDATETIMEOFFSET()
        WHERE aggregate_id=@op AND branch_id=@branch AND entity_type=N'wholesale_documents' AND acknowledged_at IS NULL;`);
      ensure(changed.rowsAffected.length === 2 && changed.rowsAffected.every((n) => n === 1));
      return null;
    });
  }
}

module.exports = { WholesaleRepository };
