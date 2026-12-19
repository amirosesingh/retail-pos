"use strict";
const { createHash } = require("node:crypto");
const { recordId } = require("./uuid-fields.cjs");

const digest = row => createHash("sha256").update(JSON.stringify(row)).digest("hex");

// A catalogue unit can also appear in Change Tracking after journal delivery.
// This proof lives only inside one branch's run. It never covers a financial
// operation, a deletion, another connection or an unacknowledged journal row.
class UnitUploadProof {
  constructor(reader, cloud) {
    this.reader = reader;
    this.cloud = cloud;
    this.rows = new Map();
  }
  async begin() {
    if (this.version !== undefined) return;
    this.version = 0;
    const source = this.cloud.requestContext?.(false);
    if (!source?.pool || !source.fingerprint || source.pool !== this.reader.connectionManager?.pool) return;
    // Bound the proof before reading any payload. Even a later edit that
    // restores identical values must have its own normal tracking pass.
    const version = await this.reader.currentVersion?.();
    if (Number.isSafeInteger(version) && version > 0) {
      this.source = source;
      this.version = version;
    }
  }
  assertCurrent() {
    const context = this.cloud.requestContext(false);
    if (context.pool !== this.source.pool || context.pool !== this.reader.connectionManager?.pool ||
        context.fingerprint !== this.source.fingerprint)
      throw Object.assign(new Error("Unit upload context changed. Retry on the original database."), {code:"ESYNC_CONTEXT_CHANGED"});
  }
  accept(operation) {
    if (!this.version || operation.table !== "uom_units" || operation.deletePhase ||
        operation.rows.length !== 1 || operation.changes.length !== 1) return;
    this.assertCurrent();
    const row = operation.rows[0];
    if (row.id && this.rows.size < 2000) this.rows.set(recordId(row.id), digest(row));
  }
  hasCandidates(changes) {
    return this.rows.size > 0 && changes.some(c => c.operation !== "D" && this.rows.has(recordId(c.key?.id)));
  }
  remaining(changes, rows) {
    this.assertCurrent();
    const exact = new Set();
    for (const row of rows) {
      const id = recordId(row.id);
      if (this.rows.has(id) && this.rows.get(id) === digest(row)) exact.add(id);
    }
    return changes.filter(change => {
      const version = Number(change.version);
      return !["I", "U"].includes(change.operation) || !Number.isSafeInteger(version) ||
        version <= 0 || version > this.version || !exact.has(recordId(change.key?.id));
    });
  }
}
module.exports = { UnitUploadProof };
