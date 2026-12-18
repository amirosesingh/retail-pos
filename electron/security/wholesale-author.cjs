"use strict";
const crypto = require("node:crypto");
const { normalizeBinding } = require("./shift-author-protocol.cjs");

function message(binding, keyId, bytes) {
  const { projectOrigin, terminalId, authorId } = normalizeBinding(binding);
  if (typeof bytes !== "string" || Buffer.byteLength(bytes, "utf8") > 1024 * 1024)
    throw new Error("Invalid wholesale evidence.");
  const { command, frozen, paper } = JSON.parse(bytes);
  if (
    command?.action !== "issue" ||
    command.mode !== "wholesale" ||
    command.shipmentId ||
    command.operationId !== paper?.id ||
    command.source !== paper?.origin?.id ||
    frozen?.terminal !== terminalId ||
    frozen.total !== paper.total ||
    paper.reference !== "WH-" + frozen.number ||
    paper.delivery !== "DO-" + frozen.number ||
    paper.issuedAt !== frozen.issuedAt
  )
    throw new Error("The invoice does not match this till.");
  return Buffer.from(
    JSON.stringify(["pos.wholesale.issue.v1", projectOrigin, terminalId, authorId, keyId, bytes]),
    "utf8",
  );
}
function verify(binding, key, envelope) {
  const publicKey = crypto.createPublicKey({
    type: "spki",
    format: "der",
    key: Buffer.from(key.publicKey, "base64url"),
  });
  if (
    envelope.keyId !== key.keyId ||
    !key.enrolled ||
    publicKey.asymmetricKeyType !== "ed25519" ||
    !crypto.verify(
      null,
      message(binding, key.keyId, envelope.bytes),
      publicKey,
      Buffer.from(envelope.signature, "base64url"),
    )
  )
    throw new Error("Wholesale signature mismatch.");
  return JSON.parse(envelope.bytes);
}
function verifyReceipt(row, receipt) {
  const binding = {
    projectOrigin: row.project_origin,
    terminalId: row.terminal_id.toLowerCase(),
    authorId: row.author_id.toLowerCase(),
  };
  const key = { enrolled: true, keyId: row.key_id.toLowerCase(), publicKey: row.public_key };
  const envelope = JSON.parse(row.signed_json);
  const issued = verify(binding, key, envelope);
  const proof = receipt.proof;
  const pk = crypto.createPublicKey({
    type: "spki",
    format: "der",
    key: Buffer.from(key.publicKey, "base64url"),
  });
  const bytes = JSON.stringify([
    "pos.wholesale.receipt.v1",
    binding.projectOrigin,
    binding.terminalId,
    binding.authorId,
    key.keyId,
    proof.bytes,
  ]);
  const data = JSON.parse(proof.bytes);
  if (
    proof.keyId !== key.keyId ||
    issued.paper.id !== receipt.doc.id ||
    !crypto.verify(null, Buffer.from(bytes), pk, Buffer.from(proof.signature, "base64url")) ||
    data.issueSignature !== envelope.signature ||
    !require("node:util").isDeepStrictEqual(data.doc, receipt.doc)
  )
    throw new Error("Invalid wholesale receipt.");
}
module.exports = { message, verify, verifyReceipt };
