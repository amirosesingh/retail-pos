import { r2, type CartLine, type Promotion } from "@/core/types/pos-types";
import { appliesAt, withinCampaign } from "./clearance-campaign";
import { recordId } from "./sale-identity";

export function itemSaleOffers(rules: Promotion[], day: string, cluster?: string | null, branch?: string | null, now = Date.now()) {
  const offers = new Map<string, Promotion>();
  for (const rule of rules) {
    if (rule.type !== "item_sale" || !rule.active ||
        (rule.codeClusterId && rule.codeClusterId !== cluster) ||
        (rule.startDate && rule.startDate > day) || (rule.endDate && rule.endDate < day) ||
        rule.valueType !== "percent" || !Number.isFinite(rule.value) || !(rule.value! > 0 && rule.value! <= 100)) continue;
    const campaign = rule.saleCampaign;
    if (campaign && (!appliesAt(campaign, branch, cluster) || !withinCampaign(campaign, now))) continue;
    for (const product of campaign?.productIds ?? (rule.saleProductId ? [rule.saleProductId] : [])) {
      const id = recordId(product);
      const prior = offers.get(id);
      if (!prior || rule.value! > prior.value! || (rule.value === prior.value && rule.id < prior.id)) offers.set(id, rule);
    }
  }
  return offers;
}

export function itemSalePrice(price: number, percent: number) {
  return r2(price - r2(price * percent / 100));
}

export function priceItemSales(lines: CartLine[], offers: Map<string, Promotion>): CartLine[] {
  return lines.map(line => {
    const base = line.itemSaleBasePrice ?? line.price;
    const rule = offers.get(recordId(line.productId));
    // Returns and booked items carry the price agreed on their original receipt.
    if (line.credit || line.qty <= 0 || line.bookingId || line.bookingRef) {
      if (line.itemSaleBasePrice === undefined) return line;
      const { itemSaleBasePrice: _originalBase, ...receiptLine } = line;
      return receiptLine;
    }
    if (!rule || line.foc || line.priceOverridden || base <= 0) {
      if (line.itemSaleBasePrice === undefined) return line;
      const { itemSaleBasePrice, promoId: _saleRule, ...clean } = line;
      return { ...clean, price: line.priceOverridden ? line.price : itemSaleBasePrice };
    }
    return { ...line, price: itemSalePrice(base, rule.value!), itemSaleBasePrice: base, promoId: rule.id };
  });
}
