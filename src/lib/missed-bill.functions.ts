import { createServerFn } from "@tanstack/react-start";
import { confirmedMissedBill } from "./missed-bill-confirmation";
import {
  missedBillAuditInput,
  missedBillOptionsInput,
  missedBillOptions,
  missedBillCashiersInput,
  missedBillInput,
  type MissedBillCashier,
} from "./missed-bill-input";
import { isOperatorIdentity } from "./operator-auth-identity";

/** Original attribution uses current authoritative accounts, never legacy local duty rows. */
export const listMissedBillCashiers = createServerFn({ method: "POST" })
  .validator((value: unknown) => missedBillCashiersInput.parse(value))
  .handler(async ({ data }) => {
    try {
      const [{ requireCallerScope }, { serviceRest }] = await Promise.all([
        import("./privileged-caller.server"),
        import("@/core/api/pos-relay.server"),
      ]);
      const scope = await requireCallerScope(data);
      if ((scope.role !== "admin" && scope.roleSlug !== "admin") || !scope.staffUserId)
        throw new Error("Only an administrator can load original cashiers for a missed bill.");
      if (scope.storeId && scope.storeId.toLowerCase() !== data.storeId.toLowerCase())
        throw new Error("The missed bill must belong to this terminal/account branch.");
      const branchQuery = new URLSearchParams({
        select: "id",
        id: `eq.${data.storeId}`,
        is_active: "eq.true",
        deleted_at: "is.null",
        limit: "1",
      });
      const branch = await serviceRest(`stores?${branchQuery}`);
      if (!branch.ok) throw new Error("The original branch could not be checked. Please retry.");
      const branches: unknown = await branch.json();
      if (!Array.isArray(branches) || branches.length !== 1)
        throw new Error("Select an active branch.");
      const rows: MissedBillCashier[] = [];
      const seen = new Set<string>();
      // PostgREST quoted literals keep a branch name from becoming filter syntax.
      const quotedBranch = JSON.stringify(data.storeId);
      for (let offset = 0; ; offset += 200) {
        const query = new URLSearchParams({
          select: "user_id,full_name,store_id,email",
          is_active: "eq.true",
          or: `(store_id.is.null,store_id.eq."",store_id.eq.${quotedBranch})`,
          order: "user_id.asc",
          limit: "200",
          offset: String(offset),
        });
        const response = await serviceRest(`app_users?${query}`);
        if (!response.ok) throw new Error("Original cashiers could not be loaded. Please retry.");
        const page: unknown = await response.json();
        if (!Array.isArray(page))
          throw new Error("The staff service returned an invalid response. Please retry.");
        const before = seen.size;
        for (const value of page) {
          const row = value as {
            user_id?: unknown;
            full_name?: unknown;
            store_id?: unknown;
            email?: unknown;
          };
          if (
            !row ||
            typeof row.user_id !== "string" ||
            typeof row.full_name !== "string" ||
            typeof row.email !== "string" ||
            (row.store_id !== null && typeof row.store_id !== "string")
          )
            throw new Error("The staff service returned an invalid account. Please retry.");
          // Progress follows every source row, including excluded machine accounts.
          // A page of terminals must not hide human staff on a subsequent page.
          if (seen.has(row.user_id)) continue;
          seen.add(row.user_id);
          const branchId = typeof row.store_id === "string" ? row.store_id : "";
          if (branchId && branchId.toLowerCase() !== data.storeId.toLowerCase()) continue;
          if (!isOperatorIdentity({ id: row.user_id, email: row.email })) continue;
          rows.push({ userId: row.user_id, name: row.full_name || row.user_id });
        }
        if (page.length < 200) break;
        if (seen.size === before)
          throw new Error("The staff service did not advance its account list. Please retry.");
      }
      rows.sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
      return { ok: true as const, rows };
    } catch (error) {
      return {
        ok: false as const,
        error:
          error instanceof Error
            ? error.message.slice(0, 400)
            : "Original cashiers could not be loaded. Please retry.",
        rows: [] as MissedBillCashier[],
      };
    }
  });

/** Read through the same privileged route on web, Windows and mobile. */
export const readMissedBillOptions = createServerFn({ method: "POST" })
  .validator((value: unknown) => missedBillOptionsInput.parse(value))
  .handler(async ({ data }) => {
    try {
      const [{ requireCallerScope }, { serviceRest }] = await Promise.all([
        import("./privileged-caller.server"),
        import("@/core/api/pos-relay.server"),
      ]);
      const scope = await requireCallerScope(data);
      if (
        (scope.role !== "admin" && scope.roleSlug !== "admin") ||
        !scope.staffUserId ||
        (scope.storeId && scope.storeId.toLowerCase() !== data.storeId.toLowerCase())
      )
        return {
          ok: false as const,
          error: "Only an administrator for this branch may review a missed bill.",
        };
      const endpoint = data.day ? "rpc/pos_missed_bill_review_v1" : "rpc/pos_missed_bill_options_v2";
      const response = await serviceRest(endpoint, {
        method: "POST",
        body: JSON.stringify({
          p_store: data.storeId,
          ...(data.day
            ? { p_start: data.day.start, p_end: data.day.end, p_amount: data.day.amount, p_items: data.day.items }
            : {}),
        }),
      });
      if (!response.ok)
        return {
          ok: false as const,
          error:
            response.status === 404
              ? "The missed-bill database upgrade is not installed."
              : "Could not load payment settings or receipt history. Check the branch and retry.",
        };
      const result = missedBillOptions.parse(await response.json());
      if (result.storeId !== data.storeId) throw new Error();
      if (data.day && (
        result.matchCount == null || result.reviewKey === undefined ||
        result.matches.length !== Math.min(result.matchCount, 6) ||
        Boolean(result.reviewKey) !== (result.matchCount > 0) ||
        result.matches.some((m) => !m.billNumber)
      )) throw new Error("The item-level receipt review is incomplete.");
      return { ok: true as const, options: result };
    } catch {
      return {
        ok: false as const,
        error:
          "Could not verify missed-bill settings. Check your connection and sign-in, then retry.",
      };
    }
  });

export const readMissedBillAudit = createServerFn({ method: "POST" })
  .validator((value: unknown) => missedBillAuditInput.parse(value))
  .handler(async ({ data }) => {
    try {
      const [{ requireCallerScope }, { serviceRest }] = await Promise.all([
        import("./privileged-caller.server"),
        import("@/core/api/pos-relay.server"),
      ]);
      const scope = await requireCallerScope(data);
      if (
        (scope.role !== "admin" && scope.roleSlug !== "admin") ||
        !scope.staffUserId ||
        (scope.storeId && scope.storeId.toLowerCase() !== data.storeId.toLowerCase())
      )
        throw new Error();
      const params = new URLSearchParams({
        select: "actor_id,original_cashier_id,entered_at,store_id,sale_id",
        store_id: "eq." + data.storeId,
        sale_id: "eq." + data.saleId,
        limit: "1",
      });
      const response = await serviceRest("missed_bill_entries?" + params);
      if (!response.ok) throw new Error();
      const rows = await response.json();
      if (!Array.isArray(rows) || rows.length !== 1) throw new Error();
      const row = rows[0];
      if (
        row.store_id !== data.storeId ||
        row.sale_id !== data.saleId ||
        typeof row.actor_id !== "string" ||
        typeof row.original_cashier_id !== "string" ||
        !Number.isFinite(Date.parse(row.entered_at))
      )
        throw new Error();
      return {
        ok: true as const,
        actor: String(row.actor_id),
        cashier: String(row.original_cashier_id),
        enteredAt: String(row.entered_at),
      };
    } catch {
      return {
        ok: false as const,
        error: "Could not verify the original entry. Check your connection and branch access.",
      };
    }
  });

/** Historical entry is always online-authoritative; never ordinary checkout/outbox. */
export const addMissedBill = createServerFn({ method: "POST" })
  .validator((value: unknown) => missedBillInput.parse(value))
  .handler(async ({ data }) => {
    try {
      const [{ verifyRelayCaller, serviceRest }, { resolveRelayScope }] = await Promise.all([
        import("@/core/api/pos-relay.server"),
        import("@/core/api/relay-policy.server"),
      ]);
      const scope = await resolveRelayScope(await verifyRelayCaller(data));
      if (scope.stale)
        return { ok: false as const, error: "Sign in again before saving this entry." };
      if (scope.role !== "admin" && scope.roleSlug !== "admin")
        return {
          ok: false as const,
          error: "Only an administrator can add a missed bill.",
          canEdit: true,
        };
      if (scope.storeId && scope.storeId.toLowerCase() !== data.storeId.toLowerCase())
        return {
          ok: false as const,
          error: "The missed bill must belong to this terminal/account branch.",
          canEdit: true,
        };
      if (!scope.staffUserId)
        return {
          ok: false as const,
          error: "A verified administrator account is required.",
          canEdit: true,
        };
      const {
        sessionToken: _session,
        accessToken: _access,
        terminalToken: _terminal,
        cashierToken: _cashier,
        deviceBindingProof: _binding,
        ...entry
      } = data;
      if (entry.checkoutVersion) {
        // Keep the original RPC paths for historical shift, stock and financial guards.
        const ready = await serviceRest("rpc/pos_missed_bill_options_v2", {
          method: "POST",
          body: JSON.stringify({ p_store: entry.storeId }),
        });
        const settings=ready.ok?missedBillOptions.parse(await ready.json()):null;
        if (settings?.storeId !== entry.storeId || (entry.checkoutVersion===3 && !settings.dailyNumbers))
          return {
            ok: false as const,
            error:
              "The missed-bill database upgrade or branch settings could not be verified. Retry after checking the connection.",
          };
      }
      const financial =
        !!scope.appUserId &&
        (await (await import("./financial-live-readiness.server")).financialLiveAdapterReady());
      const response = await serviceRest(
        financial
          ? "rpc/pos_live_financial_admin_add_missed_bill"
          : "rpc/pos_admin_add_missed_bill",
        {
          method: "POST",
          body: JSON.stringify({
            p_entry: entry,
            ...(financial ? { p_author: scope.appUserId } : { p_actor_id: scope.staffUserId }),
            p_terminal: scope.terminalId ?? null,
          }),
        },
      );
      if (!response.ok) {
        const text = await response.text();
        let code = "", message = "";
        try {
          const failure = JSON.parse(text);
          code = String(failure.code ?? "");
          message = String(failure.message ?? "");
        } catch {
          /* Unknown responses may represent an ambiguous commit. */
        }
        const error = code === "PGRST202"
          ? "The missed-bill database upgrade is not installed."
          : code === "42501" ? "Verify the administrator account and terminal branch."
          : code === "23505" ? "This bill may already exist. Check receipt history before retrying."
          : code === "P0001" && message ? message.slice(0, 300)
          : "Could not confirm the historical bill. Check history and retry the same entry.";
        return {
          ok: false as const,
          error,
          canEdit:
            code === "PGRST202" ||
            code === "P0001" ||
            code === "42501" ||
            /^(22|23)[0-9A-Z]{3}$/.test(code),
        };
      }
      const result = (await response.json()) as {
        saleId: string;
        receiptNo: string;
        sale: unknown;
        items: unknown[];
      };
      if (entry.checkoutVersion && !confirmedMissedBill(entry, scope.staffUserId, result))
        return {
          ok: false as const,
          error:
            "The saved receipt did not match this entry. Check history and retry only this same entry.",
        };
      return {
        ok: true as const,
        saleId: result.saleId,
        receiptNo: result.receiptNo,
        receiptJson: JSON.stringify({ sale: result.sale, items: result.items }),
      };
    } catch (error) {
      return {
        ok: false as const,
        error:
          error instanceof Error
            ? error.message.slice(0, 400)
            : "Could not save the missed bill. Connect and retry with the same entry.",
      };
    }
  });
