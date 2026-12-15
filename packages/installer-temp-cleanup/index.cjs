// Only for temp@0.9.4 under electron-winstaller. Its tracked paths are literal
// files/directories. Preserve the old callback and exit-time sync contracts
// without parsing any part of a temporary path as a glob.
const fs = require("node:fs");
const path = require("node:path");

const tempRoot = path.resolve(require("node:os").tmpdir());

function options(target, { maxBusyTries = 3 } = {}) {
  if (!path.isAbsolute(target) || path.resolve(target) !== target ||
      path.dirname(target) !== tempRoot || target === tempRoot) {
    throw new Error("Expected a tracked file or directory directly under the temporary folder");
  }
  return { recursive: true, force: true, maxRetries: maxBusyTries };
}

function remove(target, opts, done) {
  fs.rm(target, options(target, opts), done);
}

remove.sync = (target, opts) => fs.rmSync(target, options(target, opts));
module.exports = remove;
