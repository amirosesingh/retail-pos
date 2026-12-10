/**
 * The ticket a manager is asked to approve.
 *
 * An approval request carries a picture of the exact ticket at the moment it
 * was sent: every line, the discounts already on it, the totals and the
 * member context that matters for the decision. The fingerprint below is
 * taken from the material parts of that picture, so the server can refuse an
 * approval whose ticket has since changed.
 *
 * The snapshot carries the member fields shown on the bill review. It remains
 * deliberately bounded: contact and loyalty summary are retained, while
 * addresses and purchase history are not copied into an approval request.
 */

export type SnapshotLine = {
  sku: string;
  name: string;
  qty: number;
  unitPrice: number;
  discount: number;
  lineTotal: number;
  /** Exact pricing fields retained for a clearance manager decision. */
  discountType?: "amount" | "percent";
  couponDiscount?: number;
  couponCode?: string;
  variantCode?: string;
  /** true when the price was typed at the till rather than taken from the catalogue */
  priceOverridden?: boolean;
};

export type SnapshotMember = {
  id: string;
  code?: string;
  name: string;
  phone?: string;
  email?: string;
  tier?: string;
  points?: number;
  totalSpend?: number;
};

export type TicketSnapshot = {
  ticketId: string;
  capturedAt: string;
  storeId: string;
  terminalId: string;
  cashier: string;
  billNo?: string;
  lines: SnapshotLine[];
  subtotal: number;
  discount: number;
  tax: number;
  serviceCharge: number;
  total: number;
  /** Raw native approval evidence, not additional receipt or pricing inputs. */
  cartDiscount?: number;
  cartDiscountType?: "amount" | "percent";
  promoDiscount?: number;
  /** what the cashier is asking for, and what the ticket would come to */
  requestedValue?: number;
  requestedLabel?: string;
  expectedTotal?: number;
  member?: SnapshotMember | null;
};

/** Preview a replacement bill discount on the pre-tax value after line discounts. */
export function previewBillAfterDiscount(
  snapshot: TicketSnapshot,
  grant: number,
  type: "percent" | "amount",
): number {
  const lineDiscount = snapshot.lines.reduce((total, line) => {
    const gross = Math.abs(line.unitPrice * line.qty);
    return total + Math.max(0, gross - Math.max(0, line.lineTotal));
  }, 0);
  const base = Math.max(0, snapshot.subtotal - lineDiscount);
  const discount = type === "percent" ? (base * Math.min(100, grant)) / 100 : grant;
  const discountedBase = Math.max(0, base - discount);
  const currentNet = Math.max(0, snapshot.subtotal - snapshot.discount);
  const serviceCharge = Math.max(0, snapshot.serviceCharge);
  const exclusiveTotal = currentNet + snapshot.tax + serviceCharge;
  const inclusiveTotal = currentNet + serviceCharge;
  const taxIsAdditional =
    Math.abs(snapshot.total - exclusiveTotal) <= Math.abs(snapshot.total - inclusiveTotal);
  const taxRate = currentNet > 0 ? Math.max(0, snapshot.tax) / currentNet : 0;
  const nextTax = taxIsAdditional ? discountedBase * taxRate : 0;
  return Math.round((discountedBase + nextTax + serviceCharge) * 100) / 100;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
};

const text = (v: unknown, max = 200): string => String(v ?? "").slice(0, max);

/** Keep enough contact context to identify a member without retaining it whole in history. */
export function maskSnapshotPhone(value: unknown): string {
  const raw = text(value, 60).trim();
  if (!raw) return "";
  if (raw.includes("•")) return raw;
  const visible = raw.slice(-4);
  return `${"•".repeat(Math.min(6, Math.max(2, raw.length - visible.length)))} ${visible}`;
}

export function maskSnapshotEmail(value: unknown): string {
  const raw = text(value, 160).trim();
  if (!raw) return "";
  if (raw.includes("•")) return raw;
  const at = raw.indexOf("@");
  if (at <= 0) return `${raw.slice(0, 1)}•••`;
  return `${raw.slice(0, 1)}•••${raw.slice(at)}`;
}

/** Coerce anything into a snapshot the approver can read and the server can compare. */
export function normalizeSnapshot(input: unknown, clearance = false): TicketSnapshot | null {
  if (!input || typeof input !== "object") return null;
  const row = input as Record<string, unknown>;
  const rawLines = Array.isArray(row["lines"]) ? (row["lines"] as unknown[]) : [];
  const lines: SnapshotLine[] = rawLines.slice(0, 300).map((l) => {
    const line = (l ?? {}) as Record<string, unknown>;
    return {
      sku: text(line["sku"], 60),
      name: text(line["name"], 160),
      qty: num(line["qty"]),
      unitPrice: num(line["unitPrice"]),
      discount: num(line["discount"]),
      lineTotal: num(line["lineTotal"]),
      ...(clearance && (line.discountType === "amount" || line.discountType === "percent") ? { discountType: line.discountType } : {}),
      ...(clearance && typeof line.couponDiscount === "number" && Number.isFinite(line.couponDiscount) ? { couponDiscount: line.couponDiscount } : {}),
      ...(clearance && line.couponCode ? { couponCode: text(line.couponCode, 160) } : {}),
      ...(clearance && line.variantCode ? { variantCode: text(line.variantCode, 160) } : {}),
      ...(line["priceOverridden"] === true ? { priceOverridden: true } : {}),
    };
  });
  const memberRow = (row["member"] ?? null) as Record<string, unknown> | null;
  return {
    ticketId: text(row["ticketId"], 80),
    capturedAt: text(row["capturedAt"], 40) || new Date().toISOString(),
    storeId: text(row["storeId"], 64),
    terminalId: text(row["terminalId"], 64),
    cashier: text(row["cashier"], 120),
    ...(row["billNo"] ? { billNo: text(row["billNo"], 40) } : {}),
    lines,
    subtotal: num(row["subtotal"]),
    discount: num(row["discount"]),
    tax: num(row["tax"]),
    serviceCharge: num(row["serviceCharge"]),
    total: num(row["total"]),
    ...(clearance && (row.cartDiscountType === "amount" || row.cartDiscountType === "percent") ? { cartDiscountType: row.cartDiscountType } : {}),
    ...(clearance && typeof row.cartDiscount === "number" && Number.isFinite(row.cartDiscount) ? { cartDiscount: row.cartDiscount } : {}),
    ...(clearance && typeof row.promoDiscount === "number" && Number.isFinite(row.promoDiscount) ? { promoDiscount: row.promoDiscount } : {}),
    ...(row["requestedValue"] === undefined || row["requestedValue"] === null
      ? {}
      : { requestedValue: num(row["requestedValue"]) }),
    ...(row["requestedLabel"] ? { requestedLabel: text(row["requestedLabel"], 120) } : {}),
    ...(row["expectedTotal"] === undefined || row["expectedTotal"] === null
      ? {}
      : { expectedTotal: num(row["expectedTotal"]) }),
    member: memberRow
      ? {
          id: text(memberRow["id"], 80),
          ...(memberRow["code"] ? { code: text(memberRow["code"], 80) } : {}),
          name: text(memberRow["name"], 160),
          ...(memberRow["phone"] ? { phone: maskSnapshotPhone(memberRow["phone"]) } : {}),
          ...(memberRow["email"] ? { email: maskSnapshotEmail(memberRow["email"]) } : {}),
          ...(memberRow["tier"] ? { tier: text(memberRow["tier"], 60) } : {}),
          ...(memberRow["points"] === undefined || memberRow["points"] === null
            ? {}
            : { points: num(memberRow["points"]) }),
          ...(memberRow["totalSpend"] === undefined || memberRow["totalSpend"] === null
            ? {}
            : { totalSpend: num(memberRow["totalSpend"]) }),
        }
      : null,
  };
}

/**
 * A stable fingerprint of everything that would make an old approval wrong:
 * the lines, their quantities and prices, the discounts, the totals, the
 * member and the value being asked for. Presentation-only fields (labels,
 * capture time, terminal) are deliberately left out.
 */
export function snapshotFingerprint(input: TicketSnapshot | null | undefined): string {
  // The request endpoint normalizes before storing. Hash the same canonical
  // representation on the till, including bounded text and numeric precision.
  const snapshot = normalizeSnapshot(input);
  if (!snapshot) return "";
  const material = [
    snapshot.ticketId,
    ...snapshot.lines.map((l) =>
      [l.sku, l.name, l.qty, l.unitPrice, l.discount, l.lineTotal].join(":"),
    ),
    snapshot.subtotal,
    snapshot.discount,
    snapshot.tax,
    snapshot.serviceCharge,
    snapshot.total,
    snapshot.requestedValue ?? "",
    snapshot.member?.id ?? "",
  ].join("|");

  // FNV-1a, so the same string gives the same fingerprint in the browser, on
  // the server and on a terminal, with no crypto and nothing asynchronous.
  let h = 0x811c9dc5;
  for (let i = 0; i < material.length; i += 1) {
    h ^= material.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, "0")}${material.length.toString(16)}`;
}

/** True when the ticket in hand is still the one that was approved. */
export const snapshotMatches = (snapshot: TicketSnapshot | null, hash: string): boolean =>
  !!hash && snapshotFingerprint(snapshot) === hash;
