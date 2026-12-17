# Retail POS feature checklist

[Back to the task tracker](TASK_TRACKER.md)

Use one checkbox per recommendation. A tick means the whole workflow has
passed its acceptance checks on Beta. Add the PR, tested revision and evidence
beside the tick. Record Production separately. Leave partial work unchecked.
Existing tools are listed so that improvements extend the same workflow.

## Highest priority

- [ ] **1. Daily reconciliation** — In progress. Extend Shift history to compare saved expected and counted cash, card and digital amounts. Review each difference by shop, day and shift, including missing counts and later corrections. A difference can prompt a missed-bill review but never creates a sale.
- [ ] **2. Bank settlement reconciliation** — Match machine totals against imported statement entries, fees and deposits. Flag partial, duplicate and unmatched settlements for review.
- [ ] **3. Inventory ageing** — Improve the existing Slow movers view in Retail Performance. Include positive stock with no sales, show 30, 60, 90, 180 and 365 day inactivity, and use reliable receipt evidence for age. Keep unavailable history distinct from zero. Restrict cost values.
- [ ] **4. Reorder suggestions** — Extend existing reorder alerts with recent demand, supplier lead time and orders in transit. Require review before ordering.
- [ ] **5. Size and colour stock matrix** — Reuse labelled barcodes. Show quantities by style, size, colour and branch only where variants have independent stock records. Prevent double counting.
- [ ] **6. Stock discrepancy review** — Bring negative stock, count variances, unusual adjustments and incomplete movement evidence into one review with links to the original records.
- [ ] **7. Clearance performance** — Compare units sold, discounts, remaining stock and permitted margin by campaign and shop using the recorded sale-time rule.

## Advanced business features

- [ ] **8. Sell-through analysis** — Show the share of available units sold in a selected period, accounting for returns and receipts. Flag incomplete opening history.
- [ ] **9. ABC inventory analysis** — Rank products by revenue contribution over the chosen period and explain the class thresholds.
- [ ] **10. Branch transfer suggestions** — Recommend a source, destination and quantity from verified surplus and demand. Send approved proposals through existing transfers.
- [ ] **11. Lost sales** — Record an unavailable product or size and requested quantity separately from transactions. Summarize demand by shop.
- [ ] **12. Customer purchase analysis** — Membership work is on hold. When authorized, show repeat purchases and inactivity with the existing privacy controls.
- [ ] **13. Supplier performance** — Compare promised and actual delivery, price changes, shortages and damaged units from purchase and receiving records.
- [ ] **14. Staff performance** — Extend existing cashier summaries with authorized returns, discounts, basket value and comparable periods.
- [ ] **15. Scheduled reports** — Configure daily, weekly and monthly delivery, recheck access at delivery time and record failures. No recipient is preapproved.
- [ ] **16. Product images** — Support images in Inventory, Selling, Purchasing and details, with offline fallback and bounded image sizes.

## Verification

Check allowed and denied access, branch restrictions, accuracy, empty and
incomplete reads, responsive layout and affected web and native paths. Record
release evidence with the corresponding feature. The reviewed Reports
redesign is tracked separately in [#591](https://github.com/amirosesingh/retail-pos/pull/591).
