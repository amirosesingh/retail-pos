"use strict";

// Compatibility handler for a retention job already saved by an older till.
// The job manager may finish its own job record. Never issue a business-table
// command, even if the old job carries a cutoff or a partial table cursor.
async function runRetention() {
  return { skipped: true, deleted: 0 };
}
module.exports = { runRetention };
