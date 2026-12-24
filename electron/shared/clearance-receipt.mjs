import { lineDiscountTotal, r2 } from "./discount-math.mjs";
import { clearanceBreaches } from "./clearance-approval.mjs";

const invalid = () => {
  throw new Error("Refresh the bill and obtain approval for the current clearance prices.");
};
const id = (value) => String(value ?? "").toLowerCase();
const money = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value)) invalid();
  return value;
};

function receiptLine(sku, variant, qty, unitPrice, discount, discountType, coupon, couponCode) {
  if (!sku || !["percent", "amount"].includes(discountType) || !Number.isInteger(qty) || qty === 0)
    invalid();
  const price = money(unitPrice);
  const value = money(discount);
  const couponDiscount = money(coupon);
  const lineTotal = r2(
    price * qty -
      Math.sign(qty) *
        lineDiscountTotal({ price, qty, discount: value, discountType, couponDiscount }),
  );
  return {
    sku: id(sku),
    variant: variant ?? "",
    qty,
    unitPrice: price,
    discount: value,
    discountType: value ? discountType : "amount",
    couponDiscount,
    couponCode: couponCode ?? "",
    lineTotal,
  };
}

// Only the financial fields the manager reviews are retained. Credentials,
// contact details, payment rounding and tender selection are not approval facts.
export function reviewedClearanceBill(snapshot, couponCode) {
  if (
    !snapshot?.billNo ||
    snapshot.ticketId !== snapshot.billNo ||
    !snapshot.storeId ||
    !Array.isArray(snapshot.lines) ||
    !snapshot.lines.length ||
    snapshot.lines.length > 300
  )
    invalid();
  const lines = snapshot.lines.map((line) => {
    const verified = receiptLine(
      line.sku,
      line.variantCode,
      line.qty,
      line.unitPrice,
      line.discount,
      line.discountType,
      line.couponDiscount,
      line.couponCode,
    );
    if (verified.lineTotal !== line.lineTotal) invalid();
    return verified;
  });
  return {
    branch: snapshot.storeId,
    bill: snapshot.billNo,
    member: id(snapshot.member?.id),
    coupon: couponCode ?? "",
    subtotal: money(snapshot.subtotal),
    discount: money(snapshot.discount),
    tax: money(snapshot.tax),
    lines,
  };
}

export function committedClearanceBill(sale, items) {
  if (!sale?.store_id || !sale.bill_number || !Array.isArray(items) || !items.length) invalid();
  const lines = items.map((row) => {
    if (
      id(row.sale_id) !== id(sale.id) ||
      (row.branch_id && row.branch_id !== sale.store_id) ||
      (Number(row.discount_percent) && Number(row.discount_amount))
    )
      invalid();
    return receiptLine(
      row.product_id,
      row.variant_code,
      Number(row.quantity),
      Number(row.unit_price),
      Number(row.discount_percent) || Number(row.discount_amount || 0),
      Number(row.discount_percent) ? "percent" : "amount",
      Number(row.coupon_discount ?? 0),
      row.coupon_code,
    );
  });
  const subtotal = money(Number(sale.subtotal_amount));
  if (r2(lines.reduce((sum, line) => sum + line.qty * line.unitPrice, 0)) !== subtotal) invalid();
  return {
    branch: sale.store_id,
    bill: sale.bill_number,
    member: id(sale.member_id),
    coupon: sale.coupon_code ?? "",
    subtotal,
    discount: money(Number(sale.discount_amount)),
    tax: money(Number(sale.tax_amount ?? 0)),
    lines,
  };
}

// Canonical terms are reconstituted in each writer from the locked catalogue.
// A chosen rate can differ from the effective amount on very low priced items.
export function clearanceMaterial(bill, terms) {
  return JSON.stringify([
    bill.branch,
    bill.bill,
    bill.member,
    bill.coupon,
    bill.subtotal,
    bill.discount,
    bill.tax,
    bill.lines.map((l) => [
      l.sku,
      l.variant,
      l.qty,
      l.unitPrice,
      l.discount,
      l.discountType,
      l.couponDiscount,
      l.couponCode,
      l.lineTotal,
    ]),
    terms.map((t) => [
      t.index,
      id(t.sku),
      t.base,
      t.limit,
      id(t.campaign),
      id(t.revision),
      t.chosen ?? 0,
    ]),
  ]);
}

export function requiredClearancePercent(bill, terms, previousFixed) {
  const result = clearanceBreaches(bill, terms, previousFixed);
  if (!result) invalid();
  return Math.max(0, ...result.map((row) => row.percent));
}
