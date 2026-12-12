import { preserveApprovalMethods } from "./approval-credentials";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { RelayScope } from "@/core/api/relay-policy.server";
import type { CallerProof } from "./privileged-caller.server";

const proofFields = {
  sessionToken: z.string().max(400).optional(),
  cashierToken: z.string().max(2000).optional(),
  terminalToken: z.string().max(200).optional(),
  accessToken: z.string().max(4000).optional(),
};

const managedStaffRow = z.object({
  id: z.string(),
  auth_user_id: z.string().nullable(),
  user_id: z.string(),
  login_username: z.string().nullable().optional(),
  full_name: z.string(),
  email: z.string(),
  role: z.string(),
  role_slug: z.string().nullable(),
  store_id: z.string().nullable(),
  is_active: z.boolean(),
  permissions: z.record(z.string(), z.boolean()).nullable(),
  pin_length: z.number().nullable(),
  pin_set_at: z.string().nullable(),
  last_login_at: z.string().nullable(),
  created_at: z.string().nullable(),
});

async function requireStaffManager(data: CallerProof) {
  const { requireCallerScope } = await import("./privileged-caller.server");
  return requireCallerScope(data, { permission: "can_manage_staff" });
}

/** Staff administration grid, including PIN metadata but never a PIN hash. */
export const listManagedStaffAccounts = createServerFn({ method: "POST" })
  .validator((data: unknown) => z.object(proofFields).parse(data))
  .handler(async ({ data }) => {
    try {
      await requireStaffManager(data);
      const { serviceRest } = await import("@/core/api/pos-relay.server");
      const [response, rulesResponse] = await Promise.all([serviceRest(
        "app_users?select=id,auth_user_id,user_id,login_username,full_name,email,role,role_slug,store_id,is_active,permissions,pin_length,pin_set_at,last_login_at,created_at&order=full_name.asc",
      ), serviceRest("authorization_actions?select=*")]);
      if (!response.ok) throw new Error("Staff accounts could not be loaded.");
      const rows = z.array(managedStaffRow).parse(await response.json());
      if (!rulesResponse.ok) throw new Error("Approval rules could not be loaded.");
      const { normalizeRule } = await import("./authorization");
      const { approvalPinEligible } = await import("./approval-pin-eligibility");
      const rules = ((await rulesResponse.json()) as Record<string, unknown>[]).map(normalizeRule);
      const { staffAuthIdentityStatuses } = await import("./staff-admin.server");
      const identities = await staffAuthIdentityStatuses(rows.flatMap(row => row.auth_user_id ? [row.auth_user_id] : []));
      return {
        ok: true as const,
        rows: rows.map((row) => {
          const identity = row.auth_user_id ? identities.get(row.auth_user_id.toLowerCase()) : undefined;
          const authLogin = identity?.status === "linked" ? identity.lastSignInAt : null;
          return {
            ...row,
            auth_link_status: identity?.status ?? (row.auth_user_id ? "unverified" as const : null),
            email_confirmed: identity?.status === "linked" ? identity.emailConfirmed : null,
            last_login_at: authLogin && (!row.last_login_at || Date.parse(authLogin) > Date.parse(row.last_login_at)) ? authLogin : row.last_login_at,
            approval_pin_eligible: approvalPinEligible(rules, {
              userId: row.user_id,
              role: row.role_slug || row.role,
              storeId: row.store_id ?? "",
              active: row.is_active,
            }),
          };
        }),
      };
    } catch (error) {
      return { ok: false as const, error: (error as Error).message, rows: [] };
    }
  });

export const setManagedStaffPermissions = createServerFn({ method: "POST" })
  .validator((data: unknown) =>
    z
      .object({
        ...proofFields,
        userId: z.string().min(2).max(160),
        permissions: z.record(z.string(), z.boolean()),
      })
      .parse(data),
  )
  .handler(async ({ data }) => {
    try {
      const actor = await requireStaffManager(data);
      const { serviceRest } = await import("@/core/api/pos-relay.server");
      const permissions = preserveApprovalMethods(data.permissions, null);
      const response = await serviceRest("rpc/approval_token_state", {
        method: "POST",
        body: JSON.stringify({ p_op: "permissions", p_user_id: data.userId, p_secret: JSON.stringify(permissions) }),
      });
      if (!response.ok) throw new Error((await response.text()).slice(0, 300));
      await audit({
        actor,
        actionType: "staff.permissions_updated",
        entityAffected: "app_users",
        entityId: data.userId,
        newValue: { permissions: data.permissions },
      });
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, error: (error as Error).message };
    }
  });

/**
 * Records a supervisor action in the permanent edit history. Written with the
 * internal service key so the entry cannot be altered or skipped by a till.
 */
async function audit(entry: {
  actor: RelayScope;
  actionType: string;
  entityAffected: string;
  entityId: string;
  oldValue?: unknown;
  newValue?: unknown;
}) {
  const { writeSystemAudit } = await import("./system-audit.server");
  await writeSystemAudit({
    actorId: entry.actor.staffUserId ?? entry.actor.label,
    actorName: entry.actor.actorName ?? entry.actor.label,
    actorRole: entry.actor.roleSlug ?? entry.actor.role ?? entry.actor.kind,
    actionType: entry.actionType,
    entityAffected: entry.entityAffected,
    entityId: entry.entityId,
    oldValue: entry.oldValue,
    newValue: entry.newValue,
  });
}

/** Create or update a staff member and the account behind them. */
export const saveStaffAccount = createServerFn({ method: "POST" })
  .validator((data: unknown) =>
    z
      .object({
        ...proofFields,
        displayName: z.string().trim().min(1).max(120),
        username: z.string().min(2).max(160),
        pin: z.string().min(4).max(32).optional(),
        password: z.string().min(8).max(200).optional(),
        authorizationPin: z
          .string()
          .regex(/^\d{4,6}$/)
          .optional(),
        branchId: z.string().max(60).nullable().optional(),
        roleSlug: z.string().min(2).max(60),
        baseRole: z.enum(["admin", "manager", "staff"]),
        permissions: z.record(z.string(), z.boolean()),
        active: z.boolean(),
      })
      .parse(data),
  )
  .handler(async ({ data }): Promise<{ ok: true; emailWarning?: string } | { ok: false; error: string }> => {
    try {
      const actor = await requireStaffManager(data);
      if (data.authorizationPin && ((actor.roleSlug !== "admin" && actor.role !== "admin") || !data.active)) {
        throw new Error("Only administrators can set approval PINs for active accounts");
      }
      const mod = await import("./staff-admin.server");
      const result = await mod.provisionStaffAccount({
        displayName: data.displayName,
        username: data.username,
        pin: data.pin ?? "",
        password: data.password ?? "",
        authorizationPin: data.authorizationPin,
        branchId: data.branchId ?? null,
        roleSlug: data.roleSlug,
        baseRole: data.baseRole,
        permissions: data.permissions,
        active: data.active,
      });
      await audit({
        actor,
        actionType: "staff.account_created",
        entityAffected: "app_users",
        entityId: data.username,
        newValue: {
          displayName: data.displayName,
          roleSlug: data.roleSlug,
          baseRole: data.baseRole,
          branchId: data.branchId ?? null,
          active: data.active,
        },
      });
      return { ok: true, emailWarning: result.emailWarning };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

/** Switch a staff account on or off. */
export const setStaffAccountActive = createServerFn({ method: "POST" })
  .validator((data: unknown) =>
    z
      .object({
        ...proofFields,
        username: z.string().min(2).max(160),
        active: z.boolean(),
      })
      .parse(data),
  )
  .handler(async ({ data }): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      const actor = await requireStaffManager(data);
      const mod = await import("./staff-admin.server");
      await mod.setStaffActive(data.username, data.active);
      await audit({
        actor,
        actionType: data.active ? "staff.account_enabled" : "staff.account_disabled",
        entityAffected: "app_users",
        entityId: data.username,
        newValue: { active: data.active },
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

/**
 * Public by necessity: a till has no session yet when someone taps their PIN.
 * The PIN itself is the credential and is checked against the stored hash
 * before anything is created or changed.
 */
export const preparePinSignIn = createServerFn({ method: "POST" })
  .validator((data: unknown) =>
    z
      .object({
        username: z.string().min(2).max(120),
        pin: z.string().min(4).max(32),
      })
      .parse(data),
  )
  .handler(
    async ({ data }): Promise<{ ok: true; email: string } | { ok: false; error: string }> => {
      try {
        const { beginPinRequest, finishPinRequest } = await import("./pin-request-throttle.server");
        const attempt = await beginPinRequest();
        if (attempt.locked) return { ok: false, error: "Too many wrong PINs. Try again later." };
        const mod = await import("./staff-admin.server");
        const result = await mod.ensurePinAccount(data.username, data.pin);
        if (result.ok || result.error === "Invalid username or PIN")
          await finishPinRequest(attempt.key, result.ok);
        return result;
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  );

/** The sign-in grid for a till: active staff who hold a PIN. */
export const listTerminalStaffAccounts = createServerFn({ method: "POST" })
  .validator((data: unknown) =>
    z
      .object({
        storeId: z.string().max(60).nullable().optional(),
        terminalToken: z.string().min(10).max(200),
        deviceBindingProof: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
      })
      .parse(data),
  )
  .handler(async ({ data }) => {
    try {
      const { verifyRelayCaller } = await import("@/core/api/pos-relay.server");
      const caller = await verifyRelayCaller({ terminalToken: data.terminalToken, deviceBindingProof:data.deviceBindingProof });
      if (caller.kind !== "terminal" || !caller.terminalId)
        return { ok: false as const, error: "An active terminal is required", staff: [] };
      if (data.storeId && caller.storeId && data.storeId !== caller.storeId)
        return { ok: false as const, error: "This terminal belongs to another branch", staff: [] };
      const mod = await import("./staff-admin.server");
      const staff = await mod.listTerminalStaff(caller.storeId ?? null);
      return { ok: true as const, staff };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message, staff: [] };
    }
  });

/** One-off catch-up for tills that still have old cashier-only records. */
export const migrateCashiersToAccounts = createServerFn({ method: "POST" })
  .validator((data: unknown) => z.object(proofFields).parse(data))
  .handler(
    async ({ data }): Promise<{ ok: true; migrated: number } | { ok: false; error: string }> => {
      try {
        await requireStaffManager(data);
        const mod = await import("./staff-admin.server");
        const res = await mod.migrateLegacyCashiers();
        return { ok: true, ...res };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  );

/** Update profile fields and optionally replace the credential. */
export const updateStaffAccount = createServerFn({ method: "POST" })
  .validator((data: unknown) =>
    z
      .object({
        ...proofFields,
        username: z.string().min(2).max(160),
        loginUsername: z.string().trim().min(2).max(160).optional(),
        email: z.string().trim().max(254).optional(),
        displayName: z.string().trim().min(1).max(120),
        branchId: z.string().max(60).nullable(),
        roleSlug: z.string().min(2).max(60),
        baseRole: z.enum(["admin", "manager", "staff"]),
        active: z.boolean(),
        credential: z.string().max(200).optional(),
      })
      .parse(data),
  )
  .handler(async ({ data }): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      const actor = await requireStaffManager(data);
      const mod = await import("./staff-admin.server");
      const before = await mod.readStaffSnapshot(data.username);
      if (!data.active && actor.staffUserId?.toLowerCase() === data.username.trim().toLowerCase())
        throw new Error("You cannot disable the account currently signed in.");
      await mod.updateStaffProfile(data);
      await audit({
        actor,
        actionType: "staff.account_updated",
        entityAffected: "app_users",
        entityId: data.username,
        oldValue: before,
        newValue: {
          displayName: data.displayName,
          loginUsername: data.loginUsername,
          email: data.email,
          roleSlug: data.roleSlug,
          baseRole: data.baseRole,
          branchId: data.branchId,
          active: data.active,
          credentialChanged: Boolean(data.credential),
        },
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

/** Permanently remove an inactive account after server-side safety checks. */
export const deleteStaffAccount = createServerFn({ method: "POST" })
  .validator((data: unknown) =>
    z
      .object({
        ...proofFields,
        username: z.string().min(2).max(160),
      })
      .parse(data),
  )
  .handler(async ({ data }): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      const actor = await requireStaffManager(data);
      const mod = await import("./staff-admin.server");
      const removed = await mod.readStaffSnapshot(data.username);
      await mod.permanentlyDeleteStaff(data.username, {
        accessToken: data.accessToken,
        staffUserId: actor.staffUserId,
      });
      await audit({
        actor,
        actionType: "staff.account_deleted",
        entityAffected: "app_users",
        entityId: data.username,
        oldValue: removed,
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

export const resendStaffConfirmation = createServerFn({ method: "POST" })
  .validator((data: unknown) => z.object({ ...proofFields, username: z.string().min(2).max(160) }).parse(data))
  .handler(async ({ data }) => {
    try {
      const actor = await requireStaffManager(data);
      const { sendStaffConfirmation } = await import("./staff-admin.server");
      await sendStaffConfirmation(data.username);
      await audit({ actor, actionType: "staff.verification_requested", entityAffected: "app_users", entityId: data.username });
      return { ok: true as const };
    } catch (error) { return { ok: false as const, error: (error as Error).message }; }
  });
