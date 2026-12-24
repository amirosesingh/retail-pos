import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { authorizationBinding, normalizeRule } from "../authorization";
import { makeClearanceProof } from "../clearance-proof.server";
import { signOverrideGrant } from "../pos-rules.server";
import { commitReviewedClearanceSale } from "../clearance-checkout.server";
import type { RelayScope } from "@/core/api/relay-policy.server";

const db = new PGlite();
const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const schema = read("supabase/schema.sql");
const migration = read("supabase/migrations/20261210010000_clearance_pricing_modes.sql");
function table(name: string) {
  const start = schema.indexOf("CREATE TABLE IF NOT EXISTS public." + name + " (");
  if (start < 0) throw Error("Missing fixture table " + name);
  return schema.slice(start, schema.indexOf("\n);", start) + 3);
}
function routine(name: string) {
  const start =
    Array.from(
      schema.matchAll(
        new RegExp("CREATE (?:OR REPLACE )?FUNCTION " + name.replace(".", "\\.") + "\\(", "ig"),
      ),
    ).at(-1)?.index ?? -1;
  if (start < 0) throw Error("Missing fixture routine " + name);
  const tail = schema.slice(start),
    tag = tail.match(/\bAS\s+(\$\w*\$)/i)![1];
  return tail.slice(0, tail.indexOf(tag + ";", tail.indexOf(tag) + tag.length) + tag.length + 1);
}
async function scalar(sql: string, args: unknown[] = []) {
  const result = await db.query<Record<string, unknown>>(sql, args);
  return Object.values(result.rows[0])[0];
}
vi.mock("../authorization.server", () => ({
  loadRuleRows: async () =>
    (await db.query("SELECT * FROM authorization_actions")).rows.map(normalizeRule),
  getRequest: async () => null,
}));
vi.mock("../approval-token-server", () => ({
  approvalPerson: async (id: string) =>
    (await db.query("SELECT * FROM app_users WHERE user_id=$1", [id])).rows[0],
}));
vi.mock("../approval-baseline.server", () => ({ loadRequesterDirectLimit: async () => 10 }));

const sku = randomUUID(),
  ordinary = randomUUID(),
  campaign = randomUUID(),
  revision = randomUUID();
const scope = { staffUserId: "cashier", role: "cashier", terminalId: null } as RelayScope;
const rule = {
  active: true,
  revision,
  percent: 20,
  productIds: [sku],
  startsAt: null,
  endsAt: null,
};
async function policy(value: typeof rule, key = "clearance_campaigns_up_to_v1") {
  await db.exec("SET pos.clearance_writer='campaign'");
  await db.query(
    "INSERT INTO settings_scoped(scope,scope_id,key,value) VALUES('CLUSTER','west',$1,$2) ON CONFLICT(scope,scope_id,key) DO UPDATE SET value=excluded.value",
    [key, { [campaign]: value }],
  );
  await db.exec("SET pos.clearance_writer=''");
}
beforeAll(async () => {
  vi.stubEnv("SETTINGS_ENCRYPTION_KEY", randomUUID());
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA shift_sharing_private;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('role') $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-4000-8000-000000000001'::uuid $$;
    CREATE FUNCTION public.is_staff_now() RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('role')='authenticated' $$;
    CREATE FUNCTION public.has_perm(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 IN ('can_process_sale','can_collect_booking') $$;
    CREATE FUNCTION public.user_has_store_access(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='A' $$;
    CREATE TABLE app_users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id text,role text,role_slug text,permissions jsonb,is_active boolean,store_id text);
    CREATE TABLE terminal_tokens(id text,location_id text,status text,revoked_at timestamptz,platform text);
    CREATE TABLE stores(id text PRIMARY KEY,group_id text);
    CREATE TABLE authorization_actions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),action_key text,scope_id text,mode text,allowed_roles text[], is_enabled boolean);
    CREATE TABLE authorization_requests(id uuid,store_id text,status text,consumed_at timestamptz,requested_by text,decided_by text);
    CREATE TABLE pos_store_settings(store_id text,max_cashier_discount_percent numeric);
    CREATE FUNCTION public.store_visible(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 IN ('A','B') $$;
    INSERT INTO stores VALUES ('A','west'),('B','east');
    INSERT INTO app_users(user_id,role,role_slug,permissions,is_active,store_id) VALUES ('cashier','staff','cashier','{"can_process_sale":true}',true,'A'),('manager','manager','manager','{"can_give_discount":true}',true,'A');
    INSERT INTO authorization_actions(action_key,scope_id,mode,allowed_roles,is_enabled) VALUES ('discount_over_limit','','pin',ARRAY['manager'],true);`);
  for (const name of [
    "settings_scoped",
    "settings_overrides",
    "settings_locks",
    "products",
    "promotions",
    "pos_settings",
    "sales",
    "sale_items",
    "payment_transactions",
    "stock_delta_applied",
    "item_activity_logs",
    "bookings",
    "booking_payments",
    "members",
  ])
    await db.exec(table(name));
  for (const name of [
    "sales",
    "sale_items",
    "products",
    "payment_transactions",
    "item_activity_logs",
  ])
    await db.exec("ALTER TABLE " + name + " ADD PRIMARY KEY(id)");
  await db.exec(
    "ALTER TABLE stock_delta_applied ADD PRIMARY KEY(movement_id); ALTER TABLE promotions ADD COLUMN deleted_at timestamptz",
  );
  for (const name of [
    "public.stock_apply_delta",
    "public.stock_apply_deltas",
    "public.pos_sale_commit",
    "shift_sharing_private.authorize",
    "public.pos_checkout_sale_for_terminal",
  ])
    await db.exec(routine(name));
  await db.exec(
    "REVOKE ALL ON FUNCTION public.pos_checkout_sale_for_terminal(text,text,jsonb,jsonb,jsonb,jsonb,jsonb,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.pos_checkout_sale_for_terminal(text,text,jsonb,jsonb,jsonb,jsonb,jsonb,text) TO service_role; GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; GRANT SELECT,INSERT ON sales,sale_items,payment_transactions,item_activity_logs TO authenticated;",
  );
  await db.exec(
    "ALTER TABLE booking_payments ADD COLUMN status text, ADD COLUMN client_payment_id text, ADD COLUMN reference text, ADD COLUMN kind text, ADD COLUMN change_given numeric; ALTER TABLE bookings ADD COLUMN IF NOT EXISTS job_status_by text; GRANT USAGE ON SCHEMA auth TO authenticated; GRANT SELECT,UPDATE ON bookings TO authenticated; GRANT SELECT ON booking_payments,promotions,stores TO authenticated;",
  );
  for (const name of ["public.booking_net_paid", "public.booking_collect"])
    await db.exec(routine(name));
  const handover = read("scripts/preparation/pos-booking-handover-v1.sql").match(
    /CREATE OR REPLACE FUNCTION public\.booking_handover[\s\S]*?END;\n\$handover\$;/,
  )![0];
  await db.exec(handover);
  await db.exec(routine("public.pos_admin_correct_tender"));
  const couponGuard = schema.match(/DO \$sale_guard\$[\s\S]*?END \$sale_guard\$;/)![0];
  await db.exec(couponGuard);
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS private;
    GRANT USAGE ON SCHEMA private TO service_role;
    ALTER TABLE stores ADD COLUMN is_active boolean DEFAULT true,
      ADD COLUMN archived_at timestamptz, ADD COLUMN deleted_at timestamptz;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
    CREATE VIEW verified_purchase_catalogue_receipts AS
      SELECT NULL::uuid product_id, NULL::text store_id WHERE false;
  `);
  await db.exec(migration);
  await db.exec(read("supabase/migrations/20261212030934_clearance_item_limits.sql"));
  await db.exec(read("supabase/migrations/20261212090204_clearance_catalogue_visibility.sql"));
  await db.exec(read("supabase/migrations/20261212093400_clearance_verified_receiving.sql"));
  await db.exec(read("supabase/migrations/20261212120500_clearance_campaign_capacity.sql"));
  await db.exec("SET ROLE service_role");
  await db.query(
    "INSERT INTO products(id,name,barcode,selling_price,stock_by_store) VALUES ($1,'Tea','T',100,'{\"A\":10}'),($2,'Mug','M',100,'{\"A\":10}')",
    [sku, ordinary],
  );
  await db.exec(
    "INSERT INTO pos_settings(id,enable_tax,tax_mode,tax_percentage,time_zone) VALUES (1,false,'exclusive',0,'Asia/Brunei')",
  );
  await policy(rule);
}, 30000);
beforeEach(async () => {
  await db.exec("SET ROLE service_role; RESET request.path");
  await policy(rule);
  await db.query("UPDATE products SET selling_price=100 WHERE id=$1", [sku]);
  await db.exec(
    "UPDATE pos_settings SET integration_settings='{}'; DELETE FROM settings_overrides; DELETE FROM settings_locks;",
  );
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});
function sale(price: number, coupon = 0, product = sku) {
  const id = randomUUID(),
    total = price - coupon;
  return {
    _sale: {
      id,
      bill_number: "C-" + id,
      client_transaction_id: id,
      store_id: "A",
      subtotal_amount: price,
      discount_amount: coupon,
      total_amount: total,
      tax_amount: 0,
      payment_type: "cash",
      payments: [],
      paid_amount: total,
      authorized_by: coupon ? "manager" : null,
      coupon_code: coupon ? "SAVE" : null,
      rounding_adjustment: 0,
    },
    _items: [
      {
        id: randomUUID(),
        sale_id: id,
        product_id: product,
        product_name: "Tea",
        quantity: 1,
        unit_price: price,
      },
    ],
    _payments: total
      ? [{ id: randomUUID(), sale_id: id, method: "cash", amount: total, kind: "payment" }]
      : [],
    _movements: [
      {
        id: randomUUID(),
        product_id: product,
        activity_type: "sale",
        reference: "C-" + id,
        quantity_delta: -1,
      },
    ],
    _member: null,
    _exchange_bill: null,
  };
}
type Bill = ReturnType<typeof sale>;
async function raw(b: Bill) {
  return scalar(
    "SELECT public.pos_sale_commit($1,$2,$3,$4,$5,$6)",
    Object.values(b).map((v, i) => (i < 5 && v !== null ? JSON.stringify(v) : v)),
  );
}
// Use the same JSON representations and two RPC calls as the hosted relay.
async function post(path: string, init: RequestInit) {
  const a = JSON.parse(String(init.body));
  try {
    const context = path.endsWith("context_v1");
    const keys = context
      ? ["p_branch", "p_terminal", "p_items", "p_approver"]
      : [
          "p_actor",
          "p_terminal",
          "p_context",
          "p_expires",
          "p_replay_only",
          "p_choices",
          "_sale",
          "_items",
          "_payments",
          "_movements",
          "_member",
          "_exchange_bill",
        ];
    const args = keys.map((k) =>
      a[k] !== null && typeof a[k] === "object" ? JSON.stringify(a[k]) : a[k],
    );
    const fn = context ? "pos_clearance_sale_context_v1" : "pos_clearance_checkout_v1";
    const result = await scalar(
      "SELECT public." + fn + "(" + keys.map((_, i) => "$" + (i + 1)).join(",") + ")",
      args,
    );
    return Response.json(result);
  } catch (e) {
    return Response.json(
      { message: (e as Error).message, code: (e as { code?: string }).code },
      { status: 409 },
    );
  }
}
const commit = (bill: Bill, permit?: Record<string, unknown>) =>
  commitReviewedClearanceSale({ ...bill, ...(permit ? { _clearance: permit } : {}) }, scope, post);
const effects = async (id: string) =>
  scalar(
    `SELECT jsonb_build_array((SELECT count(*) FROM sales WHERE id=$1),(SELECT count(*) FROM sale_items WHERE sale_id=$1),
  (SELECT count(*) FROM payment_transactions WHERE sale_id=$1),(SELECT (stock_by_store->>'A')::integer FROM products WHERE id=$2))`,
    [id, sku],
  );
function approval(b: Bill, limit = 20, campaignId = campaign, base = 100) {
  const h = b._sale;
  const terms = [{ index: 0, sku, base, limit, campaign: campaignId, revision }];
  const amount = Math.ceil(Math.round((base - h.total_amount) * 100) * 10000 / Math.round(base * 100)) / 100;
  const payload = {
    bill_no: h.bill_number,
    discount_scope: "clearance",
    coupon_code: h.coupon_code,
    clearance_terms: JSON.stringify(terms),
  };
  const snapshot = {
    ticketId: h.bill_number,
    billNo: h.bill_number,
    storeId: "A",
    subtotal: h.subtotal_amount,
    discount: h.discount_amount,
    tax: 0,
    total: h.total_amount,
    cartDiscount: 0,
    cartDiscountType: "amount",
    promoDiscount: h.discount_amount,
    lines: [
      {
        sku,
        qty: 1,
        unitPrice: b._items[0].unit_price,
        discount: 0,
        discountType: "amount",
        couponDiscount: 0,
        lineTotal: b._items[0].unit_price,
      },
    ],
  };
  const snapshotHash = "fixture-ticket";
  const grantToken = signOverrideGrant({
    action: "discount_over_limit",
    storeId: "A",
    approvedBy: "manager",
    role: "manager",
    modeUsed: "pin",
    credentialMethod: "pin",
    approvedAmount: amount,
    binding: authorizationBinding(payload, snapshotHash),
    clearanceProof: makeClearanceProof(snapshot, payload, amount, "cashier", "A"),
  });
  return { payload, grantToken, amount, snapshotHash };
}
it("preserves ordinary checkout and atomically enforces the campaign on the real web sale writer", async () => {
  const normal = sale(97, 0, ordinary);
  await expect(raw(normal)).resolves.toMatchObject({ id: normal._sale.id });
  const allowed = sale(80);
  await expect(raw(allowed)).rejects.toThrow("CLEARANCE_REVIEW_REQUIRED");
  await expect(commit(allowed)).resolves.toEqual({ ok: true });
  expect(await effects(allowed._sale.id)).toEqual([1, 1, 1, 9]);
  const above = sale(80, 1);
  await expect(commit(above)).rejects.toThrow(/Manager approval/);
  expect(await effects(above._sale.id)).toEqual([0, 0, 0, 9]);
  const grant = approval(above);
  await expect(commit(above, grant)).resolves.toEqual({ ok: true });
  expect(await effects(above._sale.id)).toEqual([1, 1, 1, 8]);
  expect(await scalar("SELECT authorized_by FROM sales WHERE id=$1", [above._sale.id])).toBe(
    "manager",
  );
  await policy({ ...rule, active: false });
  await expect(commit(above, grant)).resolves.toEqual({ ok: true });
  expect(await effects(above._sale.id)).toEqual([1, 1, 1, 8]);
  const changed = { ...above, _sale: { ...above._sale, bill_number: "Different" } };
  await expect(commit(changed, grant)).rejects.toThrow();
  expect(await effects(above._sale.id)).toEqual([1, 1, 1, 8]);
  await policy(rule);
});
it("confirms a pre-campaign sale on an exact retry without posting a second tender or movement", async () => {
  await policy({ ...rule, active: false });
  const prior = sale(75);
  await raw(prior);
  const before = await effects(prior._sale.id);
  await policy(rule);
  await expect(raw(prior)).rejects.toThrow(/CLEARANCE_REVIEW_REQUIRED/);
  await expect(commit(prior)).resolves.toEqual({ ok: true });
  expect(await effects(prior._sale.id)).toEqual(before);
  const changed = { ...prior, _payments: [{ ...prior._payments[0], amount: 76 }] };
  await expect(commit(changed)).rejects.toThrow();
  expect(await effects(prior._sale.id)).toEqual(before);
});
it("keeps a campaign in its cluster and preserves the fixed selling price", async () => {
  const other = sale(50);
  other._sale.store_id = "B";
  await expect(raw(other)).resolves.toMatchObject({ id: other._sale.id });
  await policy({ ...rule, percent: 20 }, "clearance_campaigns_v1");
  await expect(commit(sale(90))).rejects.toThrow(/fixed clearance/);
  await expect(commit(sale(80))).resolves.toEqual({ ok: true });
  await policy({ ...rule, active: false }, "clearance_campaigns_v1");
});
it("posts both generations of fixed clearance once and requires approval for an extra cent", async () => {
  await db.exec("BEGIN");
  try {
    await db.query("UPDATE products SET selling_price=20.15,stock_by_store=jsonb_build_object('A',10) WHERE id=$1", [sku]);
    await policy({ ...rule, percent: 50 }, "clearance_campaigns_v1");
    const current = (b: Bill) =>
      commitReviewedClearanceSale({ ...b, _clearance_choices: [], _clearance_rounding: 2 }, scope, post);
    // A rejected checkout performs a receipt lookup which raises PCL01 when
    // no payment was accepted. Isolate that expected SQL failure per request.
    const rejected = async (run: () => Promise<unknown>, reason: RegExp) => {
      await db.exec("SAVEPOINT rejected");
      await expect(run()).rejects.toThrow(reason);
      await db.exec("ROLLBACK TO SAVEPOINT rejected; RELEASE SAVEPOINT rejected");
    };
    const tooHigh = sale(10.08);
    await rejected(() => current(tooHigh), /fixed clearance/);
    expect(await effects(tooHigh._sale.id)).toEqual([0, 0, 0, 10]);
    const previous = sale(10.08);
    const modern = sale(10.07);
    await expect(commit(previous)).resolves.toEqual({ ok: true });
    await expect(commit(previous)).resolves.toEqual({ ok: true });
    expect(await effects(previous._sale.id)).toEqual([1, 1, 1, 9]);
    await expect(current(modern)).resolves.toEqual({ ok: true });
    await expect(current(modern)).resolves.toEqual({ ok: true });
    expect(await effects(modern._sale.id)).toEqual([1, 1, 1, 8]);
    const extra = sale(10.08, 0.01);
    await rejected(() => commit(extra), /Manager approval/);
    expect(await effects(extra._sale.id)).toEqual([0, 0, 0, 8]);
    const grant = approval(extra, 50, campaign, 20.15);
    await expect(commit(extra, grant)).resolves.toEqual({ ok: true });
    expect(await effects(extra._sale.id)).toEqual([1, 1, 1, 7]);
    expect(await scalar("SELECT authorized_by FROM sales WHERE id=$1", [extra._sale.id])).toBe("manager");
    await rejected(() => current(sale(10.07, 0.01)), /Manager approval/);
    await rejected(() => commit(sale(10.09)), /fixed clearance/);
  } finally { await db.exec("ROLLBACK"); }
});
it("honours the agreed booking and refuses changed clearance items at collection", async () => {
  async function handover(changed: boolean) {
    const b = sale(50),
      booking = randomUUID();
    const lines = [{ productId: changed ? ordinary : sku, qty: 1, price: 50 }];
    await db.exec("SET ROLE service_role");
    await db.query(
      "INSERT INTO bookings(id,ref,store_id,subtotal,discount,tax,total,status,lines) VALUES ($1,$2,'A',50,0,0,50,'active',$3)",
      [booking, "BK-" + booking, JSON.stringify(lines)],
    );
    await db.exec("SET ROLE authenticated; SET request.path='/rpc/booking_handover'");
    try {
      return await scalar("SELECT public.booking_handover($1,50,$2,$3,$4,$5,NULL)", [
        booking,
        ...[b._sale, b._items, b._payments, b._movements].map((x) => JSON.stringify(x)),
      ]);
    } finally {
      await db.exec("SET ROLE service_role; RESET request.path");
    }
  }
  await expect(handover(false)).resolves.toMatchObject({ replayed: false });
  await expect(handover(true)).rejects.toThrow(/original clearance booking/);
});
it("rejects a policy change between review and commit, and exempts configured cash rounding to zero", async () => {
  const b = sale(90);
  let changed = false;
  const editWhileOpen = async (path: string, options: RequestInit) => {
    if (!changed && path.endsWith("checkout_v1")) {
      changed = true;
      await policy({ ...rule, revision: randomUUID() });
    }
    return post(path, options);
  };
  await expect(commitReviewedClearanceSale(b, scope, editWhileOpen)).rejects.toThrow(/changed/);
  expect(await scalar("SELECT count(*)::integer FROM sales WHERE id=$1", [b._sale.id])).toBe(0);
  await policy(rule);
  await db.query("UPDATE products SET selling_price=0.05 WHERE id=$1", [sku]);
  await db.exec(
    `INSERT INTO settings_overrides(scope,scope_id,section,patch) VALUES('BRANCH','A','rounding','{"integrations":{"rounding":{"enabled":true,"direction":"down","unit":0.1,"appliesTo":"cash"}}}')`,
  );
  const tiny = sale(0.04);
  Object.assign(tiny._sale, { total_amount: 0, paid_amount: 0, rounding_adjustment: -0.04 });
  tiny._payments = [];
  await expect(commit(tiny)).resolves.toEqual({ ok: true });
  expect(
    await scalar("SELECT rounding_adjustment::float8 FROM sales WHERE id=$1", [tiny._sale.id]),
  ).toBe(-0.04);
  expect(
    await scalar("SELECT count(*)::integer FROM payment_transactions WHERE sale_id=$1", [
      tiny._sale.id,
    ]),
  ).toBe(0);
});

it("requires current staff authority and checks the original graph before confirming a lost response", async () => {
  const b = sale(80, 1);
  const lookup = () =>
    commitReviewedClearanceSale({ ...b, _clearance_replay_only: true }, scope, post);
  await expect(lookup()).resolves.toMatchObject({ ok: false, code: "CLEARANCE_NO_RECEIPT" });
  const grant = approval(b);
  const revoke = async (path: string, options: RequestInit) => {
    if (path.endsWith("checkout_v1"))
      await db.exec("UPDATE app_users SET is_active=false WHERE user_id='manager'");
    return post(path, options);
  };
  try {
    await expect(
      commitReviewedClearanceSale({ ...b, _clearance: grant }, scope, revoke),
    ).rejects.toThrow(/changed|expired|approval/i);
    expect(await scalar("SELECT count(*)::integer FROM sales WHERE id=$1", [b._sale.id])).toBe(0);
  } finally {
    await db.exec("UPDATE app_users SET is_active=true WHERE user_id='manager'");
  }
  await expect(commit(b, grant)).resolves.toEqual({ ok: true });
  const before = await effects(b._sale.id);
  await expect(lookup()).resolves.toEqual({ ok: true, data: { id: b._sale.id } });
  try {
    await db.exec("UPDATE app_users SET is_active=false WHERE user_id='cashier'");
    await expect(lookup()).rejects.toThrow(/could not be confirmed/);
  } finally {
    await db.exec("UPDATE app_users SET is_active=true WHERE user_id='cashier'");
  }
  expect(await effects(b._sale.id)).toEqual(before);
  await db.exec("RESET ROLE");
  try {
    await db.exec(migration);
    await db.exec(read("supabase/migrations/20261212030934_clearance_item_limits.sql"));
    await db.exec(read("supabase/migrations/20261212090204_clearance_catalogue_visibility.sql"));
    await db.exec(read("supabase/migrations/20261212093400_clearance_verified_receiving.sql"));
    await db.exec(read("supabase/migrations/20261212120500_clearance_campaign_capacity.sql"));
  } finally {
    await db.exec("SET ROLE service_role");
  }
  await expect(lookup()).resolves.toMatchObject({ ok: true });
  expect(await effects(b._sale.id)).toEqual(before);
});

it("retains the clearance payment and allows the authorized tender correction workflow", async () => {
  const b = sale(80);
  await expect(commit(b)).resolves.toEqual({ ok: true });
  const id = b._sale.id;
  await expect(
    db.query("UPDATE payment_transactions SET amount=70 WHERE sale_id=$1", [id]),
  ).rejects.toThrow("CLEARANCE_REVIEW_REQUIRED");
  await expect(db.query("DELETE FROM payment_transactions WHERE sale_id=$1", [id])).rejects.toThrow(
    "CLEARANCE_REVIEW_REQUIRED",
  );
  expect(
    await scalar("SELECT amount::float8 FROM payment_transactions WHERE sale_id=$1", [id]),
  ).toBe(80);
  await db.exec("SET request.path='/rpc/pos_admin_correct_tender'");
  try {
    await db.query("SELECT public.pos_admin_correct_tender($1,'A','card')", [id]);
  } finally {
    await db.exec("RESET request.path");
  }
  expect(await scalar("SELECT payment_type FROM sales WHERE id=$1", [id])).toBe("card");
  expect(await scalar("SELECT method FROM payment_transactions WHERE sale_id=$1", [id])).toBe(
    "card",
  );
});

it("charges a mixed 30/50 campaign at both caps and rejects either item over its cap", async () => {
  const key = "clearance_campaigns_item_limits_v1",
    tierId = randomUUID();
  // Exercise offers at opposite ends of a full campaign in the actual sale writer.
  const middle = Array.from({ length: 4998 }, () => randomUUID());
  await db.exec("SET pos.clearance_writer='campaign'");
  await db.query(
    "INSERT INTO settings_scoped(scope,scope_id,key,value) VALUES ('BRANCH','A',$1,$2)",
    [
      key,
      {
        [tierId]: {
          ...rule,
          percent: 10,
          productIds: [sku, ...middle, ordinary],
          itemLimits: {
            [sku]: 30,
            ...Object.fromEntries(middle.map((key) => [key, 40])),
            [ordinary]: 50,
          },
        },
      },
    ],
  );
  await db.exec("SET pos.clearance_writer=''");
  try {
    function mixed(tea: number, mug: number) {
      const b = sale(tea + mug),
        other = sale(mug, 0, ordinary);
      b._items[0].unit_price = tea;
      b._items.push({ ...other._items[0], sale_id: b._sale.id, product_name: "Mug" });
      b._movements.push({ ...other._movements[0], reference: b._sale.bill_number });
      return b;
    }
    for (const rejected of [mixed(69, 50), mixed(70, 49), sale(70, 1)]) {
      await expect(commit(rejected)).rejects.toThrow(/Manager approval/);
      expect(((await effects(rejected._sale.id)) as number[]).slice(0, 3)).toEqual([0, 0, 0]);
    }
    const couponBill = sale(70, 1);
    await expect(commit(couponBill,approval(couponBill,30,tierId))).resolves.toEqual({ok:true});
    const allowed = mixed(70, 50);
    await expect(commit(allowed)).resolves.toEqual({ ok: true });
    await expect(commit(allowed)).resolves.toEqual({ ok: true });
    expect(((await effects(allowed._sale.id)) as number[]).slice(0, 3)).toEqual([1, 2, 1]);
  } finally {
    await db.exec("SET pos.clearance_writer='campaign'");
    await db.query("DELETE FROM settings_scoped WHERE key=$1", [key]);
    await db.exec("SET pos.clearance_writer=''");
  }
});

it("rolls the web sale and its payment back when the last unit is reserved by a till", async () => {
  const migration=read("supabase/migrations/20261218151500_wholesale_till_reservations.sql");
  const start=migration.indexOf("CREATE TABLE pos_wholesale.till_grants");
  const end=migration.indexOf("-- Private storage boundary.");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  await db.exec("BEGIN; RESET ROLE");
  try {
    await db.exec("CREATE SCHEMA pos_wholesale; ALTER TABLE products ADD COLUMN IF NOT EXISTS deleted_at timestamptz");
    await db.exec(migration.slice(start,end));
    await db.query("UPDATE products SET stock_by_store=jsonb_build_object('A',1),stock_quantity=1 WHERE id=$1",[ordinary]);
    const id=randomUUID();
    await db.query("INSERT INTO pos_wholesale.till_grants VALUES($1,'A',gen_random_uuid(),'fixture',gen_random_uuid(),gen_random_uuid(),'{}','{}',now(),null)",[id]);
    await db.query("INSERT INTO pos_wholesale.till_units VALUES($1,$2,'A',1,1)",[id,ordinary]);
    await db.exec("SET ROLE service_role; SAVEPOINT attempt");
    const blocked=sale(97,0,ordinary);
    // stock_apply_deltas deliberately converts unexpected SQL errors to failed.
    await expect(raw(blocked)).rejects.toThrow(/STOCK_REFUSED: failed/);
    await db.exec("ROLLBACK TO SAVEPOINT attempt");
    expect(((await effects(blocked._sale.id)) as number[]).slice(0,3)).toEqual([0,0,0]);
    expect(await scalar("SELECT (stock_by_store->>'A')::int FROM products WHERE id=$1",[ordinary])).toBe(1);
    await db.exec("RESET ROLE; UPDATE pos_wholesale.till_units SET remaining=0; SET ROLE service_role");
    await expect(raw(blocked)).resolves.toMatchObject({id:blocked._sale.id});
    expect(((await effects(blocked._sale.id)) as number[]).slice(0,3)).toEqual([1,1,1]);
  } finally { await db.exec("ROLLBACK"); }
});
