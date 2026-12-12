import { z } from "zod";
import { lineDiscountTotal, type CartLine, type Promotion } from "@/core/types/pos-types";
import { sameRecordId } from "./sale-identity";

const quantity = z.number().int().positive().max(2147483647);
const giftTerms = z
  .object({
    version: z.literal(1),
    free: quantity,
    buy: z
      .object({
        productId: z.string().uuid(),
        quantity,
        repeat: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict();

export function extendedGift(rule: Promotion) {
  return rule.type === "foc" && (!!rule.focPurchase || (rule.focQty ?? 1) !== 1);
}

// The promotion type discriminates the existing per-rule JSON column. Older
// tills ignore this type instead of interpreting an item condition as spend $0.
export function giftFields(rule: Promotion) {
  if (!extendedGift(rule)) return {};
  return {
    promo_type: "foc_offer",
    tier_rates: giftTerms.parse({ version: 1, free: rule.focQty, buy: rule.focPurchase }),
  };
}

export function readGiftFields(value: unknown): Partial<Promotion> {
  let terms = value;
  if (typeof terms === "string") {
    try {
      terms = JSON.parse(terms);
    } catch {
      terms = null;
    }
  }
  const result = giftTerms.safeParse(terms);
  if (!result.success) return { type: "foc", active: false, focInvalid: true };
  return {
    type: "foc",
    focQty: result.data.free,
    focPurchase: result.data.buy,
    tierRates: undefined,
  };
}

export function giftCount(rule: Promotion, purchased: number) {
  const buy = rule.focPurchase;
  const free = rule.focQty ?? 1;
  if (rule.focInvalid || !Number.isSafeInteger(free) || free <= 0 || free > 2147483647) return 0;
  if (!buy) return free;
  if (!buy.productId || !Number.isSafeInteger(buy.quantity) || buy.quantity <= 0) return 0;
  const sets = Math.floor(purchased / buy.quantity);
  const count = free * (buy.repeat ? sets : Math.min(sets, 1));
  return Number.isSafeInteger(count) && count > 0 && count <= 2147483647 ? count : 0;
}

export function paidQuantity(lines: readonly CartLine[], productId: string) {
  return lines.reduce((count, line) => {
    if (
      !sameRecordId(line.productId, productId) ||
      line.credit ||
      line.foc ||
      line.bookingId ||
      line.bookingRef ||
      !(line.qty > 0) ||
      !(line.price * line.qty > lineDiscountTotal(line))
    )
      return count;
    return count + line.qty;
  }, 0);
}

export function giftMatches(lines: readonly CartLine[], gift: CartLine | null) {
  const existing = lines.filter((line) => line.foc && !line.credit);
  if (!gift) return existing.length === 0;
  const line = existing[0];
  return (
    existing.length === 1 &&
    line.productId === gift.productId &&
    line.promoId === gift.promoId &&
    line.qty === gift.qty &&
    line.price === 0 &&
    !line.discount &&
    !line.couponDiscount
  );
}

export function reconcileGift(lines: CartLine[], gift: CartLine | null) {
  if (giftMatches(lines, gift)) return lines;
  const purchases = lines.filter((line) => !line.foc || line.credit);
  return gift ? [...purchases, gift] : purchases;
}
