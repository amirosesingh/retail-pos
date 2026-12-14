import { z } from "zod";

const bodySchema = z.object({
  action: z.enum([
    "authorize_pin",
    "submit",
    "list",
    "history",
    "decide",
    "claim",
    "cancel",
    "rules",
    "people",
    "save_rule",
    "set_pin",
    "verify_mutation",
    "approval_credentials",
  ]),
  data: z.record(z.string(), z.unknown()),
});

/** Shared hosted authorization dispatcher for both the dedicated and relay routes. */
export async function handleAuthorizationRequest(request: Request): Promise<Response> {
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 512 * 1024)
      return Response.json({ ok: false, error: "Approval request is too large" }, { status: 413 });
    const body = bodySchema.parse(JSON.parse(raw));
    if (body.action === "approval_credentials") {
      const { handleApprovalCredentials } = await import("./approval-token-endpoint.server");
      return handleApprovalCredentials(new Request(request.url, { method: "POST", body: JSON.stringify(body.data) }));
    }
    const functions = await import("@/lib/authorization.functions");
    if (body.action === "history") {
      return Response.json(await functions.listApprovalHistory({ data: body.data as never }));
    }
    const result =
      body.action === "authorize_pin"
        ? await functions.authorizeWithPin({ data: body.data as never })
        : body.action === "submit"
          ? await functions.submitAuthorizationRequest({ data: body.data as never })
          : body.action === "list"
            ? await functions.listAuthorizationRequests({ data: body.data as never })
            : body.action === "decide"
              ? await functions.decideAuthorizationRequest({ data: body.data as never })
              : body.action === "claim"
                ? await functions.claimAuthorizationRequest({ data: body.data as never })
                : body.action === "cancel"
                  ? await functions.cancelAuthorizationRequest({ data: body.data as never })
                  : body.action === "rules"
                    ? await functions.getAuthorizationRules({ data: body.data as never })
                    : body.action === "people"
                      ? await functions.listAuthorizationPeople({ data: body.data as never })
                      : body.action === "save_rule"
                        ? await functions.saveAuthorizationRule({ data: body.data as never })
                        : body.action === "set_pin"
                          ? await functions.setStaffAuthorizationPin({ data: body.data as never })
                          : await functions.verifyBusinessAuthorization({ data: body.data as never });
    return Response.json(result);
  } catch (error) {
    return Response.json(
      {
        ok: false,
        error: error instanceof Error ? error.message.slice(0, 300) : "Invalid request",
      },
      { status: 400 },
    );
  }
}
