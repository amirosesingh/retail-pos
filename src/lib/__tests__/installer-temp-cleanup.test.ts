import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const installer = createRequire(require.resolve("electron-winstaller"));
const tracked = createRequire(installer.resolve("temp"));

it("uses literal cleanup only in the installer and keeps supported glob versions", () => {
  expect(tracked.resolve("rimraf")).toBe(require.resolve("../../../packages/installer-temp-cleanup"));
  expect(require.resolve("rimraf")).not.toBe(tracked.resolve("rimraf"));
  const lock = require("../../../package-lock.json");
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key.endsWith("/node_modules/glob") || key === "node_modules/glob") {
      expect(require("semver").gte((entry as {version: string}).version, "14.0.6")).toBe(true);
    }
  }
});

it("runs installer cleanup by callback and at exit without expanding temporary paths", () => {
  const root = mkdtempSync(join(tmpdir(), "pos {one,two} [test] "));
  try {
    writeFileSync(join(root, "keep-a"), "untouched");
    // A child isolates temp.track(), TMP and the real process exit handler.
    execFileSync(process.execPath, ["-e", `
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const path = require("node:path");
      const { createRequire } = require("node:module");
      const installer = createRequire(require.resolve("electron-winstaller"));
      const temp = installer("temp");
      const remove = createRequire(installer.resolve("temp"))("rimraf");
      const { createTempDir } = require("electron-winstaller/lib/temp-utils");
      (async () => {
        assert.throws(() => remove.sync(temp.dir), /tracked/);
        assert.throws(() => remove.sync("relative"), /tracked/);
        assert.throws(() => remove.sync(path.join(temp.dir, "keep-a", "child")), /tracked/);
        remove.sync(path.join(temp.dir, "keep-[ab]"));
        const dir = await createTempDir("si-");
        fs.writeFileSync(path.join(dir, "nested.txt"), "temporary");
        const file = temp.openSync("file-");
        fs.closeSync(file.fd);
        await temp.cleanup();
        assert.ok(!fs.existsSync(dir) && !fs.existsSync(file.path));
        const last = await createTempDir("si-");
        fs.writeFileSync(path.join(last, "nested.txt"), "temporary");
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `], { env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root }, timeout: 10000 });
    expect(readdirSync(root)).toEqual(["keep-a"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
