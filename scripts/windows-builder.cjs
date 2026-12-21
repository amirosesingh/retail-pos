"use strict";

// Only loaded by the Windows installer child process. Keep electron-builder's
// dependency selection, hoisting and file checks. Its Windows npm subprocess
// uses PowerShell and an unbounded output pipe. Run npm's CLI via Node instead.
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "..");

function readTree(args, manifest, run = spawnSync) {
  if (args[0] !== "list" || !args.includes("--json")) throw new Error("Unexpected npm collector arguments");
  const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  // Do not pass release, repository or signing credentials to npm.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|WINDIR|PATH|PATHEXT|USERPROFILE|TEMP|TMP|LOCALAPPDATA|APPDATA|HOME|COMSPEC)$/i.test(key)));
  const result = run(process.execPath, [cli, ...args], {
    cwd: root, env, shell: false, windowsHide: true, encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, timeout: 90_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error("Windows npm dependency scan failed: " + (result.error?.code || result.signal || result.status));
  }
  let tree;
  try { tree = JSON.parse(result.stdout); }
  catch { throw new Error("Windows npm dependency scan returned incomplete JSON"); }
  if (tree?.name !== manifest.name || tree.version !== manifest.version ||
      !tree.dependencies || tree.problems?.length ||
      Object.keys(manifest.dependencies).some(name => !tree.dependencies[name]?.version)) {
    throw new Error("Windows npm dependency tree does not match the application");
  }
  return tree;
}

function start() {
  const { NpmNodeModulesCollector } = require("app-builder-lib/out/node-module-collector/npmNodeModulesCollector");
  const manifest = require("../package.json");
  const collector = new NpmNodeModulesCollector(root);
  if (typeof collector.getDependenciesTree !== "function") throw new Error("Review the electron-builder npm adapter");
  console.log("Reading Windows production dependencies with Node and npm");
  // Finish the bounded read before entering the builder. A failed npm read
  // must not silently switch to a different dependency resolution method.
  const tree = readTree(collector.getArgs(), manifest);
  console.log("Verified Windows dependency tree with", Object.keys(tree.dependencies).length, "direct entries");
  let used = false;
  // app-builder-lib 26.18 has no CLI setting for the npm subprocess. Scope
  // this adapter to this single builder invocation, never patch installed files.
  NpmNodeModulesCollector.prototype.getDependenciesTree = async function (pm) {
    if (pm !== "npm" || path.relative(root, this.rootDir) !== "") {
      throw new Error("Unexpected Windows package root or package manager");
    }
    used = true;
    return tree;
  };
  process.on("exit", code => {
    if (!code && !used) {
      console.error("electron-builder did not use the verified npm tree");
      process.exitCode = 1;
    }
  });
  require("electron-builder/cli.js");
}

if (require.main === module) start();
module.exports = { readTree };
