import { createStart, createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";
// Auth helpers target only the operator-configured Supabase project.
import { attachExternalSupabaseAuth } from "@/integrations/supabase/external-auth-attacher";
// Device builds deliberately carry no baked-in VITE_SUPABASE_* values. The
// operator's project and bearer are resolved by this attacher at runtime.
import { sessionExpiryMiddleware } from "@/lib/session-expiry.middleware";

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    const { describeError } = await import("./lib/error-capture");
    console.error(describeError(error, "handler"));
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// Start installs this automatically when src/start.ts is absent; defining the
// file opts out, so re-add it explicitly to keep server functions protected
// from cross-site requests.
const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

export const startInstance = createStart(() => ({
  functionMiddleware: [attachExternalSupabaseAuth, sessionExpiryMiddleware],
  requestMiddleware: [errorMiddleware, csrfMiddleware],
}));
