import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import { syncWholesale, wholesaleSyncRequest } from "../wholesale-sync.server";

const services = vi.hoisted(() => ({
  verifyRelayCaller: vi.fn(),
  serviceRest: vi.fn(),
  databaseAuthority: vi.fn(),
  runtimeEnvValue: vi.fn(),
  supabaseConfig: () => ({ url: "https://wholesale-fixture.supabase.co" }),
}));
vi.mock("@/core/api/pos-relay.server", () => services);
vi.mock("@/core/api/relay-policy.server", () => ({ resolveRelayScope: vi.fn() }));
vi.mock("../desktop-database-authority.server", () => services);
vi.mock("../external-supabase-config", () => services);

describe("Wholesale till relay", () => {
  it("checks signed scope, revocation, and payment evidence before sending an operation to SQL", async () => {
    const terminal = randomUUID(),
      keyId = randomUUID(),
      authorId = randomUUID(),
      installation = randomUUID(),
      id = randomUUID();
    const branch = "A",
      productId = randomUUID(),
      project = services.supabaseConfig().url,
      subject = "administrator";
    const proof = { terminalToken: terminal, deviceBindingProof: "f".repeat(64) };
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const fleet = [{ id: terminal, installation, version: "pilot" }];
    const config = { terminal, branch, installation, fleet, allowNew: true };
    const key = {
      key_id: keyId,
      author_id: authorId,
      terminal_id: terminal,
      project_origin: project,
      subject,
      public_key: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
      revoked_at: null as string | null,
    };
    const auth = { level: "admin", authorId, subject, branchId: branch };
    const descriptor = { id: terminal, mode: "operations", branchId: branch, platform: "pc" };
    services.runtimeEnvValue.mockImplementation(() => JSON.stringify([config]));
    services.verifyRelayCaller.mockResolvedValue({ terminal: descriptor });
    services.databaseAuthority.mockResolvedValue(auth);
    const posted = vi.fn((_path: string, _data: unknown) => Response.json({ result: { id } }));
    services.serviceRest.mockImplementation((path, options) =>
      path === "rpc/pos_shift_author_key"
        ? Response.json({ key, terminal_enrolled: true })
        : posted(path, JSON.parse(options.body)),
    );
    function message(raw: object, action: "reserve" | "issue" = "reserve") {
      const bytes = JSON.stringify(raw);
      const input = JSON.stringify([
        "pos.wholesale." + action + ".v1",
        project,
        terminal,
        authorId,
        keyId,
        bytes,
      ]);
      const signature = sign(null, Buffer.from(input), privateKey).toString("base64url");
      return wholesaleSyncRequest.parse({ action, authorId, envelope: { keyId, bytes, signature } });
    }
    const send = async (value: ReturnType<typeof message>) =>
      (await syncWholesale(value, proof, new AbortController().signal)).status;
    const plan = {
      task: "prepare",
      terminal,
      installation,
      branch,
      id,
      count: 1,
      items: [{ productId, quantity: 1 }],
    };
    const signed = message(plan);
    expect(await send(signed)).toBe(200);
    expect(posted).toHaveBeenCalledWith(
      "rpc/pos_wholesale_till_v1",
      expect.objectContaining({ p_request: { ...plan, fleet } }),
    );
    expect(
      await send({ ...signed, envelope: { ...signed.envelope, bytes: signed.envelope.bytes + " " } }),
    ).toBe(403);
    expect(await send(message({ ...plan, branch: "B" }))).toBe(403);
    expect(await send(message({ ...plan, installation: randomUUID() }))).toBe(403);
    expect(await send(message({ ...plan, fleet: [] }))).toBe(400);
    descriptor.mode = "management";
    expect(await send(signed)).toBe(403);
    descriptor.mode = "operations";
    auth.level = "cashier";
    expect(await send(signed)).toBe(403);
    auth.level = "admin";
    key.revoked_at = new Date().toISOString();
    expect(await send(signed)).toBe(403);
    key.revoked_at = null;
    config.allowNew = false;
    expect(await send(signed)).toBe(403);
    const command = {
      operationId: id,
      action: "issue",
      source: branch,
      mode: "wholesale",
      customer: "Beta",
      address: "",
      description: "",
      entries: [{ productId, quantity: 1, retail: 100, method: "price", value: "1" }],
    };
    const frozen = {
      grantId: randomUUID(),
      terminal,
      installation,
      registration: "a".repeat(64),
      number: "11",
      total: 100,
      issuedAt: new Date().toISOString(),
      movements: { [productId]: randomUUID() },
    };
    const paper = { id, reference: "WH-11", total: 100 };
    expect(await send(message({ command, frozen, paper: { ...paper, total: 99 } }, "issue"))).toBe(403);
    expect(posted).toHaveBeenCalledTimes(1);
    expect(await send(message({ command, frozen, paper }, "issue"))).toBe(200);
    expect(posted).toHaveBeenCalledTimes(2);
    const failed = services.serviceRest.mockRejectedValueOnce(new Error("connection lost"));
    expect(await send(message({ command, frozen, paper }, "issue"))).toBe(503);
    expect(failed).toHaveBeenCalled();
    expect(posted).toHaveBeenCalledTimes(2);
  });
});
