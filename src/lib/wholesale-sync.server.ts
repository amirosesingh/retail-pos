import { z } from "zod";
import { runtimeEnvValue } from "./external-supabase-config";
import { wholesaleCommand } from "./wholesale-input";

const uuid = z
  .string()
  .uuid()
  .refine((id) => id === id.toLowerCase());
const envelope = z
  .object({ bytes: z.string().max(1048576), signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/), keyId: uuid })
  .strict();
export const wholesaleSyncRequest = z
  .object({
    action: z.enum(["reserve", "issue"]),
    authorId: uuid,
    envelope,
  })
  .strict();
const smallBatch = z
  .array(z.object({ productId: uuid, quantity: z.number().int().positive().max(100) }).strict())
  .min(1)
  .max(100);
const binding = { branch: z.string().min(1).max(128), terminal: uuid, installation: uuid };
const reservation = z.discriminatedUnion("task", [
  z
    .object({
      ...binding,
      task: z.literal("prepare"),
      id: uuid,
      items: smallBatch,
      count: z.number().int().min(1).max(100),
    })
    .strict(),
  z.object({ ...binding, task: z.literal("protect"), id: uuid, items: smallBatch }).strict(),
  z.object({ ...binding, task: z.literal("list"), local: z.array(uuid).max(500) }).strict(),
  z.object({ ...binding, task: z.literal("reserve"), id: uuid }).strict(),
  z.object({ ...binding, task: z.literal("close"), id: uuid, accepted: z.array(uuid).max(100) }).strict(),
]);
const issued = z
  .object({
    command: wholesaleCommand,
    paper: z.object({ id: uuid, reference: z.string(), total: z.number().int() }).passthrough(),
    frozen: z
      .object({
        grantId: uuid,
        terminal: uuid,
        installation: uuid,
        registration: z.string().regex(/^[a-f0-9]{64}$/),
        issuedAt: z.string().datetime(),
        total: z.number().int().min(0).max(999999999999),
        number: z.string().regex(/^[1-9][0-9]{0,17}$/),
        movements: z.record(uuid, uuid),
      })
      .strict(),
  })
  .strict();
const enrollment = z
  .object({
    branch: z.string().min(1),
    terminal: uuid,
    installation: uuid,
    allowNew: z.boolean(),
    fleet: z.array(z.object({ id: uuid, installation: uuid, version: z.string().min(1) }).strict()).min(1),
  })
  .strict();
function config() {
  try {
    return z.array(enrollment).parse(JSON.parse(runtimeEnvValue("POS_WHOLESALE_TILL_ENROLLMENTS") || "[]"));
  } catch {
    return [];
  }
}
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const denied = () => reply({ ok: false, code: "EWHOLESALE_DENIED" }, 403);
const unavailable = () => reply({ ok: false, code: "EWHOLESALE_UNAVAILABLE" }, 503);

export async function syncWholesale(
  input: z.infer<typeof wholesaleSyncRequest>,
  proof: { terminalToken?: string; deviceBindingProof?: string },
  signal: AbortSignal,
) {
  const { terminalToken, deviceBindingProof } = proof;
  const allowed = config().filter((row) => row.terminal === terminalToken);
  if (allowed.length !== 1 || !terminalToken || !deviceBindingProof) return denied();
  const grant = allowed[0];
  const { action, authorId, envelope } = input;
  const [{ verifyRelayCaller, serviceRest }, { verifyWholesaleAuthor }] = await Promise.all([
    import("@/core/api/pos-relay.server"),
    import("./shift-author-verification.server"),
  ]);
  try {
    const { terminal } = await verifyRelayCaller(
      { terminalToken, deviceBindingProof },
      { strictAvailability: true },
    );
    if (
      !terminal ||
      terminal.id !== grant.terminal ||
      terminal.branchId !== grant.branch ||
      terminal.platform !== "pc" ||
      terminal.mode !== "operations"
    )
      return denied();
    await verifyWholesaleAuthor(terminal, authorId, envelope, action);
  } catch (e) {
    return (e as { status?: number }).status === 503 ? unavailable() : denied();
  }
  const actor = {
    p_actor: authorId,
    p_branch: grant.branch,
    p_terminal: grant.terminal,
    p_installation: grant.installation,
  };
  let body;
  try {
    const raw = JSON.parse(envelope.bytes);
    if (action === "reserve") {
      const r = reservation.parse(raw);
      if (
        (!grant.allowNew && (r.task === "prepare" || r.task === "reserve")) ||
        r.terminal !== grant.terminal ||
        r.installation !== grant.installation ||
        r.branch !== grant.branch
      )
        return denied();
      body = { ...actor, p_request: { ...r, fleet: grant.fleet } };
    } else {
      const { command, frozen, paper } = issued.parse(raw);
      if (
        command.action !== "issue" ||
        command.shipmentId ||
        command.mode !== "wholesale" ||
        command.source !== grant.branch ||
        frozen.terminal !== grant.terminal ||
        frozen.installation !== grant.installation ||
        command.operationId !== paper.id ||
        paper.reference !== "WH-" + frozen.number ||
        paper.total !== frozen.total ||
        command.entries.length !== Object.keys(frozen.movements).length ||
        command.entries.some((line) => !frozen.movements[line.productId])
      )
        return denied();
      body = { ...actor, p_request: { command, frozen } };
    }
  } catch {
    return reply({ ok: false, code: "EWHOLESALE_INPUT" }, 400);
  }
  if (signal.aborted) return unavailable();
  try {
    const response = await serviceRest("rpc/pos_wholesale_till_v1", {
      method: "POST",
      redirect: "error",
      signal,
      body: JSON.stringify(body),
    });
    if (!response.ok)
      return response.status >= 500 ? unavailable() : reply({ ok: false, code: "EWHOLESALE_HELD" }, 409);
    const result = (await response.json()) as { result?: unknown };
    return result?.result ? reply({ ok: true, result: result.result }) : unavailable();
  } catch {
    return unavailable();
  }
}
