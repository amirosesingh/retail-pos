import { createRequire } from "node:module";
import { expect, it } from "vitest";

const { inBackground, reviewDelay } = createRequire(import.meta.url)("../../../electron/sync/mirror-retry.cjs");

it("does not extend retry deadlines or share a review with a changed recovery source", async () => {
  const manager = { pool: {} };
  let ms = 0;
  const delay = (key="branch A", version=42, cursor="7") =>
    reviewDelay({ connectionManager:manager }, "products", key, cursor, version, () => ms);
  const automatic = () => inBackground(async () => { await Promise.resolve(); return delay(); });
  delay().remember(["status"]);
  ms = 299999;
  expect(await automatic()).toMatchObject({defer:true, fields:["status"]});
  ms = 300000;
  expect((await automatic()).defer).toBe(false);
  for (const fresh of [() => delay("branch B"), () => delay(undefined,43), () => delay(undefined,42,"8")]) {
    delay().remember([]);
    expect(inBackground(fresh).defer).toBe(false);
  }
  delay().remember([]);
  expect(delay().defer).toBe(false);
  delay().remember([]);
  manager.pool = {};
  expect((await automatic()).defer).toBe(false);
});
