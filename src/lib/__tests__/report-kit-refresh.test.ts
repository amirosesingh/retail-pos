// @vitest-environment happy-dom
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";

vi.mock("@/platforms/web/components/pos/AppShell", () => ({ AppShell: () => null }));
// Reload the edited report module, not its unchanged time-zone dependency.
vi.mock("@/lib/time-zone", async (original) => original());

it("retains a valid React Fast Refresh boundary after report component evaluation", async () => {
  const require = createRequire(import.meta.url);
  const runtimePath = join(dirname(require.resolve("@vitejs/plugin-react")), "refresh-runtime.js");
  const runtime = await import(/* @vite-ignore */ pathToFileURL(runtimePath).href);
  const previous = await import("@/platforms/web/components/pos/report-kit");
  vi.resetModules();
  const next = await import("@/platforms/web/components/pos/report-kit");
  expect(next.ReportHeader).not.toBe(previous.ReportHeader);
  expect(runtime.validateRefreshBoundaryAndEnqueueUpdate("report-kit.tsx", previous, next)).toBeUndefined();
});
