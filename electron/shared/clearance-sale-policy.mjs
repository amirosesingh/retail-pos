import { committedClearanceBill, requiredClearancePercent } from "./clearance-receipt.mjs";
import { r2, percentDiscount } from "./discount-math.mjs";
import { matchesPreviousFixedPrice } from "./clearance-approval.mjs";
import { settleRoundedTotal } from "./rounding.mjs";

const normalizeId = (value) => String(value ?? "").toLowerCase();
const parse = (value) => (typeof value === "string" ? JSON.parse(value) : value);
// Tax and cash rounding belong to the business scope (Global, Cluster, Branch).
// Global field records replace columns on the base row; scoped patches inherit
// individual settings and never override a section that head office has locked.
function clearanceCheckoutSettings(context) {
  const global = { ...context.settings };
  for (const { key, value } of context.settingFields ?? []) {
    const column = key.slice("pos_field:".length);
    if (["enable_tax", "tax_mode", "tax_percentage", "integration_settings"].includes(column))
      global[column] = value;
  }
  let tax = {
    enabled: !!global.enable_tax,
    rate: Number(global.tax_percentage ?? 0),
    mode: global.tax_mode,
  };
  let rounding = parse(global.integration_settings ?? {})?.rounding;
  const locks = new Set(
    (context.settingLocks ?? []).filter((row) => row.locked).map((row) => row.section),
  );
  for (const tier of ["CLUSTER", "BRANCH"]) {
    for (const row of context.settingOverrides ?? []) {
      if (row.scope !== tier || locks.has(row.section)) continue;
      const patch = parse(row.patch);
      if (row.section === "tax" && patch?.tax) tax = { ...tax, ...patch.tax };
      if (row.section === "rounding" && patch?.integrations?.rounding)
        rounding = { ...rounding, ...patch.integrations.rounding };
    }
  }
  return { tax, rounding };
}

export function assessClearanceSale(sale, items, context, choices = [], now = Date.now(), roundingVersion = 2) {
  const { campaigns, products, prices, promotions, day } = context;
  const ids = new Set(items.map((item) => normalizeId(item.product_id)));
  if (
    !Array.isArray(choices) ||
    choices.some(
      (c) => !c || !Number.isInteger(c.index) || c.index < 0 || c.index >= items.length,
    ) ||
    new Set(choices.map((c) => c.index)).size !== choices.length
  )
    throw new Error("Review the selected clearance rates before charging.");
  const offers = new Map();
  function consider(product, offer) {
    const key = normalizeId(product),
      prior = offers.get(key);
    if (!ids.has(key)) return;
    if (
      !prior ||
      (offer.fixed && !prior.fixed) ||
      (offer.fixed === prior.fixed &&
        (offer.limit > prior.limit ||
          (offer.limit === prior.limit && offer.campaign < prior.campaign)))
    )
      offers.set(key, offer);
  }
  for (const row of campaigns) {
    for (const [campaign, rule] of Object.entries(parse(row.value))) {
      if (
        rule.active !== true ||
        (rule.startsAt && Date.parse(rule.startsAt) > now) ||
        (rule.endsAt && Date.parse(rule.endsAt) <= now)
      )
        continue;
      if (
        !Array.isArray(rule.productIds) ||
        !rule.revision ||
        !(rule.percent > 0 && rule.percent <= 100)
      )
        throw new Error("The clearance campaign is incomplete. Refresh the catalogue.");
      for (const sku of rule.productIds) {
        const limit = row.key === "clearance_campaigns_item_limits_v1"
          ? rule.itemLimits?.[normalizeId(sku)] : rule.percent;
        if (!Number.isFinite(limit) || limit <= 0 || limit > 100)
          throw new Error("The clearance item limit is unavailable. Refresh the catalogue.");
        consider(sku, {
          campaign: normalizeId(campaign),
          revision: normalizeId(rule.revision),
          limit,
          fixed: row.key === "clearance_campaigns_v1",
        });
      }
    }
  }
  function noCampaign() {
    if (choices.length)
      throw new Error("The selected clearance campaign changed. Review the bill.");
    return { terms: [], required: 0 };
  }
  if (!offers.size) return noCampaign();
  const applicable = promotions.filter(
    (row) =>
      !row.deleted_at &&
      row.is_active &&
      (!row.start_date || String(row.start_date).slice(0, 10) <= day) &&
      (!row.end_date || String(row.end_date).slice(0, 10) >= day),
  );
  for (const row of applicable)
    if (
      row.promo_type === "item_sale" &&
      (!row.code_cluster_id || row.code_cluster_id === context.cluster) &&
      Number(row.discount_percent) > 0 &&
      Number(row.discount_percent) <= 100
    )
      consider(row.foc_product_id, {
        campaign: normalizeId(row.id),
        limit: Number(row.discount_percent),
        fixed: true,
      });
  if (![...offers.values()].some((offer) => offer.revision)) return noCampaign();

  const bill = committedClearanceBill(sale, items);
  const settings = clearanceCheckoutSettings(context);
  const net = r2(bill.subtotal - bill.discount);
  const rate = settings.tax.enabled ? Number(settings.tax.rate || 0) / 100 : 0;
  const tax = settings.tax.mode === "inclusive" ? r2(net - net / (1 + rate)) : r2(net * rate);
  const unrounded = settings.tax.mode === "inclusive" ? net : r2(net + tax);
  const tenders = parse(sale.payments ?? []);
  const method = tenders.length
    ? tenders.reduce((a, b) => (Number(a.amount) >= Number(b.amount) ? a : b)).method
    : sale.payment_type;
  const { total, adjustment } = settleRoundedTotal(unrounded, settings.rounding, method);
  if (
    bill.tax !== tax ||
    Number(sale.total_amount) !== total ||
    Number(sale.rounding_adjustment ?? 0) !== adjustment
  )
    throw new Error(
      "The clearance total or payment rounding changed. Review the bill before charging.",
    );
  const productMap = new Map(products.map((p) => [normalizeId(p.id), p]));
  const overrides = new Map();
  const priority = { global: 0, cluster: 1, branch: 2, terminal: 3 };
  for (const row of prices) {
    const sku = normalizeId(row.key.slice("product_price:".length)),
      rank = priority[row.scope.toLowerCase()];
    if (rank >= (overrides.get(sku)?.rank ?? -1))
      overrides.set(sku, { rank, value: parse(row.value) });
  }
  const eligibleFree = applicable
    .filter(
      (p) =>
        p.promo_type === "foc" &&
        p.foc_product_id &&
        Number(p.min_spend ?? 0) <= r2(bill.lines.reduce((n, l) => n + l.lineTotal, 0)),
    )
    .sort((a, b) => Number(b.min_spend ?? 0) - Number(a.min_spend ?? 0));
  let freeCount = 0;
  const terms = [];
  const previousFixed = new Set();
  for (const [index, line] of bill.lines.entries()) {
    const offer = offers.get(line.sku);
    if (!offer?.revision || line.qty <= 0) continue;
    const row = items[index],
      product = productMap.get(line.sku);
    if (
      row.is_foc &&
      eligibleFree[0] &&
      normalizeId(row.promo_id) === normalizeId(eligibleFree[0].id) &&
      normalizeId(eligibleFree[0].foc_product_id) === line.sku &&
      line.unitPrice === 0 &&
      ++freeCount === 1 &&
      line.qty === 1
    )
      continue;
    if (!product) throw new Error("The clearance product is unavailable. Refresh the catalogue.");
    const variant = (parse(product.barcode_variants) ?? []).find((v) => v.code === line.variant);
    const base = Number(
      variant?.price ?? overrides.get(line.sku)?.value.selling_price ?? product.selling_price,
    );
    if (!Number.isFinite(base) || base < 0)
      throw new Error("The clearance product price is unavailable.");
    if (!base) continue;
    if (offer.fixed && line.unitPrice > r2(base - percentDiscount(base, offer.limit))) {
      // Only an exact server reconstruction of the prior fixed price qualifies.
      if (roundingVersion !== 1 || !matchesPreviousFixedPrice(base, offer.limit, line.unitPrice))
        throw new Error("Review the current fixed clearance price before charging.");
      previousFixed.add(index);
    }
    const choice = choices.find((t) => t.index === index);
    if (
      choice &&
      (offer.fixed ||
        normalizeId(choice.campaignId) !== offer.campaign ||
        normalizeId(choice.revision) !== offer.revision ||
        !Number.isFinite(choice.percent) ||
        choice.percent < 0 ||
        choice.percent > 100)
    )
      throw new Error("The selected clearance percentage changed. Review the bill.");

    terms.push({
      index,
      sku: line.sku,
      base,
      limit: offer.limit,
      campaign: offer.campaign,
      revision: offer.revision,
      ...(!offer.fixed && choice?.percent > offer.limit ? { chosen: choice.percent } : {}),
    });
  }
  const activeLines = new Set(terms.map((term) => term.index));
  if (choices.some((choice) => !activeLines.has(choice.index)))
    throw new Error("The selected clearance campaign changed. Review the bill.");
  return { bill, terms, required: requiredClearancePercent(bill, terms, previousFixed) };
}
