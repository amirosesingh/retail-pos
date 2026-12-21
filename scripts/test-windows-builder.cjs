const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { readTree } = require("./windows-builder.cjs");

const manifest = { name: "test-package", version: "1.0.0", dependencies: { mssql: "^12" } };
const graph = { name: manifest.name, version: manifest.version, dependencies: {
  mssql: { version: "12.0.0", dependencies: { tedious: { version: "20.4.1" } } },
} };
const args = ["list", "-a", "--omit", "dev", "--include", "optional", "--json", "--long"];

test("run the installed npm CLI with the builder's arguments, no shell and a deadline", () => {
  const result = readTree(args, manifest, (command, argv, options) => {
    assert.equal(command, process.execPath);
    assert.equal(argv[0], path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"));
    assert.deepEqual(argv.slice(1), args);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(options.timeout, 90_000);
    assert.equal(options.stdio[0], "ignore");
    assert.equal(options.cwd, path.resolve(__dirname, ".."));
    assert.ok(!Object.keys(options.env).some(key => /SECRET|TOKEN|CSC_|AWS_|GITHUB_|NODE_OPTIONS/i.test(key)));
    return { status: 0, stdout: JSON.stringify(graph) };
  });
  assert.deepEqual(result, graph);
  assert.throws(() => readTree(["install"], manifest, () => assert.fail()), /Unexpected npm/);
});

test("a timeout, failed npm process or broken tree blocks the package without logging npm output", () => {
  for (const result of [
    { status: null, error: { code: "ETIMEDOUT" } },
    { status: null, signal: "SIGTERM" },
    { status: 1, stdout: JSON.stringify(graph) },
    { status: 0, stdout: "{" },
    ...[{}, { ...graph, version: "2" }, { ...graph, dependencies: {} },
      { ...graph, problems: ["invalid"] }].map(tree => ({ status: 0, stdout: JSON.stringify(tree) })),
  ]) {
    assert.throws(() => readTree(args, manifest, () => ({ ...result, stderr: "private" })),
      error => /Windows npm/.test(error.message) && !error.message.includes("private"));
  }
});
