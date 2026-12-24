import { clearanceBreaches } from "../../electron/shared/clearance-approval.mjs";
import {
  percentDiscount,
  r2,
  lineDiscountTotal,
  type CartLine,
  type Product,
  type Sale,
  type Promotion,
} from "@/core/types/pos-types";
import { appliesAt, withinCampaign } from "./clearance-campaign";
import { extendedGift } from "./promotion-gifts";
import { recordId } from "./sale-identity";

export function upToOffer(rule?: Promotion) {
  return rule?.saleCampaign?.mode === "up_to" || rule?.saleCampaign?.mode === "item_limits";
}

/** A discretionary offer may never remove a guaranteed fixed price. */
function preferredOffer(rule: Promotion, prior?: Promotion) {
  if (!prior) return true;
  if (upToOffer(rule) !== upToOffer(prior)) return !upToOffer(rule);
  return rule.value! > prior.value! || (rule.value === prior.value && rule.id < prior.id);
}

export function itemSaleOffers(
  rules: Promotion[],
  day: string,
  cluster?: string | null,
  branch?: string | null,
  now = Date.now(),
) {
  const offers = new Map<string, Promotion>();
  for (const rule of rules) {
    if (
      rule.type !== "item_sale" ||
      !rule.active ||
      (rule.codeClusterId && rule.codeClusterId !== cluster) ||
      (rule.startDate && rule.startDate > day) ||
      (rule.endDate && rule.endDate < day) ||
      rule.valueType !== "percent" ||
      !Number.isFinite(rule.value) ||
      !(rule.value! > 0 && rule.value! <= 100)
    )
      continue;
    const campaign = rule.saleCampaign;
    if (campaign && (!appliesAt(campaign, branch, cluster) || !withinCampaign(campaign, now)))
      continue;
    for (const product of campaign?.productIds ??
      (rule.saleProductId ? [rule.saleProductId] : [])) {
      const id = recordId(product);
      const prior = offers.get(id);
      const offer = campaign?.mode === "item_limits"
        ? { ...rule, value: campaign.itemLimits?.[id] }
        : rule;
      if (!offer.value || offer.value > 100) throw new Error("Refresh the campaign item limits.");
      if (preferredOffer(offer, prior)) offers.set(id, offer);
    }
  }
  return offers;
}

function selectedOverLimit(line: CartLine, rule: Promotion) {
  const choice = line.clearanceChoice;
  return choice &&
    upToOffer(rule) &&
    choice.campaignId === rule.id &&
    choice.revision === rule.saleCampaign?.revision &&
    choice.percent > rule.value!
    ? { chosen: choice.percent }
    : {};
}

// Only the existing single spend gift is exempt in both sale writers.
// A configured item or multi-gift on clearance is a zero-priced sale line.
function reviewGift(line: CartLine, rules: Promotion[]) {
  return line.foc && rules.some(p => p.id === line.promoId && extendedGift(p));
}

export function clearanceTerms(
  lines: CartLine[],
  offers: Map<string, Promotion>,
  rules: Promotion[] = [],
  products: Product[] = [],
) {
  return lines.flatMap((line, index) => {
    const rule = offers.get(recordId(line.productId));
    if (!rule?.saleCampaign) return [];
    const gift = reviewGift(line, rules);
    const base = gift
      ? products.find((p) => recordId(p.id) === recordId(line.productId))?.price
      : line.itemSaleBasePrice;
    if (
      (!gift && (line.foc || rule.id !== line.promoId)) ||
      base === undefined || (gift && base === 0) ||
      line.credit ||
      line.bookingId ||
      line.bookingRef ||
      line.qty <= 0
    )
      return [];
    return [
      {
        index,
        sku: line.productId,
        base,
        limit: rule.value!,
        campaign: rule.id,
        revision: rule.saleCampaign.revision,
        ...selectedOverLimit(line, rule),
      },
    ];
  });
}

/** Rebuild campaign terms at sale commit from the current scoped catalogue and
 * the actual receipt amounts, including variant prices and allocated coupons. */
export function clearanceAtSale(
  sale: Pick<Sale, "lines" | "subtotal" | "discount">,
  offers: Map<string, Promotion>,
  products: Product[],
  rules: Promotion[] = [],
) {
  const terms = sale.lines.flatMap((line, index) => {
    const offer = offers.get(recordId(line.productId));
    if (
      !offer?.saleCampaign ||
      line.credit ||
      (line.foc && !reviewGift(line, rules)) ||
      line.bookingId ||
      line.bookingRef ||
      line.qty <= 0
    )
      return [];
    const product = products.find((p) => recordId(p.id) === recordId(line.productId));
    if (!product) throw new Error("Refresh the catalogue before charging this clearance item.");
    const base = product.variants?.find((v) => v.code === line.variantCode)?.price ?? product.price;
    if (base === 0) return [];
    if (
      !Number.isFinite(base) ||
      base < 0 ||
      (!upToOffer(offer) && line.price > itemSalePrice(base, offer.value!))
    )
      throw new Error("Review the current fixed clearance price before charging.");
    return [
      {
        index,
        sku: line.productId,
        base,
        limit: offer.value!,
        campaign: offer.id,
        revision: offer.saleCampaign.revision,
        ...selectedOverLimit(line, offer),
      },
    ];
  });
  if (!terms.length) return { terms, breaches: [] };
  const snapshot = {
    subtotal: sale.subtotal,
    discount: sale.discount,
    lines: sale.lines.map((line) => ({
      sku: line.productId,
      qty: line.qty,
      unitPrice: line.price,
      lineTotal: r2(line.price * line.qty - Math.sign(line.qty) * lineDiscountTotal(line)),
    })),
  };
  const breaches = clearanceBreaches(snapshot, terms);
  if (!breaches) throw new Error("Refresh the clearance prices before charging.");
  return { terms, breaches };
}

export function itemSalePrice(price: number, percent: number) {
  return r2(price - percentDiscount(price, percent));
}

export function priceItemSales(lines: CartLine[], offers: Map<string, Promotion>): CartLine[] {
  return lines.map((line) => {
    const base = line.priceOverridden
      ? (line.originalPrice ?? line.price)
      : (line.itemSaleBasePrice ?? line.price);
    const rule = offers.get(recordId(line.productId));
    // Returns and booked items carry the price agreed on their original receipt.
    if (line.credit || line.qty <= 0 || line.bookingId || line.bookingRef) {
      if (line.itemSaleBasePrice === undefined) return line;
      const { itemSaleBasePrice: _originalBase, clearanceChoice: _choice, ...receiptLine } = line;
      return receiptLine;
    }
    if (!rule || line.foc || (line.priceOverridden && !rule.saleCampaign) || base <= 0) {
      if (line.itemSaleBasePrice === undefined && !line.clearanceChoice) return line;
      const { itemSaleBasePrice, clearanceChoice: _choice, promoId: _saleRule, ...clean } = line;
      return {
        ...clean,
        price: line.priceOverridden ? line.price : (itemSaleBasePrice ?? line.price),
      };
    }
    const { clearanceChoice: choice, ...rest } = line;
    const validChoice =
      upToOffer(rule) &&
      choice?.campaignId === rule.id &&
      choice.revision === rule.saleCampaign!.revision &&
      Number.isFinite(choice.percent) &&
      choice.percent >= 0 &&
      choice.percent <= 100;
    const percent = upToOffer(rule) ? (validChoice ? choice.percent : 0) : rule.value!;
    const price = itemSalePrice(base, percent);
    return {
      ...rest,
      ...(validChoice ? { clearanceChoice: choice } : {}),
      price: line.priceOverridden ? Math.min(price, line.price) : price,
      itemSaleBasePrice: base,
      promoId: rule.id,
    };
  });
}
