import { alignVerifiedScopeIds } from "@/lib/verified-scope-ids";
import { sameBranchId } from "@/lib/branch-id";
import { readAdoptionAccounts } from "@/lib/desktop-adoption-availability.server";
import { currentRelayRequestContext } from "@/core/api/relay-request-context.server";
/**
 * Server-side authorisation for the POS write relay.
 *
 * The relay commits with the central service key, which bypasses every row
 * rule. That is unavoidable — a PIN cashier has no account on the central
 * database — so this module re-applies, in the server, exactly what the row
 * rules would have applied to a directly-authenticated staff member:
 *
 *   1. the caller's branch is resolved from their proof, never from the body;
 *   2. every row and every match is pinned to that branch;
 *   3. sensitive columns are re-checked against the caller's permissions.
 *
 * A caller who cannot be scoped writes nothing.
 */
import { serviceRest } from "@/core/api/pos-relay.server";
import type { RelayOp } from "@/core/api/pos-relay.server";
import { claimsFromPayload, normalisePermissions } from "@/core/api/relay-claims.server";
import { normalizeProductLifecycle } from "@/lib/product-status-permissions";
import { managementDeviceAllowed } from "@/lib/management-device-access";
import type { CallerClaims } from "@/core/api/relay-claims.server";

export type RelayScope = {
  /** Device-bound, read-only replication; never used for business writes. */
  managementReplica?: boolean;
  managementDevice?: boolean;
  managementMobileDevice?: boolean;
  kind: "cashier" | "terminal" | "staff";
  label: string;
  storeId: string | null;
  role: string | null;
  roleSlug: string | null;
  permissions: Record<string, boolean>;
  /** Admin / manager: allowed to write across branches. */
  isSupervisor: boolean;
  /** Who is acting: app_users.user_id, used for attribution only. */
  staffUserId?: string | null;
  /** Immutable account identity from the freshly fetched row, never a claim. */
  appUserId?: string | null;
  /** Human name written onto rows so attribution is server-truth. */
  actorName?: string | null;
  terminalId?: string | null;
  /** A fixed terminal or assigned management account cannot cross its branch. */
  branchRestricted?: boolean;
  /** Claims answered the question but no account row backed them up. */
  stale?: boolean;
};

export type RelayDenial = {
  ok: false;
  code:
    "TABLE_FORBIDDEN" | "STORE_FORBIDDEN" | "PERMISSION_DENIED" | "SCOPE_MISSING" | "SCOPE_STALE";
  error: string;
};

/** Tables the relay may write, and the column that carries the branch. */
const STORE_COLUMN: Record<string, string> = {
  sales: "store_id",
  shifts: "store_id",
  shift_notifications: "store_id",
  shift_sessions: "store_id",
  held_orders: "store_id",
  bookings: "store_id",
  drawer_events: "store_id",
  stock_adjustments: "store_id",
  stock_count_drafts: "store_id",
  sku_audit: "store_id",
  purchase_orders: "store_id",
  whatsapp_queue: "store_id",
  payment_transactions: "store_id",
  item_activity_logs: "store_id",
  // Branch trading rules. The branch column is the row's own key, so a till
  // can only ever write its own branch's rules; supervisors reach any branch.
  pos_store_settings: "store_id",
  authorization_requests: "store_id",
  authorization_log: "store_id",
  record_edits: "store_id",
  activity_events: "store_id",
  entity_status_history: "store_id",
  member_verifications: "store_id",
};

/** Child rows carry no branch of their own; their parent decides. */
const PARENT_OF: Record<string, { table: string; fk: string; parentStoreColumn: string }> = {
  sale_items: { table: "sales", fk: "sale_id", parentStoreColumn: "store_id" },
  booking_payments: { table: "bookings", fk: "booking_id", parentStoreColumn: "store_id" },
  purchase_order_items: { table: "purchase_orders", fk: "po_id", parentStoreColumn: "store_id" },
  stock_transfer_items: {
    table: "stock_transfers",
    fk: "transfer_id",
    parentStoreColumn: "from_store_id",
  },
};

/** Global catalogue tables: no branch, but permission-gated columns. */
const GLOBAL_TABLES = new Set([
  "payment_types",
  "products",
  "members",
  "audit_logs",
  "public_flags",
  "authorization_actions",
  "pos_settings",
  "settings_overrides",
  "settings_locks",
  "promotions",
  "coupon_campaigns",
  "suppliers",
]);

/** Both ends of a transfer may write it. */
const TRANSFER_TABLE = "stock_transfers";

/**
 * The branch registry itself. Its branch column is the row's own `id`, so it
 * cannot go through the ordinary store-pinning path: a supervisor may create
 * or edit any branch, and everyone else may only touch their own row.
 */
const STORES_TABLE = "stores";
const SCOPED_SETTINGS_TABLE = "settings_scoped";

/**
 * Who did it. These columns are written from the proven caller and any value
 * the till sent is discarded, so a receipt can never name another cashier.
 */
type ActorColumns = { id?: string; name?: string; role?: string };
const ACTOR_COLUMNS: Record<string, ActorColumns> = {
  sales: { id: "cashier_id", name: "cashier_name" },
  shift_sessions: { id: "staff_id", name: "staff_name", role: "role" },
  drawer_events: { id: "staff_id", name: "staff_name", role: "role" },
  stock_adjustments: { id: "staff_id", name: "staff_name", role: "role" },
  stock_count_drafts: { id: "staff_id", name: "staff_name" },
  sku_audit: { id: "staff_id", name: "staff_name", role: "role" },
  bookings: { name: "cashier" },
  held_orders: { name: "held_by" },
  purchase_orders: { name: "operator_name" },
  // The audit trail carries no branch column, so the only thing worth
  // pinning is who acted — never the name the till chose to send.
  audit_logs: { id: "user_id", name: "user_name" },
};

/** Shift rows record who opened and, later, who closed. */
const SHIFT_OPEN: ActorColumns = {
  id: "opened_by_staff_id",
  name: "opened_by_name",
  role: "opened_by_role",
};
const SHIFT_CLOSE: ActorColumns = {
  id: "closed_by_staff_id",
  name: "closed_by_name",
  role: "closed_by_role",
};

/** column -> permission flag required to set it. */
const COLUMN_PERMISSIONS: Record<string, Record<string, string>> = {
  products: {
    selling_price: "can_edit_product_price",
    cost_price: "can_edit_product_price",
    ecom_price: "can_edit_product_price",
    landing_pct: "can_edit_product_price",
    reorder_level: "can_edit_product_details",
    stock_quantity: "can_adjust_stock",
    stock_by_store: "can_adjust_stock",
  },
  members: {
    tier_id: "can_edit_member_points",
    loyalty_points: "can_edit_member_points",
    total_spent: "can_edit_member_points",
  },
  sales: {
    is_refunded: "can_process_refund",
    discount_amount: "can_give_discount",
    payment_type: "can_edit_tenders",
  },
  sale_items: {
    discount_percent: "can_give_discount",
    discount_amount: "can_give_discount",
  },
  purchase_orders: { total_cost: "can_receive_purchase_order" },
  purchase_order_items: { cost_price: "can_receive_purchase_order" },
};

/** Whole-table gates for a given operation kind. */
const TABLE_PERMISSIONS: Record<string, { write?: string; remove?: string }> = {
  payment_types: { write: "can_access_pos_settings", remove: "can_access_pos_settings" },
  purchase_orders: { write: "can_receive_purchase_order" },
  purchase_order_items: { write: "can_receive_purchase_order" },
  stock_adjustments: { write: "can_adjust_stock" },
  stock_count_drafts: { write: "can_adjust_stock", remove: "can_adjust_stock" },
  sales: { write: "can_process_sale", remove: "can_void_item" },
  sale_items: { write: "can_process_sale", remove: "can_void_item" },
  members: { write: "can_add_member" },
  // Only an account allowed into POS settings may change trading rules.
  pos_store_settings: { write: "can_access_pos_settings", remove: "can_access_pos_settings" },
  authorization_actions: { write: "can_access_pos_settings", remove: "can_access_pos_settings" },
  pos_settings: { write: "can_access_pos_settings", remove: "can_access_pos_settings" },
  settings_overrides: { write: "can_access_pos_settings", remove: "can_access_pos_settings" },
  settings_locks: { write: "can_access_pos_settings", remove: "can_access_pos_settings" },
  public_flags: { write: "can_access_pos_settings", remove: "can_access_pos_settings" },
  promotions: { write: "can_manage_promotions", remove: "can_manage_promotions" },
  coupon_campaigns: { write: "can_manage_promotions", remove: "can_manage_promotions" },
  suppliers: { write: "can_receive_purchase_order", remove: "can_receive_purchase_order" },
  settings_scoped: { write: "can_edit_product_price" },
};

export const RELAY_WRITABLE_TABLES = new Set([
  ...Object.keys(STORE_COLUMN),
  ...Object.keys(PARENT_OF),
  ...GLOBAL_TABLES,
  TRANSFER_TABLE,
  STORES_TABLE,
  SCOPED_SETTINGS_TABLE,
]);

const deny = (code: RelayDenial["code"], error: string): RelayDenial => ({
  ok: false,
  code,
  error,
});

type AppUserRow = {
  id?: string | null;
  user_id?: string | null;
  full_name?: string | null;
  store_id?: string | null;
  role?: string | null;
  role_slug?: string | null;
  permissions?: unknown;
  is_active?: boolean | null;
};

const SELECT_APP_USER = "select=id,user_id,full_name,store_id,role,role_slug,permissions,is_active";

/**
 * Cloudflare network I/O belongs to the request that started it. Only calls
 * from that request may share a pending lookup. Every later read rechecks
 * authority so account or permission changes take effect.
 */
const userLookupsByRequest = new WeakMap<object, Map<string, Promise<AppUserRow | null>>>();

function requestUserLookups() {
  const request = currentRelayRequestContext();
  if (!request) return undefined;
  let lookups = userLookupsByRequest.get(request);
  if (!lookups) {
    lookups = new Map();
    userLookupsByRequest.set(request, lookups);
  }
  return lookups;
}

async function fetchAppUser(filter: string, strictAvailability = false): Promise<AppUserRow | null> {
  const userLookups = requestUserLookups();
  const key = strictAvailability ? `adoption:${filter}` : filter;
  const pending = userLookups?.get(key);
  if (pending) return pending;
  const lookup = (async () => {
    const read = () => serviceRest(`app_users?${filter}&${SELECT_APP_USER}&limit=1`);
    let rows: AppUserRow[];
    if (strictAvailability) rows = await readAdoptionAccounts(read);
    else {
      const res = await read();
      if (!res.ok) return null;
      rows = (await res.json()) as AppUserRow[];
    }
    const row = rows[0];
    return !row || row.is_active !== true ? null : row;
  })();
  userLookups?.set(key, lookup);
  try { return await lookup; }
  finally { userLookups?.delete(key); }
}

const supervisorRole = (role: string | null, slug: string | null) =>
  role === "admin" || role === "manager" || slug === "admin" || slug === "supervisor";

/** Resolve current account authority using only a verified subject. */
export async function resolveRelayScope(caller: {
  kind: "cashier" | "terminal" | "staff";
  label: string;
  storeId?: string | null;
  staffUserId?: string | null;
  email?: string | null;
  authUserId?: string | null;
  claims?: CallerClaims | null;
  terminalId?: string | null;
  managementDevice?: boolean;
  managementMobileDevice?: boolean;
}, options: { strictAvailability?: boolean } = {}): Promise<RelayScope> {
  // Authenticated claims identify a token, not current account authority.
  // In particular, Supabase user_metadata is editable by the account holder.
  let row: AppUserRow | null = null;
  if (caller.authUserId) {
    row = await fetchAppUser(`auth_user_id=eq.${encodeURIComponent(caller.authUserId)}`, options.strictAvailability);
  } else if (caller.kind !== "terminal" && caller.staffUserId) {
    row = await fetchAppUser(`user_id=eq.${encodeURIComponent(caller.staffUserId)}`, options.strictAvailability);
  }
  const role = row?.role ?? null;
  const roleSlug = row?.role_slug ?? null;
  const permissions = row ? normalisePermissions(row.permissions) : {};
  if (caller.managementDevice && (!row || !managementDeviceAllowed({ role, roleSlug, permissions }, caller.managementMobileDevice === true)))
    throw new Error(caller.managementMobileDevice
      ? "This account is not permitted to sign in on management phones or tablets"
      : "This account is not permitted to sign in on management computers; ask an administrator or supervisor to review device access");
  const branchMismatch = !!(
    row?.store_id &&
    caller.storeId &&
    !sameBranchId(row.store_id, caller.storeId)
  );
  if (branchMismatch) throw new Error("This account is assigned to a different branch");
  if (!row && caller.kind !== "terminal") throw new Error("Active staff account required");
  return {
    kind: caller.kind,
    label: caller.label,
    storeId: row?.store_id ?? caller.storeId ?? null,
    role,
    roleSlug,
    permissions,
    isSupervisor: !!row && supervisorRole(role, roleSlug),
    staffUserId: row?.user_id ?? null,
    appUserId: typeof row?.id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(row.id)?row.id.toLowerCase():null,
    actorName: row?.full_name ?? caller.label ?? null,
    terminalId: caller.terminalId ?? null,
    ...(caller.managementDevice ? { managementDevice: true } : {}),
    ...(caller.managementMobileDevice ? { managementMobileDevice: true } : {}),
    branchRestricted: Boolean(caller.terminalId && (row?.store_id || caller.storeId)),
    stale: branchMismatch || (!row && caller.kind !== "terminal"),
  };
}

/** Re-export so callers can build a scope from a verified token payload. */
export { claimsFromPayload };

const allowed = (scope: RelayScope, flag: string | undefined) =>
  !flag || scope.role === "admin" || scope.roleSlug === "admin" || scope.permissions[flag] === true;

async function parentStore(child: string, id: unknown): Promise<string | null | undefined> {
  const parent = PARENT_OF[child];
  if (!parent || id === undefined || id === null) return undefined;
  const res = await serviceRest(
    `${parent.table}?id=eq.${encodeURIComponent(String(id))}&select=${parent.parentStoreColumn}&limit=1`,
  );
  if (!res.ok) return undefined;
  const rows = (await res.json()) as Record<string, unknown>[];
  const row = rows[0];
  if (!row) return undefined;
  const value = row[parent.parentStoreColumn];
  return value === null || value === undefined ? null : String(value);
}

export const canCrossBranches = (scope: RelayScope) => scope.isSupervisor && !scope.branchRestricted;

const visibleStore = (scope: RelayScope, storeId: string | null | undefined) =>
  canCrossBranches(scope) || (!!storeId && storeId === scope.storeId);

function canonicalJsonValue(value: unknown): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return canonicalJsonValue(JSON.parse(trimmed));
      } catch {
        // Ordinary tender labels remain strings.
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalJsonValue(item)]),
    );
  }
  return value ?? null;
}

const sameJsonValue = (left: unknown, right: unknown) =>
  JSON.stringify(canonicalJsonValue(left)) === JSON.stringify(canonicalJsonValue(right));

const PRODUCT_FIELD_PERMISSIONS: Readonly<Record<string, string>> = {
  selling_price: "can_edit_product_price",
  cost_price: "can_edit_product_price",
  ecom_price: "can_edit_product_price",
  landing_pct: "can_edit_product_price",
  name: "can_edit_product_details",
  sku: "can_edit_product_details",
  barcode: "can_edit_product_details",
  category: "can_edit_product_details",
  sub_category: "can_edit_product_details",
  product_group: "can_edit_product_details",
  brand: "can_edit_product_details",
  unit: "can_edit_product_details",
  packs: "can_edit_product_details",
  reorder_level: "can_edit_product_details",
  tax_rate: "can_edit_product_details",
  barcode_aliases: "can_link_product_barcode",
  barcode_variants: "can_link_product_barcode",
  ecom_visible: "can_publish_product",
  stock_quantity: "can_adjust_stock",
  stock_by_store: "can_adjust_stock",
};

const PRODUCT_GUARD_COLUMNS = [
  "id",
  ...Object.keys(PRODUCT_FIELD_PERMISSIONS),
  "is_archived",
] as const;

/**
 * Product writes use the service role in the relay, so the database trigger
 * cannot see the cashier's identity. Reapply the same granular permission
 * comparison here against the stored row before any service-role write.
 */
async function authorizeProductOp(
  op: RelayOp,
  scope: RelayScope,
): Promise<{ ok: true; op: RelayOp } | RelayDenial> {
  if (op.kind === "update" && Object.hasOwn(op.match, "cost_price")) {
    if (!["can_view_inventory", "can_bulk_edit_products", "can_edit_product_price", "can_view_cost_margin"]
      .every(flag => allowed(scope, flag)))
      return deny("PERMISSION_DENIED", "Bulk purchase cost permission is required.");
    const next = op.values.cost_price;
    if (typeof op.match.id !== "string" || !op.match.id.trim() || !Number.isFinite(op.match.cost_price) ||
        Object.keys(op.match).length !== 2 || Object.keys(op.values).length !== 1 ||
        typeof next !== "number" || !Number.isFinite(next) || next <= 0 || Math.round(next * 100) / 100 !== next)
      return deny("PERMISSION_DENIED", "Review the selected product and purchase cost again.");
  }
  const management = scope.managementDevice === true || (!scope.terminalId && scope.kind === "staff");
  if (!management && op.kind !== "delete") {
    const strip = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([key]) => !["ecom_price", "ecom_visible", "ecom_enabled", "is_published"].includes(key)));
    op = op.kind === "update" ? { ...op, values: strip(op.values) } : { ...op, rows: op.rows.map(strip) };
  }
  if (management && (scope.role === "admin" || scope.roleSlug === "admin")) return { ok: true, op };
  if (op.kind === "delete") {
    if (
      scope.permissions.can_bulk_edit_products !== true &&
      scope.permissions.can_merge_products !== true
    )
      return deny("PERMISSION_DENIED", "Your account cannot permanently remove products.");
    return { ok: true, op };
  }

  const payloads = op.kind === "update" ? [op.values] : op.rows;
  try { payloads.forEach(normalizeProductLifecycle); }
  catch { return deny("PERMISSION_DENIED", "Product status must be a boolean."); }
  const ids = [
    ...new Set(
      (op.kind === "update" ? [op.match["id"]] : payloads.map((row) => row["id"]))
        .filter((id) => id != null && String(id))
        .map(String),
    ),
  ];
  const existing = new Map<string, Record<string, unknown>>();
  if (ids.length) {
    const encoded = ids.map((id) => encodeURIComponent(id)).join(",");
    const response = await serviceRest(
      `products?id=in.(${encoded})&select=${PRODUCT_GUARD_COLUMNS.join(",")}`,
    );
    if (!response.ok)
      return deny("PERMISSION_DENIED", "The existing product could not be verified — try again.");
    for (const row of (await response.json()) as Record<string, unknown>[]) {
      if (row["id"] != null) existing.set(String(row["id"]), row);
    }
  }

  for (const payload of payloads) {
    const id = String(payload["id"] ?? (op.kind === "update" ? op.match["id"] : "") ?? "");
    const before = existing.get(id);
    if (!before) {
      if (!allowed(scope, "can_add_new_product"))
        return deny("PERMISSION_DENIED", "Your account cannot add products.");
      if (!management) payload.ecom_visible = false;
      continue;
    }
    if (payload.ecom_price !== undefined && !sameJsonValue(payload.ecom_price, before.ecom_price) && !allowed(scope, "can_publish_product"))
      return deny("PERMISSION_DENIED", "Publishing permission is required to edit e-commerce prices.");
    for (const [column, permission] of Object.entries(PRODUCT_FIELD_PERMISSIONS)) {
      if (
        payload[column] !== undefined &&
        !sameJsonValue(payload[column], before[column]) &&
        !allowed(scope, permission)
      )
        return deny("PERMISSION_DENIED", `Your account cannot change "${column}".`);
    }
    if (
      payload["is_archived"] !== undefined &&
      !sameJsonValue(payload["is_archived"], before["is_archived"])
    ) {
      const permission = payload["is_archived"] ? "can_archive_product" : "can_restore_product";
      if (!allowed(scope, permission))
        return deny("PERMISSION_DENIED", "Your account cannot change product archive status.");
    }
  }
  return { ok: true, op };
}

/** A cashier may create a sale with tenders, but cannot change tenders later. */
async function upsertChangesExistingTender(rows: Record<string, unknown>[]): Promise<boolean> {
  for (const row of rows) {
    if (row["payment_type"] === undefined && row["payments"] === undefined) continue;
    const id = String(row["id"] ?? "").trim();
    if (!id) return true;
    const response = await serviceRest(
      `sales?id=eq.${encodeURIComponent(id)}&select=id,payment_type,payments&limit=1`,
    );
    if (!response.ok) return true;
    const existing = ((await response.json()) as Record<string, unknown>[])[0];
    if (!existing) continue;
    if (
      (row["payment_type"] !== undefined &&
        !sameJsonValue(row["payment_type"], existing["payment_type"])) ||
      (row["payments"] !== undefined && !sameJsonValue(row["payments"], existing["payments"]))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Apply the branch and permission rules to one queued operation, returning a
 * rewritten operation that is safe to run with service rights.
 */
export async function authorizeRelayOp(
  op: RelayOp,
  scope: RelayScope,
  /** ids inserted earlier in the same request, so child-first pushes work. */
  batchIds?: Map<string, Set<string>>,
): Promise<{ ok: true; op: RelayOp } | RelayDenial> {
  op = alignVerifiedScopeIds(op, scope);
  if (!RELAY_WRITABLE_TABLES.has(op.table))
    return deny("TABLE_FORBIDDEN", `"${op.table}" cannot be synced`);

  if (!scope.isSupervisor && !scope.storeId)
    return deny("SCOPE_MISSING", "This till is not assigned to a branch — sign in again.");
  const settingsAdmin = scope.role === "admin" || scope.roleSlug === "admin";
  if (["pos_settings", "public_flags", "payment_types"].includes(op.table) && !settingsAdmin)
    return deny("PERMISSION_DENIED", "Global settings require an administrator.");
  if (["settings_overrides", "settings_locks"].includes(op.table))
    return authorizeSettingsMutation(op, scope);
  if (
    op.table === SCOPED_SETTINGS_TABLE &&
    (op.kind === "insert" || op.kind === "upsert") &&
    op.rows.some((row) => String(row.key ?? "").startsWith("pos_field:"))
  ) {
    if (!settingsAdmin || scope.kind === "terminal" || scope.stale)
      return deny("PERMISSION_DENIED", "Global settings require a verified administrator.");
    if (
      !op.rows.every(
        (row) =>
          row.scope === "GLOBAL" &&
          row.scope_id === "" &&
          /^pos_field:[a-z][a-z0-9_]*$/.test(String(row.key ?? "")) &&
          Object.prototype.hasOwnProperty.call(row, "value"),
      )
    )
      return deny(
        "PERMISSION_DENIED",
        "Only complete global POS settings fields may be saved together.",
      );
    const rows = op.rows.map((row) => ({
      scope: "GLOBAL",
      scope_id: "",
      key: row.key,
      value: row.value,
      is_overridden: true,
      updated_by: scope.staffUserId ?? scope.actorName ?? null,
    }));
    return {
      ok: true,
      op: { ...op, rows, ...(op.kind === "upsert" ? { onConflict: "scope,scope_id,key" } : {}) },
    };
  }

  if (scope.stale && !scope.isSupervisor)
    return deny(
      "SCOPE_STALE",
      "Your account details could not be confirmed — sign in again to refresh them.",
    );

  const isAdmin = scope.role === "admin" || scope.roleSlug === "admin";
  if (op.table === "sales" && !isAdmin && scope.kind !== "terminal") {
    const rows =
      op.kind === "insert" || op.kind === "upsert"
        ? op.rows
        : op.kind === "update"
          ? [op.values]
          : [];
    if (rows.some((row) => String(row.original_bill_number ?? "").startsWith("OLDPOS:")))
      return deny("PERMISSION_DENIED", "Only an administrator can enter an old POS exchange.");
  }
  if (op.table === "held_orders" && !isAdmin && scope.kind !== "terminal") {
    const rows =
      op.kind === "insert" || op.kind === "upsert"
        ? op.rows
        : op.kind === "update"
          ? [op.values]
          : [];
    if (op.kind === "delete")
      return deny("PERMISSION_DENIED", "Cancel the held bill instead of deleting it.");
    for (const row of rows) {
      const state = row.status ?? "held";
      const bookingId = String(row.note ?? "").startsWith("booking:")
        ? String(row.note).slice(8)
        : null;
      const bookingConversion =
        state === "completed" &&
        bookingId &&
        allowed(scope, "can_create_booking") &&
        batchIds?.get("bookings")?.has(bookingId);
      const permitted =
        bookingConversion ||
        (state === "cancelled"
          ? allowed(scope, "can_discard_held_order") || allowed(scope, "can_void_cart")
          : state === "draft"
            ? allowed(scope, "can_process_sale") || allowed(scope, "can_reopen_held_order")
            : allowed(scope, "can_hold_cart") ||
              (String(row.note ?? "").startsWith("session-draft:") &&
                allowed(scope, "can_process_sale")));
      if (!permitted || (state === "completed" && !bookingConversion))
        return deny(
          "PERMISSION_DENIED",
          "Permission is required for this draft or held bill action.",
        );
    }
  }
  if (op.table === "products") {
    const productAccess = await authorizeProductOp(op, scope);
    if (!productAccess.ok) return productAccess;
  }
  let saleTenderCorrection = false;
  if (op.table === "sales" && !isAdmin) {
    saleTenderCorrection =
      (op.kind === "update" &&
        (op.values["payment_type"] !== undefined || op.values["payments"] !== undefined)) ||
      ((op.kind === "insert" || op.kind === "upsert") && (await upsertChangesExistingTender(op.rows)));
    if (saleTenderCorrection) {
      return deny("PERMISSION_DENIED", "Only an administrator can correct a completed payment.");
    }
  }
  if (op.table === "record_edits" && !isAdmin) {
    return deny("PERMISSION_DENIED", "Only an administrator can write correction history.");
  }

  if (op.table === "authorization_requests" && !scope.isSupervisor) {
    if (op.kind !== "insert" && op.kind !== "upsert")
      return deny("PERMISSION_DENIED", "Only a supervisor can change an authorization decision.");
    op = {
      ...op,
      rows: op.rows.map((row) => ({
        ...row,
        status: "pending",
        decided_by: null,
        decided_by_name: null,
        decided_at: null,
        decision_note: null,
        approved_amount: null,
        approved_payload: {},
        consumed_at: null,
      })),
    } as RelayOp;
  }

  const appendOnlyTables = new Set([
    "authorization_log",
    "record_edits",
    "activity_events",
    "entity_status_history",
    "member_verifications",
    "shift_notifications",
  ]);
  if (appendOnlyTables.has(op.table) && op.kind !== "insert" && op.kind !== "upsert")
    return deny("PERMISSION_DENIED", `"${op.table}" is append-only through terminal sync.`);

  const gate = TABLE_PERMISSIONS[op.table];
  if (op.kind === "delete") {
    if (!allowed(scope, gate?.remove))
      return deny("PERMISSION_DENIED", "Your account cannot remove these records.");
  } else if (!allowed(scope, gate?.write)) {
    return deny("PERMISSION_DENIED", "Your account cannot change these records.");
  }

  // Column-level permission checks on the values actually being written.
  const columnGate = COLUMN_PERMISSIONS[op.table];
  if (columnGate) {
    const payloads =
      op.kind === "insert" || op.kind === "upsert"
        ? op.rows
        : op.kind === "update"
          ? [op.values]
          : [];
    for (const payload of payloads) {
      for (const column of Object.keys(payload)) {
        const flag = columnGate[column];
        if (
          op.table === "sales" &&
          column === "payment_type" &&
          (op.kind === "insert" || op.kind === "upsert") &&
          !saleTenderCorrection
        ) {
          continue;
        }
        if (flag && !allowed(scope, flag))
          return deny("PERMISSION_DENIED", `Your account cannot change "${column}".`);
      }
    }
  }

  op = stampActor(op, scope);

  if (op.table === STORES_TABLE) return authorizeStores(op, scope);

  if (op.table === SCOPED_SETTINGS_TABLE) return authorizeProductPriceOverride(op, scope);

  const storeColumn = STORE_COLUMN[op.table];
  if (storeColumn) return pinToStore(op, scope, storeColumn);

  if (op.table === TRANSFER_TABLE) return authorizeTransfer(op, scope);

  if (PARENT_OF[op.table]) return authorizeChild(op, scope, batchIds);

  // Global catalogue rows: no branch to pin, permissions already checked.
  return { ok: true, op };
}

/** Settings ownership is checked with the proved role and paired branch. */
export async function authorizeSettingsMutation(
  op: RelayOp,
  scope: RelayScope,
): Promise<{ ok: true; op: RelayOp } | RelayDenial> {
  const admin = scope.role === "admin" || scope.roleSlug === "admin";
  if (scope.stale)
    return deny("SCOPE_STALE", "Sign in again to confirm your settings permissions.");
  if (scope.kind === "terminal" || (!admin && scope.permissions.can_access_pos_settings !== true))
    return deny("PERMISSION_DENIED", "Branch settings permission is required.");
  if (op.table === "settings_locks")
    return admin
      ? { ok: true, op }
      : deny("PERMISSION_DENIED", "Only an administrator may change global locks.");
  if (op.table !== "settings_overrides")
    return deny("TABLE_FORBIDDEN", "Unsupported settings mutation.");
  const rows =
    op.kind === "insert" || op.kind === "upsert"
      ? op.rows
      : [{ ...op.match, ...(op.kind === "update" ? op.values : {}) }];
  for (const row of rows) {
    const tier = String(row.scope ?? "").toUpperCase();
    const id = String(row.scope_id ?? "");
    const section = String(row.section ?? "");
    if (
      !["CLUSTER", "BRANCH", "TERMINAL"].includes(tier) ||
      !id ||
      !/^[a-zA-Z0-9_-]+$/.test(section)
    )
      return deny(
        "PERMISSION_DENIED",
        "A complete, valid settings scope and section are required.",
      );
    if (!admin && (tier !== "BRANCH" || id !== scope.storeId))
      return deny("STORE_FORBIDDEN", "You may only edit this terminal's branch settings.");
    if (!admin) {
      const response = await serviceRest(
        `settings_locks?select=locked&section=eq.${encodeURIComponent(section)}&limit=1`,
      );
      if (!response.ok)
        return deny("PERMISSION_DENIED", "Could not verify the administrator settings lock.");
      const locks = (await response.json()) as Array<{ locked?: boolean }>;
      if (locks[0]?.locked)
        return deny("PERMISSION_DENIED", "This setting is locked by an administrator.");
    }
  }
  return { ok: true, op };
}

/**
 * The generic relay must not become a service-role settings editor. Its only
 * scoped-settings use is the existing branch product-price override, pinned
 * to the proven branch and stripped of client-owned revision/timestamp data.
 */
function authorizeProductPriceOverride(
  op: RelayOp,
  scope: RelayScope,
): { ok: true; op: RelayOp } | RelayDenial {
  if (op.kind !== "insert" && op.kind !== "upsert")
    return deny(
      "PERMISSION_DENIED",
      "Branch price overrides must be saved as one complete record.",
    );

  const rows: Record<string, unknown>[] = [];
  for (const row of op.rows) {
    const branchId = String(row["scope_id"] ?? "");
    const key = String(row["key"] ?? "");
    const value = row["value"];
    if (
      String(row["scope"] ?? "").toUpperCase() !== "BRANCH" ||
      !branchId ||
      !key.startsWith("product_price:") ||
      key.length <= "product_price:".length ||
      !value ||
      typeof value !== "object" ||
      Array.isArray(value)
    )
      return deny(
        "PERMISSION_DENIED",
        "Only a valid branch product-price override can be saved here.",
      );
    if (!canCrossBranches(scope) && branchId !== scope.storeId)
      return deny("STORE_FORBIDDEN", "You cannot change another branch's prices.");

    const price = value as Record<string, unknown>;
    const sellingPrice = Number(price["selling_price"]);
    const rawEcomPrice = price["ecom_price"];
    const ecomPrice = rawEcomPrice == null ? null : Number(rawEcomPrice);
    if (!Number.isFinite(sellingPrice) || (ecomPrice !== null && !Number.isFinite(ecomPrice)))
      return deny("PERMISSION_DENIED", "Enter a valid branch selling price.");

    rows.push({
      scope: "BRANCH",
      scope_id: branchId,
      key,
      value: { selling_price: sellingPrice, ...(scope.managementDevice === true || (!scope.terminalId && scope.kind === "staff") ? (rawEcomPrice !== undefined ? { ecom_price: ecomPrice } : {}) : {}) },
      is_overridden: true,
      updated_by: scope.staffUserId ?? scope.actorName ?? null,
    });
  }
  return {
    ok: true,
    op: op.kind === "upsert" ? { ...op, rows, onConflict: "scope,scope_id,key" } : { ...op, rows },
  };
}

/** Overwrite the actor columns from the proven caller. */
function stampActor(op: RelayOp, scope: RelayScope): RelayOp {
  const base = ACTOR_COLUMNS[op.table];
  const isShift = op.table === "shifts";
  if (!base && !isShift) return op;

  const apply = (payload: Record<string, unknown>, closing: boolean) => {
    const cols = isShift ? (closing ? SHIFT_CLOSE : SHIFT_OPEN) : base!;
    const out = { ...payload };
    // Only stamp what the row is actually touching for updates of shifts, so
    // an unrelated edit does not rewrite the opener.
    if (cols.id && scope.staffUserId) out[cols.id] = scope.staffUserId;
    if (cols.name && scope.actorName) out[cols.name] = scope.actorName;
    if (cols.role && (scope.roleSlug ?? scope.role)) out[cols.role] = scope.roleSlug ?? scope.role;
    return out;
  };

  if (op.kind === "insert" || op.kind === "upsert")
    return { ...op, rows: op.rows.map((row) => apply(row, false)) };
  if (op.kind === "update") {
    // A shift update that sets closed_at is the close; anything else leaves
    // the opener alone and records nothing new.
    if (isShift) {
      const closing = op.values["closed_at"] !== undefined || op.values["status"] === "CLOSED";
      if (!closing) return op;
      return { ...op, values: apply(op.values, true) };
    }
    return { ...op, values: apply(op.values, false) };
  }
  return op;
}

function pinToStore(
  op: RelayOp,
  scope: RelayScope,
  column: string,
): { ok: true; op: RelayOp } | RelayDenial {
  if (op.kind === "insert" || op.kind === "upsert") {
    const rows = op.rows.map((row) => {
      const given = row[column];
      if (given !== undefined && given !== null && String(given) !== (scope.storeId ?? "")) {
        if (!canCrossBranches(scope)) throw new StoreViolation();
        return row;
      }
      return { ...row, [column]: scope.storeId ?? given ?? null };
    });
    return { ok: true, op: { ...op, rows } as RelayOp };
  }

  const given = op.match[column];
  if (given !== undefined && given !== null && String(given) !== (scope.storeId ?? "")) {
    if (!canCrossBranches(scope))
      return deny("STORE_FORBIDDEN", "You cannot change another branch's records.");
    return { ok: true, op };
  }
  // Supervisors keep cross-branch reach; everyone else is pinned.
  const match = canCrossBranches(scope) ? op.match : { ...op.match, [column]: scope.storeId };
  if (op.kind === "update") {
    const values = { ...op.values };
    if (
      !canCrossBranches(scope) &&
      values[column] !== undefined &&
      String(values[column]) !== scope.storeId
    )
      return deny("STORE_FORBIDDEN", "A record cannot be moved to another branch.");
    return { ok: true, op: { ...op, values, match } };
  }
  return { ok: true, op: { ...op, match } };
}

class StoreViolation extends Error {}

/**
 * Branch registry rules. Location managers may maintain the directory; a
 * till without that permission may at most keep its own branch row up to date.
 */
function authorizeStores(op: RelayOp, scope: RelayScope): { ok: true; op: RelayOp } | RelayDenial {
  if (allowed(scope, "can_manage_locations")) return { ok: true, op };

  if (op.kind === "delete")
    return deny("PERMISSION_DENIED", "Your account cannot remove a branch.");

  if (op.kind === "insert" || op.kind === "upsert") {
    const foreign = op.rows.some((row) => String(row["id"] ?? "") !== (scope.storeId ?? ""));
    if (foreign)
      return deny("STORE_FORBIDDEN", "Your account cannot add or change other branches.");
    return { ok: true, op };
  }

  const target = op.match["id"];
  if (target === undefined || String(target) !== (scope.storeId ?? ""))
    return deny("STORE_FORBIDDEN", "You cannot change another branch's details.");
  if (op.values["id"] !== undefined && String(op.values["id"]) !== scope.storeId)
    return deny("STORE_FORBIDDEN", "A branch cannot be given another branch's id.");
  return { ok: true, op };
}

function authorizeTransfer(
  op: RelayOp,
  scope: RelayScope,
): Promise<{ ok: true; op: RelayOp } | RelayDenial> | ({ ok: true; op: RelayOp } | RelayDenial) {
  if (canCrossBranches(scope)) return { ok: true, op };
  const involved = (row: Record<string, unknown>) =>
    String(row["from_store_id"] ?? "") === scope.storeId ||
    String(row["to_store_id"] ?? "") === scope.storeId;

  if (op.kind === "insert" || op.kind === "upsert") {
    if (!op.rows.every(involved))
      return deny("STORE_FORBIDDEN", "A transfer must involve your own branch.");
    return { ok: true, op };
  }
  // Updates and deletes: the transfer named by the match must have this
  // branch at one end, and the ends themselves may never be rewritten.
  if (op.kind === "update") {
    for (const column of ["from_store_id", "to_store_id"]) {
      const given = op.values[column];
      if (given !== undefined && String(given) !== scope.storeId)
        return deny("STORE_FORBIDDEN", "A transfer cannot be re-pointed at another branch.");
    }
  }
  return transferInvolvesCaller(op, scope);
}

async function transferInvolvesCaller(
  op: RelayOp,
  scope: RelayScope,
): Promise<{ ok: true; op: RelayOp } | RelayDenial> {
  const match = op.kind === "update" || op.kind === "delete" ? op.match : {};
  const id = match["id"];
  if (id === undefined || id === null)
    return deny("STORE_FORBIDDEN", "This change does not say which transfer it applies to.");
  const res = await serviceRest(
    `${TRANSFER_TABLE}?id=eq.${encodeURIComponent(String(id))}&select=from_store_id,to_store_id&limit=1`,
  );
  if (!res.ok) return deny("STORE_FORBIDDEN", "The transfer could not be checked — try again.");
  const rows = (await res.json()) as Record<string, unknown>[];
  const row = rows[0];
  if (!row) return deny("STORE_FORBIDDEN", "That transfer no longer exists.");
  const ends = [row["from_store_id"], row["to_store_id"]].map((v) =>
    v == null ? null : String(v),
  );
  if (!ends.includes(scope.storeId))
    return deny("STORE_FORBIDDEN", "You cannot change another branch's transfer.");
  return { ok: true, op };
}

// Only canonical UUIDs use the list syntax. Legacy IDs and single-row calls
// retain their original equality check. Tables and fields come from PARENT_OF.
function groupedKeys(keys: unknown[]): keys is string[] {
  return keys.length > 1 && keys.every(key => typeof key === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(key));
}

async function ownershipValues(child: string, side: "child" | "parent", keys: string[]) {
  const parent = PARENT_OF[child]!;
  const table = side === "child" ? child : parent.table;
  const field = side === "child" ? parent.fk : parent.parentStoreColumn;
  const values = new Map<string, string>();
  for (let i = 0; i < keys.length; i += 32) {
    const batch = keys.slice(i, i + 32);
    const response = await serviceRest(
      `${table}?id=in.(${batch.join(",")})&select=id,${field}`,
      { prefer: "count=exact" },
    );
    if (!response.ok) return null;
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || rows.length > batch.length) return null;
    // An omitted existing child might belong to a different store. Only a
    // complete, counted response can prove that the child is actually new.
    const range = rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0";
    if (response.headers.get("content-range") !== range) return null;
    if (side === "parent" && rows.length !== batch.length) return null;
    for (const row of rows) {
      if (!row || !batch.includes(row.id) || values.has(row.id) ||
          typeof row[field] !== "string" || !row[field]) return null;
      values.set(row.id, row[field]);
    }
  }
  return values;
}

async function authorizeChild(
  op: RelayOp,
  scope: RelayScope,
  batchIds?: Map<string, Set<string>>,
): Promise<{ ok: true; op: RelayOp } | RelayDenial> {
  if (canCrossBranches(scope)) return { ok: true, op };
  const parent = PARENT_OF[op.table]!;
  const ids: unknown[] =
    op.kind === "insert" || op.kind === "upsert"
      ? op.rows.map((row) => row[parent.fk])
      : [op.match[parent.fk] ?? (op.kind === "update" ? op.values[parent.fk] : undefined)];

  // Existing child ownership and a requested new parent are separate checks.
  // A foreign child ID cannot be made writable by naming an own-branch parent.
  if (op.kind === "update" || op.kind === "delete") {
    let currentParent = op.match[parent.fk];
    if (currentParent == null) {
      if (op.match.id == null) return deny("STORE_FORBIDDEN", "A child ID or parent is required.");
      const response = await serviceRest(`${op.table}?id=eq.${encodeURIComponent(String(op.match.id))}&select=${parent.fk}&limit=1`);
      if (!response.ok) return deny("STORE_FORBIDDEN", "The existing record could not be checked.");
      const rows = await response.json() as Record<string, unknown>[];
      if (!rows.length) return deny("STORE_FORBIDDEN", "That record no longer exists. Refresh before changing it.");
      currentParent = rows[0][parent.fk];
    }
    ids.push(currentParent);
    if (op.kind === "update" && op.values[parent.fk] !== undefined) ids.push(op.values[parent.fk]);
    // Pin selection to the checked parent so a concurrent reparent cannot
    // change the ownership of the row selected by this later PATCH/DELETE.
    op = { ...op, match: { ...op.match, [parent.fk]: currentParent } };
  } else {
    const childKeys = [...new Set(op.rows.map(row => row.id).filter(id => id != null))];
    if (groupedKeys(childKeys)) {
      const existing = await ownershipValues(op.table, "child", childKeys);
      if (!existing) return deny("STORE_FORBIDDEN", "The existing records could not be checked.");
      ids.push(...existing.values());
    } else {
      for (const key of childKeys) {
        const response = await serviceRest(`${op.table}?id=eq.${encodeURIComponent(String(key))}&select=${parent.fk}&limit=1`);
        if (!response.ok) return deny("STORE_FORBIDDEN", "The existing record could not be checked.");
        const rows = await response.json() as Record<string, unknown>[];
        if (rows.length) ids.push(rows[0][parent.fk]);
      }
    }
  }

  const known = batchIds?.get(parent.table);
  const persisted = new Set<unknown>();
  for (const id of ids) {
    if (id === undefined || id === null)
      return deny("STORE_FORBIDDEN", "This record does not say which order it belongs to.");
    // A parent pushed earlier in this same request was already pinned to the
    // caller's branch, so the child rides on that check.
    if (!known?.has(String(id))) persisted.add(id);
  }
  const parentKeys = [...persisted];
  if (groupedKeys(parentKeys)) {
    const stores = await ownershipValues(op.table, "parent", parentKeys);
    if (!stores || parentKeys.some(key => !visibleStore(scope, stores.get(key))))
      return deny("STORE_FORBIDDEN", "You cannot change another branch's records.");
    return { ok: true, op };
  }
  for (const id of persisted) {
    const store = await parentStore(op.table, id);
    // Anything else must be a parent the server already holds, in this branch.
    if (store === undefined || !visibleStore(scope, store))
      return deny("STORE_FORBIDDEN", "You cannot change another branch's records.");
  }
  return { ok: true, op };
}

/**
 * Collect the ids of parent rows being inserted in this request, so children
 * pushed alongside their parent are accepted.
 */
export function batchInsertIds(ops: RelayOp[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const op of ops) {
    if (op.kind !== "insert" && op.kind !== "upsert") continue;
    const set = map.get(op.table) ?? new Set<string>();
    for (const row of op.rows) if (row["id"] != null) set.add(String(row["id"]));
    map.set(op.table, set);
  }
  return map;
}

/** Wrapper so the thrown branch violation inside map() becomes a denial. */
export async function safeAuthorizeRelayOp(
  op: RelayOp,
  scope: RelayScope,
  batchIds?: Map<string, Set<string>>,
): Promise<{ ok: true; op: RelayOp } | RelayDenial> {
  try {
    return await authorizeRelayOp(op, scope, batchIds);
  } catch (e) {
    if (e instanceof StoreViolation)
      return deny("STORE_FORBIDDEN", "You cannot write records for another branch.");
    throw e;
  }
}
