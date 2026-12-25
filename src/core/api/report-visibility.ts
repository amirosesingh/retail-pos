import { authenticatedExternalClientSnapshot } from "@/integrations/supabase/external-client";
import { sessionEpoch } from "@/lib/session-epoch";
import { acceptAllocations, salesWithSizes, type SizeChange } from "@/lib/size-stock";
import type { Sale } from "@/core/types/pos-types";
import { readVisibility, type VisibilityBatch } from "@/lib/report-visibility";
import { isWindowsShell } from "@/platform-config/features";
import { localConfigurationBridge, localDb } from "@/core/local-db/local-db";
import { resolveLocalWriteRoute } from "@/core/local-db/write-route";
import { isManagementDevice } from "@/lib/management-device";

/** Preferences live centrally. Creating a product must also respect the
 * registered till's normal write route, even on retry. */
export async function checkVisibilityCreation() {
  if (!isWindowsShell() || isManagementDevice()) return;
  if (!localConfigurationBridge() || (await resolveLocalWriteRoute(localDb())) !== "cloud")
    throw Error(
      "Use online Inventory for new products. This till can still change visibility for existing products.",
    );
}

type Read = {
  scope: "read";
  branches: string[];
  staff: string;
  purpose: "manage" | "view";
  sizeVersion: 1;
  receipts?: string[];
};
async function request(req: Read | VisibilityBatch, epoch: number, signal: AbortSignal) {
  function guard() {
    if (signal.aborted || epoch !== sessionEpoch() || !navigator.onLine)
      throw Error("Reconnect and reopen report visibility.");
  }
  guard();
  const client = await authenticatedExternalClientSnapshot();
  if (req.scope !== "read" && req.items.some((i) => i.price !== undefined))
    await checkVisibilityCreation();
  guard();
  if (!client) throw Error("Sign in online with report access to use saved report rules.");
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timeout = setTimeout(stop, 30000);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const { data, error } = await client
      .rpc("sales_report_visibility" as never, { req: { ...req, version: 2 } } as never)
      .abortSignal(controller.signal);
    guard();
    if (error) {
      if (error.code === "42501")
        throw Error("Check report permissions and access to every selected location.");
      if (error.code === "23505")
        throw Error("This code already exists. Refresh Inventory and check the file.");
      if (error.code === "PGRST202") throw Error("Report visibility needs the database update.");
      throw Error(
        error.code === "P0001"
          ? error.message
          : "No confirmation from the database. Check the connection and retry.",
      );
    }
    return data as unknown;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
  }
}

export async function readRules(
  staff: string,
  branches: string[],
  epoch: number,
  signal: AbortSignal,
  purpose: "manage" | "view" = "view",
  sales: Sale[] = [],
) {
  const rows: unknown[] = [];
  for (let i = 0; i < branches.length; i += 1000) {
    const response = await request(
      { scope: "read", staff, purpose, branches: branches.slice(i, i + 1000), sizeVersion: 1 },
      epoch,
      signal,
    );
    if (!Array.isArray(response)) throw Error("Could not load saved rules.");
    rows.push(...response);
  }
  const rules = readVisibility(rows, branches, true);
  if (purpose === "view" && [...rules.values()].some((r) => r.sizes?.size)) {
    const ids = salesWithSizes(sales, rules);
    for (let i = 0; i < ids.length; i += 250) {
      const receipts = ids.slice(i, i + 250);
      for (let j = 0; j < branches.length; j += 1000) {
        const page = await request(
          {
            scope: "read",
            purpose,
            staff,
            branches: branches.slice(j, j + 1000),
            receipts,
            sizeVersion: 1,
          },
          epoch,
          signal,
        );
        acceptAllocations(rules, receipts, page);
      }
    }
  }
  return rules;
}

export async function saveSizeCount(
  change: SizeChange,
  branch: string,
  staff: string,
  epoch: number,
  signal: AbortSignal,
) {
  const payload: Read & SizeChange = {
    ...change,
    staff,
    scope: "read",
    purpose: "manage",
    branches: [branch],
    sizeVersion: 1,
  };
  const reply = (await request(payload, epoch, signal)) as { operation?: string } | null;
  if (reply?.operation !== change.operation)
    throw Error("Count not confirmed. Retry this same review.");
}

export async function saveRules(batch: VisibilityBatch, epoch: number, signal: AbortSignal) {
  const result = (await request(batch, epoch, signal)) as {
    operation?: unknown;
    count?: unknown;
  } | null;
  if (result?.operation !== batch.operation || result.count !== batch.items.length)
    throw Error("Save not confirmed. Retry this same batch.");
}
