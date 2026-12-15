// Only in the opt-in, non-publishing PR test jobs. The title provides a
// numeric candidate version, never a shell command or a release tag.
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
const version = event.pull_request?.title?.match(/\[native test v(\d+\.\d+\.\d+)\]/i)?.[1];
if (!version || process.env.GITHUB_EVENT_NAME !== "pull_request") {
  throw new Error("Use [native test vX.Y.Z] in a pull request title");
}
execFileSync(process.execPath, ["scripts/bump-version.cjs", "--set", version], { stdio: "inherit" });
