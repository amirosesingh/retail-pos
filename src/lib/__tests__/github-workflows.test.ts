import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = (name: string) => readFileSync(`.github/workflows/${name}`, "utf8");

describe("GitHub workflow dependency setup", () => {
  it.each(["ci.yml", "android-native-check.yml", "windows-package-check.yml"])(
    "%s pins reviewed Node 24 actions for each validation job", name => {
      const yaml = workflow(name);
      const uses = yaml.split(/\r?\n/).filter(line => /uses: actions\/(checkout|setup-node)@/.test(line));
      expect(uses.length).toBeGreaterThan(0);
      for (const step of uses) expect(step).toMatch(/@[0-9a-f]{40} # v7\./);
      if (name === "android-native-check.yml") {
        expect(yaml).toMatch(/uses: android-actions\/setup-android@[0-9a-f]{40} # v4\./);
        expect(yaml).toContain("packages: platform-tools");
      }
    },
  );

  it("does not request the removed Android SDK tools package", () => {
    const android = workflow("android-apk.yml");
    expect(android).toContain("uses: android-actions/setup-android@v3");
    expect(android).toContain("packages: platform-tools");
    expect(android).not.toMatch(/packages:\s*(?:['"])?tools\b/);
  });

  it.each(["android-apk.yml", "desktop-release.yml", "ci.yml"])(
    "%s installs the exact lockfile without peer re-resolution",
    (name) => {
      const yaml = workflow(name);
      expect(yaml).toContain("npm ci");
      expect(yaml).not.toMatch(/run:\s+npm install\s*$/m);
    },
  );
});
