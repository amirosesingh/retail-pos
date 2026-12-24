/**
 * One place for gross profit, so the dashboard and the business report can
 * never drift apart.
 *
 * The wholesale cost is the product's cost price. A line captures that cost at
 * the moment it is sold, so historic bills keep their true margin even after
 * the buying price changes. Exchange credits (negative quantity) subtract from
 * both takings and cost; free-of-charge lines earn nothing but still cost.
 */
import { receiptDiscount, receiptLineRevenue } from "./receipt-discounts";
import { extendedCost } from "./decimal-cost";
import type { CartLine, Product, Sale } from "@/core/types/pos-types";
import { lineDiscountTotal, r2 } from "@/core/types/pos-types";

export type ProfitTotals = {
  /** Takings excluding tax. */
  revenue: number;
  /** Cost of goods sold. */
  cogs: number;
  /** revenue − cogs */
  profit: number;
  /** profit as a percentage of revenue */
  marginPct: number;
};

export type ProductLookup = ReadonlyMap<string, Product>;

/** Build once per calculation, keeping the same first-match semantics as find. */
export function indexProducts(products: readonly Product[]): ProductLookup {
  const byId = new Map<string, Product>();
  for (const product of products) {
    if (!byId.has(product.id)) byId.set(product.id, product);
  }
  return byId;
}

/** Wholesale cost for one line: the captured cost, else today's cost price. */
export function lineCost(line: CartLine, products: Product[] | ProductLookup = []): number {
  const captured = typeof line.cost === "number" ? line.cost : undefined;
  const unit = captured ?? (Array.isArray(products)
    ? products.find((p) => p.id === line.productId)
    : products.get(line.productId))?.cost ?? 0;
  return extendedCost(unit, line.qty);
}

/** Net selling value of one line, after its own discounts, before tax. */
export function lineRevenue(line: CartLine): number {
  return receiptLineRevenue(line, lineDiscountTotal);
}

function receiptLineWeights(sale: Sale) {
  const discount = receiptDiscount(sale);
  return sale.lines.map(line => receiptLineRevenue(line, discount));
}

/** Pre-adjustment revenue for reconciliation, excluding tax/rounding. */
export function saleNetRevenue(sale: Sale): number {
  return r2(sale.total - sale.tax - (sale.roundingAdjustment ?? 0));
}

/** Final bill value, already discounted and rounded. Exclude tax exactly once.
 * Cash tendered can include change, so never use sale.paid for this. */
export function profitRevenue(sale: Sale): number {
  return r2(sale.total - sale.tax);
}

const allocate = (weights: number[], target: number): number[] => {
  const weightTotal = weights.reduce((sum, value) => sum + value, 0);
  if (!weights.length) return [];
  if (Math.abs(weightTotal) < 1e-10) return weights.map(() => 0);
  const last = weights.reduce((found, value, index) => (value ? index : found), weights.length - 1);
  let assigned = 0;
  const shares = weights.map((value, index) => {
    const valueAtLine = index === last ? r2(target - assigned) : r2((target * value) / weightTotal);
    assigned = r2(assigned + valueAtLine);
    return valueAtLine;
  });
  // Keep valid historical splits. If independent rounding overdraws a paid
  // line, apportion cumulative cents instead of assigning a negative remainder.
  if (weights.every(v => v >= 0) && target >= 0 &&
      shares.some((v, i) => v < 0 || (target <= r2(weightTotal) && v > r2(weights[i]!)))) {
    const cents = Math.round(target * 100);
    let cumulative = 0, previous = 0;
    return weights.map((v, i) => {
      cumulative += v;
      const through = i === last ? cents : Math.round(cents * cumulative / weightTotal);
      const share = through - previous;
      previous = through;
      return share / 100;
    });
  }
  return shares;
};

const saleUsesInclusiveTax = (sale: Sale) => {
  if (!sale.tax) return false;
  const discountedTicket = r2(sale.subtotal - sale.discount);
  const settled = r2(sale.total - (sale.roundingAdjustment ?? 0));
  return settled === discountedTicket;
};

/** Allocate the stored tax total using each line's taxable weight. */
export function saleLineTaxes(sale: Sale): number[] {
  const raw = receiptLineWeights(sale);
  const discounted = allocate(raw, r2(sale.subtotal - sale.discount));
  return allocate(
    discounted.map((value, index) => value * Math.max(0, sale.lines[index]?.taxRate ?? 0)),
    sale.tax,
  );
}

/**
 * Allocate the stored bill revenue back to its lines. This is what reports use:
 * it includes bill-level discounts, coupons and inclusive tax while preserving
 * the exact stored total down to the final cent.
 */
export function saleLineRevenues(sale: Sale): number[] {
  const raw = receiptLineWeights(sale);
  if (!raw.length) return [];
  const discounted = allocate(raw, r2(sale.subtotal - sale.discount));
  if (!saleUsesInclusiveTax(sale)) return discounted;
  const taxes = saleLineTaxes(sale);
  return discounted.map((value, index) => r2(value - (taxes[index] ?? 0)));
}

/** Spread the receipt adjustment over paid lines without changing the saved
 * tax, discounts or gift values. Allocate in cumulative cents to avoid drift. */
export function profitLineRevenues(sale: Sale): number[] {
  let amounts = saleLineRevenues(sale);
  // A replacement and a credit can cancel. A zero denominator for the
  // bill allocation must not turn both item revenues into zero.
  if (amounts.every(amount => amount === 0) && sale.lines.some(line => line.qty < 0)) {
    const signed = receiptLineWeights(sale);
    if (r2(signed.reduce((sum, value) => sum + value, 0)) === 0) amounts = signed;
  }
  const delta = Math.round((profitRevenue(sale) - amounts.reduce((a, b) => a + b, 0)) * 100);
  if (!delta || !amounts.length) return amounts;
  const hasSale = amounts.some(amount => amount > 0);
  const weights = amounts.map(amount => Math.round((hasSale ? Math.max(0, amount) : Math.abs(amount)) * 100));
  const weight = weights.reduce((a, b) => a + b, 0);
  if (!weight) return amounts;
  let cumulative = 0, assigned = 0;
  return amounts.map((amount, i) => {
    cumulative += weights[i]!;
    const through = Math.round(delta * cumulative / weight);
    const result = r2(amount + (through - assigned) / 100);
    assigned = through;
    return result;
  });
}

/** Gross profit of one line: (selling price − wholesale cost) × quantity. */
export function lineProfit(line: CartLine, products: Product[] = []): number {
  return r2(lineRevenue(line) - lineCost(line, products));
}

/** Roll a set of bills up into revenue, COGS, profit and margin. */
export function profitOf(sales: Sale[], products: Product[] | ProductLookup = []): ProfitTotals {
  const byId = Array.isArray(products) ? indexProducts(products) : products;
  let revenue = 0;
  let cogs = 0;
  for (const sale of sales) {
    if (sale.refunded) continue;
    revenue += profitRevenue(sale);
    for (const line of sale.lines) cogs += lineCost(line, byId);
  }
  revenue = r2(revenue);
  cogs = r2(cogs);
  const profit = r2(revenue - cogs);
  return { revenue, cogs, profit, marginPct: revenue > 0 ? (profit / revenue) * 100 : 0 };
}

export type HourlyProfit = { hour: string; revenue: number; cogs: number; profit: number };

/** Revenue and profit per hour of the day, for the trading-pattern chart. */
export function hourlyProfit(
  sales: Sale[],
  products: Product[] = [],
  hourOf: (value: string) => number = (value) => new Date(value).getHours(),
): HourlyProfit[] {
  const byId = indexProducts(products);
  const hours: HourlyProfit[] = Array.from({ length: 24 }, (_, h) => ({
    hour: `${h}:00`,
    revenue: 0,
    cogs: 0,
    profit: 0,
  }));
  for (const sale of sales) {
    if (sale.refunded) continue;
    const bucket = hours[hourOf(sale.createdAt)];
    if (!bucket) continue;
    bucket.revenue += profitRevenue(sale);
    for (const line of sale.lines) bucket.cogs += lineCost(line, byId);
  }
  return hours.map((h) => ({
    hour: h.hour,
    revenue: r2(h.revenue),
    cogs: r2(h.cogs),
    profit: r2(h.revenue - h.cogs),
  }));
}
