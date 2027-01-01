# Retail POS feature checklist

[Current work and release evidence](TASK_TRACKER.md#current-handoff-and-release-evidence)
· [Owner decisions](PROJECT_MEMORY.md)
· [Workflow rules](pos-workflow-rules.md#workflow-index)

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

## Verified Beta web workflows

These checks cover the named web actions only. Follow each evidence link
for the tested environment, release status and remaining platform checks.

- [x] **Web login and sign-out** — [#753](https://github.com/amirosesingh/retail-pos/pull/753), Beta `f3fede4c5`. [Home during a delayed catalogue read and sign-out across reload](TASK_TRACKER.md#progressive-web-sign-in-and-sign-out).
- [x] **Register discount and last bill menu** — #755 and [#756](https://github.com/amirosesingh/retail-pos/pull/756), Beta `b923113f3`. [Item subtitle, last bill actions and one reconciled test sale](TASK_TRACKER.md#register-web-release-v14125). Paper printing remains unverified.
- [x] **Additional stock at zero or with existing units** — #758 and [#759](https://github.com/amirosesingh/retail-pos/pull/759), Beta `50b034eec`. [Existing, active zero and archived zero cases](TASK_TRACKER.md#confirming-shared-stock-movements) agreed with accepted balances after the separate test count correction.
- [x] **Loading placeholders and sidebar stability** — #762–[#764](https://github.com/amirosesingh/retail-pos/pull/764), Beta `1f8968fc6`. [Hosted checks and progressive rendering](TASK_TRACKER.md#skeleton-loading-and-progressive-inventory).
- [x] **Search and navigation during web loading** — #766–[#769](https://github.com/amirosesingh/retail-pos/pull/769), Beta `8c5e6cfd2`. [Active and archived lookups and route changes](TASK_TRACKER.md#navigating-during-web-sign-in). Large multi-page delivery was simulated on Beta and measured separately in Production.

- [x] **Shared-price checkout and stock refresh** — [#710](https://github.com/amirosesingh/retail-pos/pull/710), Beta `86da2380d`. Two browser sessions and one reconciled manual cash sale.
- [x] **Shop price save and single-register checkout** — [#711](https://github.com/amirosesingh/retail-pos/pull/711), Beta `ee0648311`. The QA711 test reconciled the shop price, one payment and one stock deduction. Shared and online prices stayed unchanged. Web v1.4.115 shipped through #712. [Second register and other-shop checks remain open](TASK_TRACKER.md#pending-work).
- [x] **Register search and cancellation of an unpaid hold** — [#740](https://github.com/amirosesingh/retail-pos/pull/740) and [#741](https://github.com/amirosesingh/retail-pos/pull/741), Beta `51b031225`. The [hosted check](TASK_TRACKER.md#register-verification) covered search, the held count, reopening and cancellation. Physical scanning remains separate.
- [x] **Daily Sales filters on an existing test bill** — [#685](https://github.com/amirosesingh/retail-pos/pull/685), Beta `99d553830`, verified in the [combined #687 review](TASK_TRACKER.md#25-december-2026--daily-sales-visibility). Workbook read-back was isolated.
- [x] **Shared price workbook and dated cost edits** — [#651](https://github.com/amirosesingh/retail-pos/pull/651), Beta `400201cde`. [Two shared price changes and restoration, all three cost date choices and earlier bill comparison](TASK_TRACKER.md#22-december-2026--catalogue-updates-from-excel). Verified receipt dates and branch price workbooks had isolated coverage.
- [x] **Catalogue search** — [#682](https://github.com/amirosesingh/retail-pos/pull/682), Beta `03df1cb60`. [Active and archived lookups, filter restoration and register search](TASK_TRACKER.md#25-december-2026--web-startup-and-catalogue-latency).
- [x] **Separate stock intake** — [#690](https://github.com/amirosesingh/retail-pos/pull/690), Beta `db5ab4262`. [Add stock, sell regular units first, confirm removal of the remainder and reconcile the full receipt](TASK_TRACKER.md#25-december-2026--separate-stock-intake-in-report-management). The [lost-reply fix](TASK_TRACKER.md#25-december-2026--retry-a-stock-intake-after-losing-confirmation) was exercised in isolation.

## Related work already available

These are narrower capabilities within the recommendations above. Leave the
parent recommendation open until all its acceptance checks pass.

| Recommendation | Evidence available | What remains |
| --- | --- | --- |
| 1. Daily reconciliation | [Shift history](../src/routes/shifts.tsx) already uses the [shift comparison](../src/lib/shift-reconciliation.ts). | Verify end-to-end totals, missing counts and later corrections across shops, days and shifts. Bank statement matching remains separate. |
| 3. Inventory ageing | Slow movers already exists in Retail Performance. | Extend and verify that view, including positive stock without sales and incomplete receipt history. |
| 5. Size and colour stock matrix | [#688](https://github.com/amirosesingh/retail-pos/pull/688) added branch size tracking for enrolled barcodes. [#690](TASK_TRACKER.md#25-december-2026--separate-stock-intake-in-report-management) separates additional intake from counted stock. | Verify a complete style, size, colour and branch matrix against independent balances. |
| 6. Stock discrepancy review | [#690](https://github.com/amirosesingh/retail-pos/pull/690) tested an admin recount of an uncertain split in isolation. | Verify one review for negative stock, variances, adjustments and missing evidence. |

Use the [tracker](TASK_TRACKER.md#current-handoff-and-release-evidence) for shipped fixes,
database installations, platform limits and outstanding acceptance checks.
Keep the detailed implementation rules in the workflow guide.

## Verification

Check allowed and denied access, branch restrictions, accuracy, empty and
incomplete reads, responsive layout and affected web and native paths. Record
release evidence with the corresponding feature. The reviewed Reports
redesign is tracked separately in [#591](https://github.com/amirosesingh/retail-pos/pull/591).
