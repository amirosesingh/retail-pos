"use strict";
const { isDeepStrictEqual } = require("node:util");
const { createHash, createPublicKey, verify } = require("node:crypto");
const { WholesaleRepository } = require("../db/repositories/wholesale.cjs");
const author = require("../security/wholesale-author.cjs");

const required = (value) => {
  if (!value)
    throw Object.assign(new Error("Check your wholesale enrollment, branch, account and local database."), {
      code: "EWHOLESALE_CONTEXT",
    });
};
function createWholesaleRuntime({ config, manager, authority, keys, cloud, ready, stockHistory }) {
  const prepare = async (purpose) => {
    required(typeof config === "string" && config.length <= 2048 && ready());
    const enrollment = JSON.parse(config);
    const auth = await authority.prepare(authority.capture("WHOLESALE"));
    const { binding, keyId } = auth;
    const actor = binding.authorId;
    const key = keys.prepare(binding, { expectedKeyId: keyId });
    required(
      key.enrolled &&
        binding.terminalId === enrollment.terminalId &&
        binding.projectOrigin === enrollment.projectOrigin,
    );
    const claim = createHash("sha256").update(authority.terminalIdentity()).digest("hex");
    const connection = manager.pool;
    const row = (
      await connection.request().query(`SELECT LOWER(CONVERT(nvarchar(36),database_guid)) database_guid,
      OBJECT_ID(N'dbo.wholesale_grants',N'U') grants_id,OBJECT_ID(N'dbo.wholesale_documents',N'U') documents_id,
      OBJECT_ID(N'dbo.wholesale_units',N'U') units_id,
      (SELECT count(*) FROM sys.triggers WHERE is_disabled=0 AND object_id IN
        (OBJECT_ID(N'dbo.wholesale_reservation_floor'),OBJECT_ID(N'dbo.wholesale_booking_floor'))) guards FROM sys.database_recovery_status WHERE database_id=DB_ID()`)
    ).recordset[0];
    required(
      row?.database_guid &&
        row.database_guid === enrollment.databaseGuid &&
        row.grants_id &&
        row.documents_id &&
        row.units_id &&
        row.guards === 2,
    );
    const assertCurrent = () => {
      auth.assertCurrent();
      required(ready() && connection === manager.pool && authority.branch() === enrollment.branchId);
    };
    assertCurrent();
    const open = (type, envelope) => {
      required(envelope.keyId === keyId);
      const message = JSON.stringify([
        "pos.wholesale." + type + ".v1",
        binding.projectOrigin,
        binding.terminalId,
        actor,
        keyId,
        envelope.bytes,
      ]);
      const pk = createPublicKey({
        type: "spki",
        format: "der",
        key: Buffer.from(key.publicKey, "base64url"),
      });
      required(verify(null, Buffer.from(message, "utf8"), pk, Buffer.from(envelope.signature, "base64url")));
      return JSON.parse(envelope.bytes);
    };
    const seal = (type, data) => {
      assertCurrent();
      return keys.sealWholesale(binding, keyId, type, data);
    };
    return {
      ...enrollment,
      purpose,
      claim,
      actor,
      role: "admin",
      registered: true,
      assertCurrent,
      seal,
      verifyGrant: (envelope) => {
        const saved = open("grant", envelope);
        required(saved.claim === claim);
        return saved.grant;
      },
      signIssue: (evidence) => {
        assertCurrent();
        return keys.signWholesaleIssue(binding, keyId, evidence);
      },
      verifyIssue: (envelope) => author.verify(binding, key, envelope),
      verifyAcceptance: (receipt, envelope) => {
        const accepted = open("receipt", receipt.proof);
        required(
          accepted.issueSignature === envelope.signature && isDeepStrictEqual(accepted.doc, receipt.doc),
        );
        return accepted.doc;
      },
    };
  };
  const store = new WholesaleRepository(manager, { prepare }, stockHistory);
  async function request(scope, action, envelope) {
    scope.assertCurrent();
    const reply = await cloud.request({ sqlServerWholesale: { action, authorId: scope.actor, envelope } });
    scope.assertCurrent();
    required(reply?.ok === true && reply.result);
    return reply.result;
  }
  return {
    async handle(value) {
      if (value?.action === "read") {
        const all = await store.plan("list");
        const plans = all.filter((p) => p.own);
        const register = await store.read();
        return { ...register, plans, needsDownload:all.some(p=>p.phase==="checking") };
      }
      if (value?.action === "issue") return store.issue(value.grantId, value.command);
      required(["reserve", "check", "release"].includes(value?.action));
      const scope = await prepare("reserve");
      const send = async (task, data) => {
        const message = {
          branch: scope.branchId,
          terminal: scope.terminalId,
          installation: scope.installation,
          task,
          ...data,
        };
        return request(scope, "reserve", scope.seal("reserve", message));
      };
      if (value.action === "release") {
        const id = value.id;
        const accepted = await store.plan("returning", { id });
        const reply = await send("close", { id, accepted });
        required(reply.id === id && reply.closed === true);
        await store.plan("closed", { id });
        return { id };
      }
      if (value.action === "reserve") {
        required(
          Array.isArray(value.items) && value.items.reduce((n, l) => n + l.quantity, 0) === value.count,
        );
        await store.plan("intent", { id: value.id, items: value.items });
      }
      const local = await store.plan("list");
      for (const { id, items, phase } of local) {
        if (phase !== "intent") continue;
        const reply = await send("prepare", { id, items, count: items.reduce((n, l) => n + l.quantity, 0) });
        required(reply.id === id);
      }
      const plans = await send("list", { local: local.map((p) => p.id) });
      required(Array.isArray(plans) && plans.length <= 500);
      for (const plan of plans) {
        const { id, items, own } = plan;
        if (plan.closed) {
          await store.plan("closed", { id, stock:plan.stock });
          continue;
        }
        if (!plan.waiting) continue;
        // The cloud cannot grant this quantity to the owner until the last
        // peer has committed its own local floor and signed the same plan.
        await store.plan("protected", { id, items, own });
        scope.assertCurrent();
        required((await send("protect", { id, items })).id === id);
      }
      for (const plan of await store.plan("list")) {
        if (!plan.own || plan.phase !== "protected") continue;
        const grant = await send("reserve", { id: plan.id });
        required(grant.id === plan.id);
        if (grant.waiting === true) continue;
        required(
          grant.terminal === scope.terminalId &&
            grant.actor === scope.actor &&
            grant.installation === scope.installation &&
            grant.origin.id === scope.branchId &&
            grant.numbers.length === plan.items.reduce((n, i) => n + i.quantity, 0) &&
            grant.items.length === plan.items.length &&
            grant.items.every((p) =>
              plan.items.some((item) => item.productId === p.id && item.quantity === p.quantity),
            ),
        );
        await store.receive(scope.seal("grant", { grant, claim: scope.claim }));
      }
      return { id: value.id, ok: true };
    },
    async upload(aggregate, branch, terminal) {
      return store.push(aggregate, branch, terminal, async (envelope) => {
        const scope = await prepare("replay");
        scope.verifyIssue(envelope);
        const doc = await request(scope, "issue", envelope);
        return { doc, proof: scope.seal("receipt", { issueSignature: envelope.signature, doc }) };
      });
    },
  };
}
module.exports = { createWholesaleRuntime };
