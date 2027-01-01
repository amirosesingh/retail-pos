# POS project memory

**1 January 2027 · [Local project and Beta documentation](TASK_TRACKER.md#local-handoff-for-v14128).**
Keep the original project on the requested Production version. Retain
local edits and consolidate handoff notes from other worktrees. Send
the reconciled guides through a separate documentation PR to Beta.

**31 December 2026 · [Navigation while loading](TASK_TRACKER.md#navigating-during-web-sign-in).**
Allow searches as authorized catalogue pages arrive. Keep navigation usable
after identity and access verification, with placeholders for unfinished
data. Preserve explicit login destinations, selected routes and action gates.
Compare the time to enter a query, the first results and the complete
workspace separately. Use the [Production observations](TASK_TRACKER.md#navigating-during-web-sign-in)
for large-shop comparisons. Retain evidence of delays and diagnostics
even when the screen becomes usable earlier.

**31 December 2026 · [Skeleton loading](TASK_TRACKER.md#skeleton-loading-and-progressive-inventory).**
Keep navigation unchanged. Show page-shaped placeholders during waits
and let the operator see authorized Inventory rows as products arrive.
Incomplete results must never authorize changes or supply final counts.
The owner approved keeping the shop update indicator in the existing
header after the temporary banner moved navigation under the pointer.
Keep the shift lock and branch authority unchanged.

## How to record decisions

On 25 December 2026 the owner requested a single starting point for agent
instructions and separate homes for workflow rules, decisions, task status
and the feature checklist. Keep [AGENTS.md](../AGENTS.md) as that starting
point. Record lasting decisions and their reasons here. Use the
[task tracker](TASK_TRACKER.md) for approvals, progress and verification.

Use the [current handoff](TASK_TRACKER.md#current-handoff-and-release-evidence)
for open work. Historical approvals do not authorize another write,
promotion, publication or live test.

## Authority and current work boundary

1. The owner's latest explicit instruction controls; document corrections and
   superseded decisions rather than silently combining conflicting requirements.
2. AGENTS.md holds permanent development safeguards. This file records approved
   business architecture/decisions. TASK_TRACKER.md is the single current ledger.
3. Source and deployed-definition inspection establish actual behavior, including
   discrepancies from the approved architecture. They do not authorize changing it.
4. Historical audits/checkpoints retain their dated/revision-specific evidence.
   They do not override current owner decisions or certify a later build.

## Decisions to check first

- **31 December 2026 · [Stock confirmation](TASK_TRACKER.md#confirming-shared-stock-movements).**
  A saved movement alone cannot prove that a quantity changed. Verify
  the balance before acknowledging the movement. Retain original evidence
  when a past discrepancy requires an authorized correction.

- **30 December 2026 · [Additional stock](TASK_TRACKER.md#zero-stock-intake-and-barcode-entry).**
  The owner wants an existing archived barcode with zero stock to accept
  additional units in the same reviewed intake. This replaces the blanket
  archive rejection for that case. Scanning in Manage report visibility
  focuses the exact barcode's quantity entry. Keep checkout unchanged.
  Regular units sell first and only labelled filtered views split a bill.
  For several products, collect quantities together for one review. Keep
  each product’s confirmed movement and original retry identity.
  Start by choosing whole products or additional quantity. Keep the same
  wide dialog for both. Place the reporting calendar by product search.
  Only the quantity workflow should start stock intake on a barcode scan.
  The owner chose this preview for Beta. Require explicit restoration of
  an archived zero-stock record as part of confirming its intake.

- **30 December 2026 · [Item discount](TASK_TRACKER.md#item-discount-heading).**
  Name the selected cart item below the discount heading so cashiers
  can check which product they are discounting. Keep the bill-level
  heading separate.

- **30 December 2026 · [Register printing](TASK_TRACKER.md#last-bill-printing-in-more-actions).**
  Keep the checkout footer steady after a sale. The last bill's print
  actions belong in the existing More actions menu. Keep Receipt for
  the current preview distinct from copies of the completed bill.

- **30 December 2026 · [Web startup](TASK_TRACKER.md#progressive-web-sign-in-and-sign-out).**
  Show login without a cosmetic connection delay. Verify the user, access
  and location before protected reads. Let the requested page open without
  waiting for unrelated data. Preserve unfinished bills during sign-out
  and isolate the next session from earlier work. Keep native setup intact.
  For this change the owner approved hosted checks after the isolated
  tests, CI and Beta merge because the worker has no public PR preview.

- **29 December 2026 · Branch recovery.** The owner authorized the
  [six Windows synchronization changes](TASK_TRACKER.md#branch-recovery-after-v14122)
  in Beta. Require isolated two-till verification before merging. An
  independent table hold must not authorize a new baseline or rewrite
  financial records. Keep live verification separate.

- **29 December 2026 · Windows release checks.** Any failed Windows
  release test must stop the release. Preserve all suites and prevent
  a later passing command from masking a failure. Apply this correction
  to the local Production checkout first, then through a separate Beta
  PR. See [WIN-CI](TASK_TRACKER.md#windows-test-failure-propagation).

- **29 December 2026 · Project handoff.** Keep the original local project
  aligned with the requested Production tag while preserving local edits.
  Send documentation updates through a separate Beta PR. Record releases
  and open acceptance work in the [tracker](TASK_TRACKER.md#release-index).
  Publication does not establish the state of the other branch PC.

- **28 December 2026 · Windows startup.** Routine local preparation
  belongs in the small launch window. Keep the existing recovery page
  for actionable issues and explicit recovery. Show verified SQL health
  promptly after login, keeping pending checks distinct from failures.
  Preserve the saved database, registration and pending uploads across
  updates. See [startup and reconnect](database/pos-sync-rules.md#electron-startup-and-local-sql-readiness).

- **28 December 2026 · Register barcode controls.** Put Add inside the checkout barcode field and use a Search icon beside
  it on that row. This replaces the separate Search button above the field.

- **28 December 2026 · Register notifications.** Keep notifications visible without covering Clear on the register.
  Preserve their actions, duration and stacking on other screens.

- **28 December 2026 · Register Search.** Keep barcode entry visible in checkout. Use a Search button to reveal
  the product search box beneath it when needed.

- **28 December 2026 · Held bills.** Allow cancellation from the register's held-bill popup without
  reopening or changing the current ticket. Clearing or voiding a
  reopened unpaid bill must remove it from the active list. Preserve
  the cancellation record and the existing authorization checks.

- **28 December 2026 · Register clearance.** Show the active item’s “Up to …%” as plain text above the discount
  button. Only Add discount or Edit discount opens the campaign
  percentage picker. Keep the manual adjustment available there and
  preserve all permissions, approval checks and saved prices.

- **28 December 2026 · Checkout shift design.** The owner clarified
  that the register work concerns appearance only. Preserve the saved
  handover policy, opening and closing permissions, override workflow
  and required reason for every closing. Do not substitute a generated
  note or add another setting.

- **28 December 2026 · Item discounts.** Keep the available clearance
  limit separate from the selected discount. Place the crossed-out
  original price beside the reduced price in the cart and use the
  existing bill rounding settings only after discounts and tax.
  Show the short available rate above the discount action. Presets
  take one tap. Use the arrow for custom input. Keep the price on
  the right. Update the sample preview alongside edits.
  A downward adjustment uses the saved label, normally Extra Discount.
  Preserve the current bill when opening the second screen.
  Latest register revision supersedes the member row actions. Move both
  holding and reopening to one popup button on the printer row.
  Stay in the register when reopening a bill. Place the breakdown
  and balance on the left and actions including Apply coupon on the
  right. Show only an icon to clear a nonempty cart.
  Put Add voucher and Discount above Print and Hold / reopen, then
  a full-width Charge button with the payment icon and store currency.
  Preserve the readable stacked version in narrow windows.
  The owner selected Lagoon. Use soft dividers and the existing theme
  palette, blue by default. This supersedes the local-only green trial
  and the shortcut strip. Keep only Bill History with Back to workspace
  after the owner's checkout correction. Customer Display remains in
  the overview Selling tools popup and checkout More actions.
  The owner wants Exchange and Manage Booking beside the member lookup
  between New member and More actions. Use the menu instead where space
  is limited. Keep the clear icon with the bill header.

- **28 December 2026 · Register controls.** Keep the compact member
  lookup. The later footer layout above replaces the earlier placement
  of coupon and held bill controls beside it. Keep Receipt and authorized
  price correction under More actions. Keep the full Held tickets page
  available from the workspace. Both Selling screens use one navigation
  bar. See the [current layout and permissions](pos-workflow-rules.md#selling-checkout-receipts-and-shifts).

- **27 December 2026 · Selling.** Restyle the overview and register
  together. Keep existing permitted information and actions available
  at each screen size. After the local preview the owner selected
  sliding metrics at small sizes, a collapsed sidebar by default
  and a direct register address at `/selling/register`. Keep price corrections out of the
  routine cart controls. Existing saved preferences remain valid.

- **27 December 2026 · Shift display.** Owner chose the stopwatch
  icon with its status dot for the shared POS navbar. Keep the opening time,
  elapsed duration and other read-only shift details one tap away.
  This supersedes the wide shift banner and opening-time chip. It
  does not change who can access or operate a shift. The selected shop's
  read-only shift display cannot change the shift governing a sale.

- **27 December 2026 · Recovery rollout.** The owner requested two
  isolated Windows tills before merging the review UI and recovery fixes
  into Beta, followed by Production when ready. The owner specifically
  approved #726 at 3679d3103 for web v1.4.119, then Windows and Android
  through Cloudflare after verification. This excludes iOS, branch PC
  installation and live data repair. Management users need
  account administration from Electron. Keep the existing online staff
  workflow separate from offline table replication. No new authority to
  issue credentials offline, prune local history or alter a live till.
  See [current verification](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026 · Shared comparison layout.** The owner wants the
  shift comparison layout for every reported table difference. In Database
  errors, explain that the cloud confirms uploads automatically. Expose
  the existing source radio buttons for verified eligible shifts in the
  same window and separate unavailable comparisons and error history.
  The request
  concerns visibility and per-record review. It grants no new authority to
  choose a financial result, change an approval or rewrite an audit record.
  Keep unmatched IDs distinct from differing fields. See the
  [coverage review](audit/windows-sync-coverage-v1.4.118.md).

- **27 December 2026 · Production #723.** The owner specifically approved
  #722 at 4da2a6d98 for #723, web v1.4.118 then the paired Windows and
  Android update after validation. Skip iOS. The owner will test the
  other PC. Preserve its data, pending operations and registration.
  See [release evidence](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026 · Record review.** After inspecting v1.4.117 the
  owner authorized Beta implementation. Route eligible one-sided records
  automatically. A review choice belongs to a single conflicting record,
  with an expandable comparison for that date. Group the source radios,
  expand icon and clear icon in a single row. Show open and closed as
  plain shift statuses. No default winner. Missing evidence and retryable uploads
  are distinct from human conflicts. Preserve authorized final-closing
  correction and approval workflows. See the [handoff](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026 · Pause synchronization for Windows installation.**
  Owner accepted finishing the current safe step and deferring locally
  committed pending work across installation. Requiring an empty cloud
  queue would lock out a recovery update. On failure return to the prior
  sync state. Combine this Beta fix and #719 for web, Windows and Android
  after verification and specific approval. Skip iOS. The owner subsequently
  approved this scope for [#721](https://github.com/amirosesingh/retail-pos/pull/721)
  at `160a734c2` only. See [release evidence](TASK_TRACKER.md#current-handoff-and-release-evidence)
  for conditions and results. Branch acceptance follows publication.

- **27 December 2026 · Windows recovery promotion.** Prepare #719 for
  Production and retest upgrade safety before release. The owner will
  test the actual other branch PC later. This supersedes Beta-only
  preparation. The specific Production PR and paired installer publication
  still require confirmation. Preserve registration, pending uploads and
  financial decisions. No live changes to the PC.

- **27 December 2026 · Automatic recovery after release.** Investigate and fix
  the reported authorization expiry and retained closing hold in Beta. Preserve
  pending branch records. Use the errors observed in UltraViewer and isolated
  tests first, then report unresolved holds before further live investigation.
  Keep the existing administrator correction for competing
  financial closings. The release approval for #718 does not extend to a new
  Production build.

- **27 December 2026 · Production release scope.** Owner approved #718 and
  v1.4.116 for web followed by the matching Windows and Android packages,
  excluding iOS. This supersedes draft-only permission. Live recovery on the
  other PC is still deferred and requires its own evidence. Preserve pending
  transactions and registration. See [handoff](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026 · Windows test location.** The owner intends to check
  the released build on the other branch PC. Do not configure this PC for
  registered live tests. After the isolated checks and separate test PR
  pass on Beta, open a draft Production PR only. This supersedes the prior
  pre-draft live gate. The other PC remains unverified until a separately
  authorized release and live check.
  See [handoff](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026 · Packaged Windows verification.** After the isolated
  recovery tests, the owner extended verification to two isolated registered
  Windows test tills on live Beta. Require offline and reconnect evidence
  before opening a Production PR. This scope excludes any live branch PC
  or Production change. See [handoff](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026 · Recovery implementation authorized.** After the review,
  the owner approved four separate Beta fixes and isolated two-till testing.
  Merge only passing, verified PRs. Keep the second live register deferred
  and all live repair, installer and Production controls in place. See the
  [current handoff](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026 · Web promotion and recovery review.** The owner
  approved #712 for Production web after the single-register QA711 sale.
  The second live register check is deferred. Investigate Windows recovery
  and recommend changes before implementation. This is separate from
  releasing web and grants no authority to alter live history, queues or
  installations. See the [tracker](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026 · Price save resumed.** The owner reopened PRICE-710.
  Complete edits and tests locally first, then submit the verified change
  to Beta. Labelled products and test activity are allowed in Beta only.
  Preserve existing data. See the [current handoff](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **27 December 2026.** Keep the original project folder current with
  Production while preserving local work. Keep the root agent guide short.
  Maintain a single [handoff and pending list](TASK_TRACKER.md#pending-work)
  and [report coverage map](pos-workflow-rules.md#report-coverage) so older
  audit findings can be read alongside subsequent release evidence.

- **26 December 2026.** The owner deferred the existing shop-specific price
  save failure to the next update. Keep it pending separately from the current
  web promotion, with shared-price checkout and all other checks still required.
  See [PRICE-710](TASK_TRACKER.md#current-handoff-and-release-evidence).

- **Access.** Read the [approved architecture](#approved-architecture),
  [cluster and branch rules](pos-workflow-rules.md#cluster-and-branch-rules)
  and [eight terminal cases](#mandatory-terminal-acceptance-matrix).
  DEC-48 permits an authorized availability lookup of positive stock at
  other active locations in the same cluster. The operating branch stays locked.
- **Continuity.** Protect unsent work, operator settings and original
  financial evidence. Apply the [synchronization rules](database/pos-sync-rules.md)
  across startup, offline operation, reconnect and updates.
- **Deferred work.** Membership remains **on hold**. The
  [feature checklist](POS_FEATURE_CHECKLIST.md) records recommendations.
  A recommendation alone gives no implementation or release authority.

## Mandatory terminal acceptance matrix

These are **requirements, not current pass results**. See tracker TST-01 and the
AUTH findings for missing cases. Use isolated data and installed IPC integration.

| Case | Required result |
| --- | --- |
| 1. Normal A + cashier | A only, with saved action permissions |
| 2. Normal A + manager/admin | Still A only despite wider account rights |
| 3. Normal A directly requests B via API/RPC/IPC | Denied; omitted/forged request fields do not remove binding |
| 4. Normal A offline | A only, including shared physical SQL and warehouse reads |
| 5. Normal A reconnects/retries/synchronizes | Original A ownership and attribution retained; no duplicate effects |
| 6. Management authorized for A+B | Both allowed, with correct selected/consolidated data |
| 7. Management authorized only for A | B denied; do not infer global access from role/device type |
| 8. Branch reassignment | Separately authorized/audited; pending work remains recoverable and unrelabeled |

## Recent decisions

### Live catalogue pricing

A stock-only refresh must preserve the same selling and online prices as a full read for the active shop, cluster and registered terminal. Keep the previous verified row if the price read fails. The owner authorized separate Beta PRs and verified integration, beginning with PRICE-113 and loading. Use isolated data for transactions. Keep existing authorization, financial evidence and offline work intact. Use existing free Beta services only. Do not incur new charges or send operational data to third parties. Hosted schema application, installers and Production need separate approval.

### 25 December 2026 — Stock intake retry

A lost reply can follow a successful stock change. Preserve the reviewed
operation and confirmed progress in the same signed-in tab. Recheck the user,
shop, project and permissions before resuming. After a reload or new sign-in,
check History before entering the stock again. See the
[retry workflow](pos-workflow-rules.md#inventory-controls-on-desktop-tablet-and-phone).

### 25 December 2026 — Separate stock intake

Separate intake adds real units without a purchase order. Counting a size
only divides the recorded stock. Selling uses regular units first and a
linked return restores the original allocation. Ordinary deliveries remain
regular. Only regular units may transfer. A reasoned admin recount corrects
an uncertain split without moving stock. Removing remaining separate units
means the goods left the shop and requires a confirmed stock-out with a reason.
Retiring zero-stock catalogue entries is deferred. Keep older rules, original
bills and allocation history readable. See the
[quantity rules](pos-workflow-rules.md#separate-intake-transfers-and-recounts).

### 25 December 2026 — Selling price decisions on the visibility worksheet

This decision concerns the product preference sheet. The
[quantity sheet](pos-workflow-rules.md#separate-intake-transfers-and-recounts)
records stock intake and cannot change an existing selling price.
Both groups share one selling price. Show one choice per matched product
with a different price. Keep the saved price by default. Catalogue pricing
authority and the scope of a price change are separate from the report
selection. Confirm prices and preferences together and reuse the reviewed
operation on retry. Preserve prior receipts.

### 25 December 2026 — Daily Sales visibility

Use saved branch preferences on clearly labelled management views. A cluster
change applies to the active locations listed at confirmation. Keep access to
filtered sales and management of the rules separate. A report selection
must agree across day, shift, bills, items and Excel, with the original total
available. Preserve complete stock, purchasing, receipts, payments, audit and
official reports. See [scope and permissions](pos-workflow-rules.md#filtered-sales-and-saved-product-visibility).

### 25 December 2026 — Beta implementation authorized

The original preview limit was superseded for #684. The owner chose hosted
Beta verification after isolated tests, CI and the Beta merge. The
[rollout history](TASK_TRACKER.md#25-december-2026--beta-report-visibility)
records the one approved test and its limits. Do not repeat the transaction
or migration on resume.

### 25 December 2026 — Web startup

Use one consistent web loading view. Overlap independent reads, classify the
host first and check identity, permissions and branch before business reads.
Preserve native connection indicators and real recovery states.

### 24 December 2026 — Beta performance follow-up

Keep immediate revocation and cost restrictions. Never cache authority across requests.
Use large isolated catalogues alongside authorized Beta checks. Production
timing comparisons are read-only. See the [catalogue checks](TASK_TRACKER.md#25-december-2026--web-startup-and-catalogue-latency).

## Earlier decisions and dated evidence

For earlier work, check the date, checkout and any later correction. The
[tracker](TASK_TRACKER.md#current-handoff-and-release-evidence) holds current
progress and acceptance limits.

### 24 December 2026 — Catalogue startup and retry

Keep the workspace progress line while the authorized catalogue and store data are still loading. This supersedes the 15-second retry screen for a working store read. Preserve real failure, deadline and reconnect recovery, operator and branch isolation, complete catalogue checks, native startup and emergency access. Avoid repeated reads of the same data during startup and verify live Beta before any separate Production decision.

### 24 December 2026 — Fixed clearance across selling client versions

Preserve valid fixed-price checkout from previous selling clients when the web service moves to decimal half-up discount rounding. Keep the exact current price for new clients, manager approval for extra discounts, original receipt amounts and existing store and campaign checks. Do not change live offers or publish installers. Recheck the revised web promotion and obtain fresh release approval before publishing.

### 24 December 2026 — Hosted catalogue timeouts

Investigate Production Supabase failures read-only, fix reproducible catalogue timeouts through a separate Beta change, verify on Beta and refresh the web promotion. Keep product scope, archived membership, historical costs, permissions and the complete-read requirement intact. Any live migration and Production promotion remain separately gated.

### 24 December 2026 — Exchange preview

Show the original receipt's per-unit exchange credit and selected quantity credit using the cart's existing calculation, including bill discounts and saved cent rounding. Preserve eligibility, permissions, stock, checkout and the old POS entry workflow. Use the live Beta preview only and complete exchange transactions in isolation.

### 24 December 2026 — Horizontal workspace loading and retry

Use a horizontal indeterminate line on the full-page workspace loader without a white card. On delay, replace progress and connection indicators with the retry message. Try again is the last control. Preserve the existing operator permissions, retry targets, emergency access and native recovery paths. Keep the actual sign-in form and controlled Windows preparation separate.

### 24 December 2026 — Responsive sign-in and loading

Use the real viewport size on first render. Keep password sign-in and workspace preparation visually stable on phones, tablets and computers. Honor saved Appearance preferences, native safe areas and keyboard access. Keep native connection indicators separate from web progress. Preserve the existing authentication and recovery workflow.

### 23 December 2026 — Clean checkout SQL Server regression

Keep the disposable fourth-shift test independent of local preview directories. Execute its synthetic SQL batch directly on the test-owned database without writing a shared debug file.

### 23 December 2026 — Preserve receipt discount rounding

Use the current half-up calculation for new tickets. For saved sales the POS keeps a percentage and one combined discount. When current line discounts exceed the saved amount after a separately recorded bill coupon, consider the earlier rule only if it reconciles the complete receipt subtotal and discount exactly. Never infer receipt versions from timestamps or change saved rows. Extra bill discounts can make an older split ambiguous.

### 23 December 2026 — Web startup and Stock Report

Export only the route from reports.inventory.tsx. Exporting the page component as well pulls the report and charts into the initial web bundle. The synthetic preview mounts the route component in a memory router. Use `node scripts/test-stock-report-ui.cjs --check-preview` to verify it without a saved profile or live data.

### 23 December 2026 — Audit follow-up for synchronization

Fix audit findings in separate tested Beta PRs. Preserve the session, branch, journal and saved receipts. The stale transport fixture must follow the protected feed contract. Live database changes and Production releases stay separate.

## 23 December 2026 — POS bug and warning review

Use the Code Review Rules at the start of AGENTS.md for diagnosis, authorized fixes and final review. Compare warnings with a known baseline, document evidence and record unverified paths in the existing tracker. Model choice does not change approval or testing requirements.

### 23 December 2026 — Restore standalone browser coverage

Use the actual Columns dialog and phone labels in browser checks. Keep branch changes, stock read checks and confirmed metrics isolated from live sessions.

## 23 December 2026 — Live Dashboard cleanup

On Live Dashboard remove the fallback period gross profit card and the date picker above the graphs. Keep the daily profit card and the chart coverage information. Live graphs and their bills use the shop month through today even when arriving from a tab with a custom range. All Shops and Live Business Board keep their period controls.

### 23 December 2026 — Audit of CI runtimes

Use reviewed Node 24 action revisions in the validation workflows. Retain the test shards, Windows smoke test, Android compilation and permission gates. Installer publication is independent.

## 22 December 2026 — Catalogue updates from Excel

Inventory needs an Excel template for bulk updates by current barcode or name. Preserve the existing creation workflow and limit changes to reviewed, explicitly supplied fields on the matching products. Keep existing grants and branch boundaries. Choose shared or current-branch pricing on each import and review purchase costs separately with effective dates.

### 23 December 2026 — Protect later known historical costs

Historical corrections may fill prior missing costs. Stop at a later positive receipt after a missing-cost period when the original change timestamp is unknown. Keep earlier decisions and the original receipts unchanged.

## 22 December 2026 — Effective purchase costs

An explicit administrator correction may change reported purchase cost for a selected historical period in one branch. Keep original sales and payments immutable. Use the first verified receipt or label the creation date fallback. Respect subsequent cost boundaries. Preserve automatic evidence for missing costs by default. Choosing now explicitly must leave earlier gaps alone. No changes to native queues or Membership.

### 23 December 2026 — Audit warning cleanup

Address confirmed warnings without suppressing diagnostics or weakening permission, retry or financial verification. Keep unrelated release changes separate.

## 22 December 2026 — Catalogue timeout during sign-in

Production 57014 at 13:22:21 Brunei traced to the full product list inside first-cost access. Prioritize a standalone Beta policy fix from 30e78ffd3. Require the same verified branch, staff, cost, product and purchase evidence. Check authorized and denied reads at catalogue scale before exact-target approval. Keep #648 separate.

## 22 December 2026 — Home revenue coverage

Revenue-only comparisons include all valid receipts. Restrict both revenue and expenses to costed bills only when showing a profit comparison. Keep the authorized cost switch available on positive unpriced sales for either basis. No schema change from this correction. Revert only the Home coverage PR if needed.

## 22 December 2026 — First recorded cost (draft)

Read immutable original cost evidence through an authorized product projection only. This cloud-only evidence is not part of the replicated business payload. Without it, leave unpriced bills out of profit. First costs never replace positive receipt costs or any receipt rows. Do not assume historical charges were saved.

### 23 December 2026 — Audit follow-up for sales reports

Use verified payment amounts independently of recorded revenue. Reconcile item and category allocations to final ex-tax takings, count each coupon once and distinguish estimated charges from historical purchase costs. Never invent a gift valuation or change saved bills.

## 22 December 2026 — Inventory and profit release checks

Round cost and charges together at unit level and reverse signed credits
symmetrically. Use the first Beta PR for independent changes only. Keep
historical first costs in a separate draft. Baseline ab3198efb. Roll back
the independent feature by reverting its PR, never by restoring product data.

## 22 December 2026 — Bulk purchase costs

Use the regular selling price for both percentage modes. Preview purchase cost and margin before confirming selected products. Keep existing costs protected by default and leave historical bills untouched.
Select matching products from the cost review or use the selection toolbar.
Each update matches product ID and the previous cost. Stop on refusal or a
queued update and distinguish previously saved products from remaining ones.
The isolated preview resets on reload. No hosted data or schema was changed.

## 22 December 2026 — Inventory margin review

Inventory margin review uses the current branch catalogue, including
archived items. Compare the actual displayed selling price with configured
Total Unit Cost. Keep missing costs and negative stock separate.

### 23 December 2026 — Audit follow-up for checkout discounts

Apply the audited decimal half-up convention to discount amounts, independently of settlement rounding. Retain saved totals and original approval evidence.

## 22 December 2026 — Gross profit comparison

The default Home period runs from the first of the shop’s current month through today. Keep report defaults and the separate daily cards unchanged.

Start on estimated Total unit cost. Tapping Gross profit switches the period
figures to Purchase cost and tapping again restores Total unit cost. The
information icon opens calculation details independently.

Use the final collected amount after rounding, excluding tax, for gross
profit. The owner wants to compare purchase costs with Inventory's Total
Unit Cost. Preserve saved financial facts. Label any use of current charges
on historical sales as an estimate. Margin uses the ratio of totals.
Keep all bills in sales. Base profit on entire bills with complete recorded
costs and show coverage. A zero cost is unresolved, even on a customer
gift. A future administrator confirmation for genuinely free stock needs
separate review. Later catalogue edits do not change saved receipts.

## 22 December 2026 — Build dependency audit

Keep Capacitor and Electron on the existing release line. Patch both build-time plist resolutions without weakening audit thresholds.

## 21 December 2026 — Recovery controls

The owner wants automatic Windows recovery with live table and record
progress, a clear pause/resume action and separate review for genuine
conflicts. Reuse the existing coordinator and committed page cursors.
Keep independent work moving when a table is held. Never bypass actual
scope denials, change registration, replace uncertain records or assume a
historical error describes the current connection.

## 21 December 2026 — Remaining synchronization work

After #636 the owner requested automatic recovery for the remaining
expired tables in a separate Beta PR. Keep the authorized source and
existing specialist workflows for each table. Never clear pending work,
infer a deletion from absence, or acknowledge history from counts alone.
Membership remains on hold. Live installation and release are separate.
The synchronization table should show the dates of outstanding records.
An upload attempt time or the computer's current date is not a sale date.
Remove completed entries and retain the existing branch and permission gates.

The recovery planner follows registered dependencies, isolates verified
table holds and commits related upload positions together. Missing rows
and resume progress commit per page. A retained difference remains for
review. The history index can restore missing facts, but it cannot
acknowledge an expired upload or authorize final shift close. A temporary
loss of the history reader still requires all operational readiness checks.
The date table uses record timestamps in the POS time zone and marks
unavailable dates as undated. It never publishes raw records in status.

## 21 December 2026 — Windows log recovery

The owner requested logs first. The affected till had expired tracking
across its registered mirrors and a clear journal at the read-only check.
Local and central notification acknowledgement counts differed. Other
differences may exist. A clean queue does not make the replica current.

Use the existing synchronization lease. Recover the four registered branch
logs independently on expiry. Check the whole retained audit history even
on rolling profiles. Accept central acknowledgements only on the identical
notification when the local set is preserved. Recheck the registered
source, journal and checkpoint and require a complete content match before
advancing. A held log stays visible. The separate change_history protocol,
staff, approval permissions, sales and shift correction rules are unchanged.

The owner connected the affected Windows branch for diagnostics. The
activity_events content comparison failed even though both counts were
equal. Include notification history in scoped recovery. Never interpret
notification state as proof of a shift closure or financial acceptance.

The owner reports expired approval and audit log tracking on another
Production PC. Resolve it through the existing scoped Windows recovery
workflow. Preserve retained records, pending uploads, identities and
proofs. Do not require per-PC SQL repairs or treat an expired cursor as
proof of data loss or acceptance. Keep release approval separate.

## 20 December 2026 — Public service diagnostics

The owner approved fixing Chrome's blocked Member and Redeem checks in a
separate Beta PR before the Production draft. Use release-specific hosts,
send no credentials and verify availability without requesting customer
pages. Keep operator settings, customer workflows and Cloudflare security
unchanged. A public host response proves reachability only.

## 20 December 2026 — Home performance

Make Home swipes responsive on Windows and web without relaxing branch or
permission checks. Verify live Beta login, search and Home separately from
isolated timing tests. Keep deployment separate from installer publication.

## 20 December 2026 — Faster first navigation and branch reports

Keep page controls available while reading the first confirmed totals. Use
scope-bound confirmed results during refresh and preserve permission checks,
errors, cancellation and completeness. Only group exact branch UUIDs for
web sales history. Keep the existing native route, report period, time zone
and deterministic receipt order. Search indexes belong to one authorized
product list and eligibility policy. Preserve exact scans and multiple owners.

## Beta sign-in and navigation acceptance

Omit the central database row and status on web loading screens. Preserve
normal retry, authentication and terminal connectivity behavior.

The owner approved merging each passing Beta PR, followed by verification
with live Beta records. Measure time from sign-in to a usable
workspace. Follow up on product search, Home totals and large branch lists.
Avoid full-screen waits inside a confirmed session. A different user,
location or report scope must never see the previous scope's data.

## Login and loading preview

The owner wants to review login, loading and arrival together with demo
records while improving data loading time. Preserve local SQL readiness,
registered scope, staff authorization and durable pending work. Keep the
preview isolated from operator accounts, live databases and releases.

## 19 December 2026 — Expired Windows change history and pending uploads

The registered location and current terminal credentials must still match
when synchronization advances. A credential rotation invalidates the old
response. Core 25 adds the purchase description. Stock History 31 is an
independent module. Read-only recovery checks must recognize the reviewed
shapes without authorizing a schema installation.

The reported authorization history warning came from another PC. Keep
recovery automatic when a saved change is waiting for acknowledgement.
Use the current registered till and authorized branch, one uploader and
the saved operation identities. Distinguish an upload wait from an actual
disagreement. Show one actionable status and the applicable record review
in the authorized Database view. Retain evidence and original diagnostics.
Keep the existing explicit PC or cloud decisions for eligible closings,
with administrator correction in Shifts for competing final amounts.
An approval audit entry is not an editable financial decision.

Only show conflicting records with both copies present in the shift choice
table. Each choice covers the closing as a unit. A separate bill or tender
conflict has independent evidence. Reconcile a web-completed ticket back
to the PC after verifying the exact saved cart and sale. Keep a pending
ticket when the bill number is the only link.

The comparison request skips a matching closing without writing a new
evidence capture. Preserve explicit administrator re-verification and the
original correction path. For registration changes, repeat the authorized
request under a fresh context. Never relabel a pending journal entry.
Rollback is a targeted revert of the Windows recovery changes from Beta
base `0a1dd4ebd`. No database rollback or queue reset is needed.

## 19 December 2026 — Windows database diagnostics

During #627 review, sync progress could discard a valid database health
and schema inspection. Bind these results to the connection independently
of sync notifications. Clear them on disconnect and profile change.
Retain the existing sync engine, queues and installer safety checks.

## 19 December 2026 — Production web, Windows and Android

The owner selected web, Windows and Android for the next Production
release. Keep the existing administrator correction in Shifts for
conflicting final closings. Leave iOS builds, updates and files alone.
Membership work, stock opening and automated backups remain deferred.
Use the verified web-first gate and one matching Windows and Android
pair. Preserve the current three-platform option for other releases.

## 19 December 2026 — Local Windows synchronization and review

Windows recovery follows the approved two-way sync plan on the existing
native workers. The owner deferred backup work. Use branch-scoped journal
dates for pending work and actual active tables for transfers. Keep unknown
counts distinct from zero. Stop age-based deletion of retained SQL data,
including queued cleanup jobs from older builds. This does not recover
previously removed history or disable SQL Server Change Tracking cleanup.

Keep delivery evidence separate from Change Tracking progress. A quiet
poll can check all eligible mirrors in one SQL round trip. Never reuse
that result across runs or advance a cursor from it. When tracking expires,
preserve outstanding uploads and existing rows. Recheck the current scope,
history bounds and actual signatures before advancing recovery. Keep the
protected shift, financial and history workflows. An operator's choice of
a PC closing is not permission to replace a competing closed central shift.

## 19 December 2026 — Catch-all notice on refresh

The observed reference was UI-LAYOUT, a browser ResizeObserver notification
when the responsive table resized during observation. Perform the first fit
immediately and schedule subsequent writes once per frame. Do not convert
native deferred-layout notices into failed POS actions. Actual exceptions,
rejected promises and untrusted events still use normal error handling.

On Beta a browser event or rejected promise can reach the catch-all just
after the active shift banner. Keep the browser reference separate from
product save results. Do not put exception text or session details in UI
diagnostics. A generic notification alone cannot identify a failing write.

## 19 December 2026 — Private sync notification scope

Opening a branch in the browser does not grant its private notification
channel. Read the active profile for the verified token when joining. Keep
the authorized global topic, branch-scoped row listeners and normal polling
for supervisors without an assigned shop. Never grant a supervisor the
admin subscription rule or use a cached web activation as a machine claim.
The database remains authoritative. Private hints carry no business rows.

## 19 December 2026 — Product writes and catalogue visibility

The product SELECT policy uses existing authorized catalogue IDs. A
PostgREST upsert can fail on a brand-new ID before the POS server succeeds.
Use the permission-checked server first for eligible product saves, including
replay. Require the matching operation result. Preserve branch ownership,
existing IDs and the local Windows transaction path. Never relax row security
or enter a second copy because the first request returned 42501.

## 19 December 2026 — Web and installed status menus

On the website, show only the live central connection in the database menu.
An unavailable or unverified check must not say Connected. The app shell
determines this behavior, independent of viewport width. Windows and native
mobile keep the full status view. This changes presentation only.

## 19 December 2026 — Separate the shared POS design from Windows recovery

The owner wants completed design work reviewed and integrated on Beta before
the remaining Windows sync work. Respect custom Appearance settings and
derive metrics and health from the selected store and configured services.
Keep preview fixtures local. A successful hosted web check does not certify
Windows synchronization, mobile packages or a Production release.

## 19 December 2026 — Historical count wording in #611

Both live Beta quantity reviews were resolved. The receipt-time text on
the transfer still said pending after closure, including to the creator
without review access. Describe the original event as historical on the
note and in transfer history. Keep the live review with authorized staff,
preserve the operator note, recorded audit facts, posted units and existing
permissions. Recheck both scopes and the denied sender on Beta. No database
or Production change. Baseline is #617 (27cd74dd).

## 19 December 2026 — Assigned branch on first web sign-in

During the authorized #611 test, the disposable warehouse sender was
assigned to Synthetic beta store A, but the initial web workspace showed
Beta Demo Shop and a shift lock until reload. Fix this on Beta before
finishing the transfer checks. Require the assigned branch on the first
load, after a saved selection and on retry. Never show a different branch
when the assignment is unavailable. Preserve existing admin switching,
registered device scope, permission checks and audit history. No schema,
staff policy, Production or installer changes. Baseline is #616 (6e85adbe).

## 19 December 2026 — Live Beta acceptance for #611

Beta 99989f7a includes the approved #614 and #615 integrations. Maintain
the Android 8 minimum and keep installers, reservation enrollment, the
five Production database changes and the promotion itself on hold.
Use marked synthetic transactions through the app only. The owner
authorized a temporary Beta-only card machine followed by deactivation
and disposable staff for an independent transfer test followed by removal.
Preserve receipts, stock movements, approval evidence and audit records.

WH-2 and DO-2 recorded one $9 credit invoice. Cash, bank and simulated
card receipts left zero due. The machine was deactivated. Retail sales,
shifts, cash counts and WH-1 matched the baseline. The live warehouse
transfer showed destination units under “On hand here”, repeated mirrored
history and reported a generic creator. Correct these paths on Beta,
test both transfer scopes and record the final checks in #611. No new
migration is planned.

## 19 December 2026 — Separate Capacitor 9 Beta preparation

The owner selected a separate Beta migration for #597 and #601. Pair
Capacitor App and CLI 9 with matching platforms, plugins and Node 24.
Preserve the installed app IDs, storage keys, native permissions, update
trust, notification and scanner paths, Windows support and offline data.
Test installation, packaging, web, Android generation, native compilation
and platform contracts. Keep this migration in draft until compatibility
and rollout gates are resolved. Leave iPhone builds and installer
publication paused. Do not add this migration to a Production release as
a side effect of preparing it. Production remains on hold.

## 19 December 2026 — Test dependency upgrades against the combined Inventory release

Review Dependabot #597–#601 against current Beta. Exercise install, web,
Android generation, desktop renderer and affected packaging paths before
integrating compatible updates. Preserve the original PR commits, keep
unverified upgrades separate and never override peer dependency checks.
Validate both receiving scopes, counts, quantity review and customer
accounts with the updated dependencies. Keep #611 and its five Production
database files on hold. Do not enroll reservations or publish installers.
Use isolated testing first. Any hosted workflow must use approved synthetic
Beta records through the application. Keep release approval and test
evidence distinct.

## 19 December 2026 — Inventory promotion boundary

Prepare the combined Inventory and wholesale Production PR for review.
Beta approvals cover Beta only. Keep Production database changes and the
Production merge pending separate approvals. A web release must leave
operator PCs and enrollment unchanged. Treat Windows installation and
real fleet verification as separate work.

## 18 December 2026 — Beta reservation schema and isolated Windows acceptance

The subsequent approval for [#609](https://github.com/amirosesingh/retail-pos/pull/609)
covers the exact hosted migration on Retail POS Beta and integration into
Beta once isolated Windows acceptance and checks pass. Beta recorded
wholesale_till_reservations at 20261218154554. The approved file SHA-256 is
`08b5a18233a323f7730144d1a1a7310f7539f1139c352c31ebe202f691822ee1`.
Do not repeat the migration. Windows testing used disposable databases and
test registrations only. Keep existing PCs, installer distribution, fleet
enrollment and Production unchanged. See the task tracker for rollout gates.

## 19 December 2026 — Blind receiving for all stock transfers

Owner extended the same rule to intra-cluster and inter-cluster transfers.
Post the lesser of sent and counted per line. Keep shortages and excess
units open until authorized quantity-only review. Never change invoice
prices or release excess stock by recording a review.
The receiving branch must enter every physical count before seeing the
sent quantities. Notify the authorized sender and responsible administrators
on submission. Preserve branch scope, existing arrival, discrepancy, stock
and catalogue rules. Check receiver views, zero counts, partial counts,
notification delivery, retry and sender visibility separately.
Use a separate Beta PR from 0467e3e7. Hosted migrations, shared test writes
and Production actions each retain their separate approval requirements.

## 18 December 2026 — Beta stock protection on every issue path

Owner approved extending stock controls in a separate Beta change. Reserve
units per registered Windows till online. Physical on-hand changes only at
issue. Retail, transfers, bookings, adjustments and other stock writers must
respect holds. A software version alone cannot confirm a disconnected PC.
Require a committed local floor and a signed acknowledgement from each
relevant registration before handing out numbers. Close the issuing till's
allocation only after verifying its accepted operation set. Preserve earlier
work on lost replies, restart or enrollment changes. No new schema, real
device enrollment, installer or Production deployment is authorized by this
scope approval.

## 18 December 2026 — Wholesale on registered Windows tills

Online #608 merged into Beta at bc5d23b3 after the owner-approved
wholesale schema change (ledger 20261218142319). Before and after
fingerprints matched for products, purchases, transfers, payments
and retail sales. The approved purchase draft reopened on Beta with
Route 04 intact and no product, receipt or payment effect.

The owner chose stock reserved per registered till while online. Offline
issuance must consume only that till’s remaining allocation. Never authorize
a second PC from the first PC’s reservation or from cached on-hand stock.
For registered Windows tills keep full issuance isolated until a
trusted terminal-bound number grant, local stock, business receipt,
existing journal ownership and verified reconnect agree. Preserve
offline work across restarts. No operator database or installer
changes are authorized by the isolated tests.

## 19 December 2026 — Wholesale customer accounts

Choose payment terms explicitly on each invoice. Never default to a customer
preference. Track credit and payment on delivery by customer at the issuing location.
Keep partial payments, later collections, invoice history and receipt replay.
Do not infer account ownership from existing customer names. Keep offline
work and inter-cluster documents independent. Verify source and admin scope,
zero payment, deposits, collection, replay and statement totals in isolation.
Use a separate Beta PR from 0467e3e7. Hosted migrations, shared test writes
and Production actions each retain their separate approval requirements.

## 18 December 2026 — Inventory implementation

Wholesale sales, outstanding invoices and later collections use a separate
report outside retail shifts. Record cash, bank transfer and configured
card machines only. The owner approved the exact purchase description
migration (887f74697af271b11180456d07b962945bbd6dbd58bb72680f4fad8ca523c009)
for Retail POS Beta only after checks. The approved purchase migration
was applied there as 20261218140236. Purchase count stayed at zero,
RLS and grants matched, and a disposable PostgreSQL test verified existing
draft and posted rows. Inventory #606 merged at 7fbf0cdf. Purchase #607
merged at 2b5d0974. Both merged heads passed their Beta checks.

The owner authorized one Beta Demo Shop purchase draft, and one
synthetic unit with a partial payment and a later collection after
the wholesale file is approved. No live wholesale migration is authorized yet.

The current wholesale stage is scoped to authorized online administrators.
The private register, invoice, collection, cluster rule and operation
records are cloud-owned. Existing product movements still flow through
the normal stock writer. There are no independent native table uploads
for these new financial records. Hold native entry until reserved numbering,
an atomic local transaction, proof-bound journal replay and two-till
offline recovery are independently verified. Do not send a local write
to the online writer as a fallback.

Isolated checks passed for stock reservations, role and location denial,
price changes, split collections, payables and internal invoices. Browser
tests at 320, 390, 820 and 1440 px against a disposable database simulated
a lost issue response, then verified two documents and two payments,
one direct deduction and no second deduction for the linked dispatch.
598 tests across 64 suites passed. Hosted acceptance remains separate.
Rollback by reverting the app change and retaining the private schema,
invoices and receipts for reconciliation. Never reset stock or numbering.

Allow paid, partially paid and unpaid invoices with later collections.
Use cluster-pair defaults and confirm the treatment at issue. An internal
invoice has no revenue or payable. A cross-cluster sale must not move
the same stock again. Support full offline issuance on registered tills.

The owner requested completion of the pending Inventory and wholesale
work after preview, including verification and preparation for release.
Small design revisions can continue independently. Keep live schema
approvals and approval of the specific Production PR separate.

## 18 December 2026 — Inventory document design

Omit menu counts in category headings. Design wholesale and cross-cluster
documents after the stock lists, with any schema work last. Keep issued
documents tied to their original movement to avoid duplicate stock effects.
The owner chose independent rules for each sending and receiving cluster
pair. Admins can set a unit price or a percentage off the original selling
price for one item, selected items or the entire invoice. Keep the original
catalogue price. The first implementation is an isolated local demo.

## 18 December 2026 — Transfer and request presentation

Keep both stock registers compact, with filtered totals above and Columns
next to the scope filters. Show products on open. Cost estimates are
admin-only and subject to existing cost permissions and visibility.
Keep the event time under its reference, with an optional searchable
description or branch reference. Group record actions together on narrow
and wide screens. Leave the Inventory Catalog layout unchanged.

## 18 December 2026 — Inventory comparison

Keep Inventory Catalog unchanged. Group the Inventory hub like Reports and
carry the catalogue's visual language across its companion pages. Show the
current interface first, then a separate interactive demo with sample data.

## 18 December 2026 — Beta request failures and device evidence

The owner requested investigation and a Beta fix for background HTTP 400
responses, a review of unverified registrations and a readiness report.
Verify the operation and the returned data. Keep missing, outdated and
unrecognized versions distinct. Offline status alone never invalidates a
verified compatible report. The decision to release remains separate.

## 18 December 2026 — Mobile Inventory

Use compact, rounded identifier labels under the product name, then a
small aligned table of the visible financial and stock values. Respect
each operator's column choices and access. Keep summary cards swipeable.

## 18 December 2026 — Card and table layout

Preserve horizontal swiping for sets of cards, including the Inventory
summary and Home pages. Apply the fit-to-window preference to tables and
dialogs. This supersedes wrapping the card rows in the local review.

## 18 December 2026 — Window-sized POS layouts

The owner prefers a direct local app preview with no surrounding toolbars.
Fit rows and popups to the window without left/right scrolling, including
the approval decision and editable grants. Long records may scroll vertically.
This supersedes the sideways table behavior in the preceding review.

## 18 December 2026 — POS tables

The owner wants one readable table at every window size. Keep sideways
scrolling inside the table and avoid a separate expansion step on phones.
Keep authorized discount controls discoverable in approval review. Preserve
access, decision rules, detail actions and visible-column preferences.

## 17 December 2026 — Daily Sales shift coverage

Daily Sales groups sales by the shop's receipt day. A shift can stay open
across several midnights. Preserve the actual opening for linked sales
and the closing on its own date, including a close with no sales that day.
Keep the opening-date selection in Shift history and Stock Report.
Reports remain read-only. Production #595 needs specific owner approval.

## 18 December 2026 — Campaign compatibility on web and offline

Web management uses authenticated staff permissions and authorized locations.
Never require a browser activation token. Last known compatible versions on
the current registered PC or mobile device remain valid when offline.
The 15-minute threshold describes connectivity only. Keep the Coupons page
separate and omit its shortcut in Promotions & discounts.

## 18 December 2026 — Device compatibility

Check registered device compatibility automatically. Manage it in Settings,
with Marketing reserved for actual issues relevant to the offer. This
supersedes manual device confirmations inside Marketing. Keep compatibility
separate from turning on a campaign or granting a cashier discount.

## 17 December 2026 — Missing item details in reports

Keep a saved sale in revenue even if its item lines are unavailable. The
owner approved reporting the gap separately and withholding profit and
margin wherever missing detail makes them unreliable. Never infer a free
product, a zero cost or a successful payment from a missing line.

## 17 December 2026 — POS improvements

The owner wants a single [feature checklist](POS_FEATURE_CHECKLIST.md) with
verified completion ticks. Keep recommendation work in separate PRs from
Reports. Slow movers already exists in Retail Performance. Investigate its
coverage and extend that view. Production ledger review is read-only.

## 17 December 2026 — Reports

The review hold for the Reports comparison below is superseded. Integrate
the reviewed version through Beta, verify deployed behavior and prepare
a scoped Production PR. Keep recommended improvements separate and mark
them complete only with evidence. Reuse the existing slow movers view.
The owner requested a read-only review of Production stock history.
Use the existing Retail Performance report for Slow movers. Distinguish
days of stock cover from no sales within a selected period.


The owner wants complete report coverage with working data readers and
useful information first. On Sales → Payments, keep Per Cashier above a
payment-first table, with the receipt and date still available. Review in
the separate local preview before promoting anything.

The owner wants grouped Reports cards, Daily Sales with shift dates and times,
and consistent Inventory-style tables with a simpler visible column chooser.
Preserve existing report capabilities, permissions, themes and historical data.
The preview includes a full layout pass on individual reports as well as the hub.
Keep the previous interface available for comparison. Review the separate local
preview before any shared Beta changes.

## 17 December 2026 — Review matching historical sales

The owner wants a separate-sale checkbox if the original day, shop, total,
products and quantities match a recorded bill. A matching amount alone is
insufficient. Keep real duplicate-reference and repeat-save protection,
branch restrictions, MB01 numbering and the two stock options. Accept
verified purchase receipts in the same catalogue as Inventory, even for
archived products with zero stock.

## 17 December 2026 — Full-page Home

The owner chose the full-page preview. Remove the outer frame and width
limit on the three Home views. Size the gutters against the space left by
the sidebar. Keep the existing application navigation and rounded cards
and charts. Preview controls and sample records stay outside the app.

## 17 December 2026 — Home stock counts

The owner wants Home figures to reflect live shop data including archived
stock. Keep stock counts scoped to each permitted catalogue, show the
archived portion, and distinguish active-only values. Never substitute a
sample value for an unavailable read. Keep this separate from missed bills.

## 17 December 2026 — Home across screen sizes

Use the available width of the Home panel to size the cards, including on
desktop with the sidebar open. Keep the default preview colors local to
Home and respect the selected palette. Keep sales, stock and chart controls
above secondary detail. The Dashboard's stock row belongs to the current
branch. On All Shops and Live Business Board, Stock compares the authorized
shops in the selected scope using today's inventory. Selecting a past sales
period does not turn these quantities into a historical stock report.

## 15 December 2026 — Home card details

Keep the Dashboard on today's sales and the current branch's stock.
All Shops shows period totals, clusters when applicable and shop cards.
The Business Board shows business totals and revenue share. Reuse the
same card controls. Stock details use only the displayed branch metrics
and permitted valuation rows. Preserve separate Inventory actions.

## 15 December 2026 — Positive Home sales cards

Show a summary card when its value is positive at display precision.
Keep empty trading sections silent and animate new cards on arrival.
Positive bill counts, stock and operational branch access remain independent.
Keep signed values in graphs, reports and receipt breakdowns.
Home tabs use stable label widths and carry the selection animation across
route changes. Only the selected report runs.

## 15 December 2026 — Inspect Home cards

Keep Home cards interactive like the reviewed preview. A tap reveals
the authorized breakdown and relevant receipt links. Dragging scrolls.
Shop and cluster cards can narrow the management report, with a visible
return to all permitted shops. Preserve the independent pin and info
controls. Keep Inventory and Add missed bill unchanged.

## 15 December 2026 — Home header and refresh decisions

The owner wants the preview headings without repeating page names or
explanatory paragraphs. Keep the report date, authorized location selector
and section titles. The Board updates in the background. Omit the manual
Refresh and Export Excel header actions. Receipt selection retains its
permission-gated export, including time filters.

## 15 December 2026 — Home movement and trading clock

The owner wants the full-width tab slide, moving underline, graph movement
and smooth cards from the reviewed local design. Keep direct Home navigation
choices within one authorized session. Keep the operating branch fixed on
Dashboard. New management visits start at all eligible locations.
On Beta the unconfigured shop clock caused the hourly aggregate to use UTC
while bill headers used device time. In that configuration the authorized
Board can use the existing time-bounded receipt reader for all its figures.
Never guess a timezone offset or change shop settings to reconcile reports.

## 15 December 2026 — Home graph interaction parity

The owner requests the functionality of the reviewed Home preview across
Live Dashboard, All Shops and Live Business Board. #578 retained the earlier
graph strip. Use a compact primary panel, changing readings, graph navigation,
date and hour selection, comparison by shop or cluster and scoped bill access.
Keep distinct side-by-side shop bars and consistent colors. Preserve report
permissions, actual stock and payment calculations, confirmed data transitions
and the existing supplementary reports. No live data or schema edits.

## 15 December 2026 — Home comparison and Inventory cards

Match the reviewed Home layout. Keep important cards above compact graphs,
a single swipe row, hide/show, choice and pin controls. Avoid native horizontal
scrollbars on summary cards. Retain all table columns and horizontal access.
By default compare the full authorized multi-shop directory. Keep shop colors
consistent across daily, monthly and hourly measures.
Each date or hour must have one separate bar per shop. Never stack shops
into a combined bar. Allow horizontal swiping for dense ranges. Support a temporary
shop focus without changing totals, report scope or the underlying data.
The Live Dashboard stays on the authorized current branch.

## 15 December 2026 — DEC-57 daily missed receipt numbers

The owner chose BRANCH-MB01-YYYYMMDD-0001 for late entries. The day is
the original business date. Use a separate atomic daily sequence and retain
the internal operation ID and old references. Keep original cashier, original
sale date, entry timestamp and entering account distinct. Preserve normal till
reservations and historical tax, audit, stock, tender and drawer rules.

## 15 December 2026 — DEC-57 follow-up

The owner wants the missed-bill action only on Bill Search & History for
administrators. Preserve the original sale time, cashier and payment details,
including the configured machine and only its accepted card types. The
owner ruled out sample or manually entered card types and issuers.
Identify the entering account from the verified session. Retain the two
stock modes, atomic historical ledger and original DEC-57 approval boundaries.

## 30 November — Separate Stock History ledgers by branch

The owner requires Operations terminals to use the ledger of their verified
branch. Tills in one branch share its opening and accepted movement history
and retain their own pending transactions and upload proofs. Authorized
Management PCs can hold and view several separate branch replicas. Browser
Management retains its authorized single-branch verification workflow.
Changing the active report never changes the registered branch or sync scope.

## 30 November — Automatic Beta merge after verification

For the current PR #514, the owner asks to finish Demo's opening and merge
into Beta only after combined live Web and Windows acceptance and all checks
on the reviewed head pass. Keep the exact Windows and hosted SQL approvals
and the scoped live opening window separate.

The owner also approved a Beta Web-only deployment of the exact reviewed
PR #514 build on 3 December. The PR remains unmerged. Windows, till cutover
and Production remain deferred.

On 3 December the owner approved only the six exact Stock History SQL
payloads listed in the tracker for Retail POS Beta. Verify live Web first,
defer Windows, and retain the specific owner approval requirement to merge
PR #514. The approval does not cover a live till cutover or Production.

The 1 December instruction for Stock Ledger PR #514 specifically requires
explicit owner approval to merge. Continue implementation on that draft.
The owner prioritized hosted database and Web Management acceptance before
installed Windows acceptance for this feature.
An existing verified opening is reused. When one is absent on upgrade, the
first opening uses the shop's existing authoritative stock at the first
safe cutoff. Earlier dates require their own complete evidence.

The owner requires agents to merge completed, verified Beta features
automatically after every applicable check is green on the exact reviewed PR
head. Unfinished work and unresolved checks hold the PR open. Production
promotion, installer publication and database changes retain their separate
approval steps.

## 15 December 2026 — Home pages

Use the reviewed Home layout with the live authorized directory and confirmed
report data. Keep Dashboard on its selected branch. Default management totals
to all permitted shops, allow clearable branch and cluster filters and local
card pinning. Include date/time, bill inspection and export by selected hour.
Keep summary rows touch-scrollable, graph controls at the edges and charts
below the main information. Preserve existing financial and access rules.

## 26 November — Advanced Inventory Reports architecture

Extend the existing report route and admit all reads through the current
account and terminal permissions. Use stable product and location IDs for stock
identity. Barcode aliases share the parent stock unless a stored variant
identity has its own stock. A database reconciliation or a nonphysical system
snapshot is reporting evidence with its own provenance. A physical stocktake
retains its existing approval and writer-coverage requirements.

For historical valuation require cost and retail-price evidence applicable to
the selected cutoff. Keep unavailable prices explicit. Current catalogue prices
and current-only products cannot complete a historical balance or valuation.
Prepared schema and live activation stay separate, with automatic backfills
and test transactions owned by authorized app workflows.

## 23 November — approved two-till protected financial rollout

The owner approved an application-managed protected financial enrollment only
for the two registered Retail POS Beta test tills in the Stock Report cohort.
Reuse the authorized, named, device-bound stocktake workflow and require fresh
not-pending proof from each distinct till before enabling both together. Keep
the approved schema review boundary. The app must own enrollment writes and
the synthetic sale. Production, other branches and saved operator data stay
outside this task.

## 23 November — Stock Report application-owned enrollment and history

The owner requires authorized application workflows for all record changes,
including private test enrollment, stocktake and synthetic sales. Schema
upgrades must preserve existing records. Use only the two isolated Retail POS
Beta tills for live acceptance, including before/after sale reports and an
offline restart. Keep PR #401 and the paired installer release conditional on
those results and required checks. The prepared direct guard scope/enrollment
SQL is superseded. See the task tracker for the current acceptance gates.

## 20 November — scoped feed performance authorization

Use a separate Beta branch at 439a4c5a for the feed performance change.
Benchmark and prepare the additive path using disposable fixtures. The live
Beta read-only baseline had 293 fresh feed requests and two at warm reopen.
Retain the protected shared download authority, pending SQL work, visible
fields, byte bounds, and existing v2 compatibility. The owner approved the
additive migration for Retail POS Beta. The private v3 function is installed
there with service-only access, and the protected v2 fingerprint is unchanged.

## 19 November — dependency advisory refresh and beta release continuation

The owner renews the request to use agents, finish PR #477's checks and merge
and publish beta only after they pass, preserving production and saved local
data. The official GHSA-fc5q-39xc-vjpf record was withdrawn at
2026-11-18T15:38:56Z. A fresh unchanged-lockfile `npm audit --audit-level=high`
returns exit 0: zero high/critical and 18 moderate findings. No dependency,
audit threshold, allowlist or waiver changed. Refresh exact-head CI rather than
treating yesterday's withdrawn record as an unresolved package patch.

The earlier acceptance below remains the runtime evidence; this continuation
corrects the audit/release status and the stale release guide that incorrectly
described beta as sharing production's database. The beta release uses the
isolated Retail POS Beta target and preserves operator-managed configuration.
Required exact-head checks, merge and publication are still separate gates.

At the owner's further request, all five open Dependabot PRs (#462–466) were
refreshed, independently reviewed, passed their new checks and merged into beta
`b5c5d9eb`. Its combined CI passes. The pinned Node 22.22.2/npm 11.4.2 isolated
dependency UI checks pass 46 unit tests and 46 cold-browser scenarios with zero
external requests or console/page errors. A one-line harness scan-entry fix
corrected initial cold-optimizer React errors; all assertions remain intact.

The unresolved #477 review proved a real renderer issue after lost refund IPC
responses. The actual receipt UI and PosProvider now preserve and reverify the
same Main handle for an uncertain attempt, including when a background snapshot
already sees the refund. Context/connection changes invalidate it; a saved
refund flag alone never authorizes confirmation. Ninety focused tests pass,
including execution of the actual UI/provider callbacks with the real Main
authorization and receipt repository against a controlled SQL fixture. Main,
native SQL and hosted writers are unchanged. The existing renderer/Main restart
and handle-retention limits remain explicit. Final combined-head CI is required.

## 18 November — current beta acceptance and conditional release authorization

Latest source checkpoint: `9e458546` passes 7,730 application tests and every
required database, lint, TypeScript, build and platform stage except dependency
audit. The actual FIN62 SPLIT/offline PIN, grouped CASH/offline PIN and grouped
CARD/hosted-certificate two-till slices all pass on the isolated Beta target.
The grouped slices include real approval expiry, a discarded accepted response,
fresh-process original-operation replay, expired-cursor archive recovery and
both verified native handbacks; each finishes with stock 20 and one refund
movement. The central catalogue/stock/transfer and booking RPC smoke also passes:
global SKU allocation, branch permissions, dispatch replay, verified receipt,
permanent zero-stock catalogue membership, booking partials/overpayment denial
and exact handover/change/replay. Independent final Beta queries confirm all
20 original sale/item hashes unchanged, with no missing or changed row. These
central calls do not certify the native transfer upload barrier, installed UI
or offline booking; grouped native booking retains its explicit safe hold.
The official picomatch release remains 4.0.7 with
no published patched version for GHSA-fc5q-39xc-vjpf; merge and publication stay
blocked without weakening the audit gate. The chronology below records earlier
intermediate findings, not additional current failures of these passed slices.

The owner now authorizes agents to resolve PR #477's dependency-audit blocker,
apply the reviewed migration and run two-till acceptance on Retail POS Beta
only, then merge into beta and publish after all gates pass. Production and
saved operator local data remain excluded. The explicit current publication
request is conditional on passing checks; implementation or merge alone is
not acceptance.

PR #477 adds two hosted migrations but no local schema DDL. Future production
rollout must compare that target's migration ledger and each older local SQL
schema, then apply only reviewed missing upgrades with backups and pending-work
preservation. Never reuse Beta identity guards or run fresh-setup scripts over
existing production records.

Reviewed source head `9a7e36d0` completes durable grouped/FIN62 refund approval
and original-operation recovery, including offline first-sale/refund ordering.
431 focused tests and eight disposable LocalDB groups pass. Exact-head CI
passes 7,677 application tests, SQL checks, lint, TypeScript and builds; its
dependency audit is the remaining source merge gate. Do not infer hosted or
installed acceptance from that result.

The lucky connector currently verifies project `irjkmhgrjgcaoixcixut` named
Retail POS Beta, organization `fdcvzkttecaczesclvgd`, as ACTIVE_HEALTHY. Pin
that exact target before any approved hosted write. Use disposable owned
two-till SQL databases and marked synthetic Beta records; preserve installed
profiles, pending work, production, settings secrets and signing credentials.

The approved hosted receipt-probe migration is now applied on that exact Beta
target: ledger `20261118053019`, source file `20261117233612`, function MD5
`939a54a94ceb0498f57493574ac903bf`, postgres/definer/pinned search path and
service-only execution verified independently. Existing counts stayed nine
sales/eleven items/zero financial nodes. Do not replay based on the differing
ledger/file timestamps. Current-source hosted smoke and publication remain
pending. The owner has since started the reviewed current-source loopback relay
on port 18446 with a masked Beta-only server key. The key is not persisted or
exposed to clients.

Hosted acceptance exposed two additional defects: the en_US database locale
sorted strict financial-fact keys differently, and a held financial aggregate
could let its refund stock movement escape through Change Tracking. The locale
guard is corrected in source and on Beta only (source `20261118060529`, ledger
`20261118061241`, fact MD5 `49814368b1669fc9d9943aca23eb5ce1`); valid split
facts and malformed-field rejection were verified without business writes.
The native ownership correction passes 76 focused tests and 12 isolated ODBC
LocalDB groups, including concurrent capture and accepted movement replay.
The fresh FIN62 hosted slice now passes after normalizing only the SQL UUID
argument at the refund-route wrapper (52 adjacent tests pass). The exact original
saved refund survived a separate Node run and owned SQL process restart, then
replayed its remaining journal without resaving money. Independent cloud
read-back confirms both tills' sale/refund state, split tenders and stock 20,
one sale movement and one refund return (net zero), and zero manager signing
enrollments. Retain the failed earlier marked fixture's OPEN/stock evidence;
do not reset records to manufacture a pass.

Grouped recovery also exposed strict RFC validation of historical SHA-derived
publication UUIDs. Correct only that read-only publication field to canonical
PostgreSQL UUID syntax; command, author, sale, terminal and graph/scope checks
stay strict (34 focused tests pass). Rebuild the isolated relay before resuming
the same retained grouped databases. Grouped cursor/hosted certificate acceptance,
the remaining functional smoke and exact-head CI are still pending.

The Worker rebuild fixed actual shift-page recovery. A subsequent native
cash-birth comparison against an already bootstrapped canonical refund is now
handled only with an exact later full graph from the same verified pin. Complete
child sets, immutable amounts, pending journal/CT and atomic stock/cursor guards
remain enforced; independent review and 78 focused/eight actual ODBC groups
pass. Same-GUID hosted continuation remains the next gate. Mixed correction
chains retain review rather than being guessed. The automatic `afc37261`
typecheck found only test-fixture inference errors; their minimal typing fixes
pass 21 tests and await the next clean CI result.

The grouped offline PIN/lost-ACK/expired-cursor/native handback test now passes,
with both tills at sequence five and stock 20. Exact-head `24bde46d` CI passes
7,723 tests and every stage except the unchanged dependency audit. A separate
CARD hosted-approval test identified and corrected a PIN-only admission option
that rejected verified human Auth sessions. Existing bound-device, witness,
scope, manager, exact basis and expiry checks remain; machine and unbound or
revoked PIN callers stay denied (70 focused tests pass). Rebuild and verify this
latest server change before the original saved CARD refund is committed; hosted
certificate expiry and central functional smoke remain pending.

## 18 November — earlier beta local writes, startup and idle sync checkpoint

The owner approved implementing the read-only audit recommendations with agents,
preserving production and saved local work. PR #474, reviewed head 59514e5c,
passed required CI and merged into beta 656c395a. It coalesces heartbeat writes
to 60 seconds without delaying 10 second revocation checks or security notifications,
and reuses empty legacy recovery ranges only inside one serializable transaction.
Its 84 focused tests and independent review passed.

PR #475, reviewed head e4cea65b, passed CI and merged into beta b27e6316.
It contains verified local write routing, supported native store-rule edits
while online and accurate count/content/deferred-service wording (168 focused
tests passed together). PR #476 contains truthful bootstrap and shift-specific
review presentation with stale-async guards (136 focused tests passed). Its
initial CI caught two stale test contracts. Corrected head dc7a8e66 passes source,
SQL/upgrade/history, lint, TypeScript and builds, but the high dependency audit
now blocks merge: picomatch 4.0.7 remains latest with no published fix for
GHSA-fc5q-39xc-vjpf. The upstream advisory was reviewed on 17 November; these
POS fixes did not change dependencies. Keep required CI/audit policy intact and
do not claim the startup fix is merged or installed yet.
Refund admission and transfer dependency handoff passed 196 focused tests and
independent review. All affected slices and updated CI fixtures passed together:
610 tests in 29 suites.
PR #477 contains that financial slice and the verified rules/evidence. The current grouped
refund protocol still cannot use offline manager PIN approval as durable hosted
proof; unsupported PIN refunds stop before local commit, and expired/lost hosted
approval recovery remains separately tracked. Do not certify unlimited offline
refund approval or complete installed acceptance from these tests.
The [evidence](database/beta-local-first-recovery-2026-11-18.md) keeps source
checks separate from full installed/restart/offline acceptance and publication.
No hosted schema change, production write or another installer is approved here.

## 7 November — mixed-client scoped history transport

Use an explicit scoped download request and server-verified scope on every
upgraded index, rows, history bootstrap, feed and count operation. Keep
current legacy readers and the previous gated v2 endpoint separate until a
coordinated cutoff. Additive staged routines need distinct names from the
reviewed full cutoff migration, including its helpers. Production SQL,
installed acceptance and exact promotion have separate review boundaries.

## 7 November — recover verified shifts independently of audit history

A confirmed missing protected audit-history reader may defer history while an
existing Operations till attempts proof-based shift Change Tracking recovery.
Require a completed same-branch snapshot, a matching registered source and
positive expired checkpoints limited to the shift graph. Preserve readiness
gates, pending local work, exact coverage and branch verification. A cloud
scope cutover, live repairs and another production release need separate
approval.

## 7 November — mixed-version fleet rollout decision

The owner approved implementing and isolate-testing a narrow bridge for truthful
operational readiness while scoped history is pending, and automatic held-bill
completion only when durable evidence proves the saved sale and exact local cart
lineage. Each terminal retains its own identity, scope, pending work and recovery
state. Conflicts stay with the existing authorized review workflow. The live
database, installed terminals and production promotion need separate approval.

4 November FIN62 monetary decision: owner explicitly approved ONE exact-decimal tender calculation for NEW closings/corrections, with final currency totals rounded to two decimals and half-cent ties away from zero. Preserve all existing saved sales/receipts/closings and accepted history; no backfill/recalculation. Use an explicit new formula/protocol version rather than relabel legacy native/PostgreSQL rounding as equivalent.

4 November FIN62 multi-terminal decision: validate the complete financial snapshot KNOWN to the saving terminal at the action's transaction. Do not wait for all offline terminals or silently certify global completeness. Later unseen uploads do not rewrite the accepted original snapshot; a later authorized correction captures its own known-data snapshot. Preserve branch scope, authoritative baseline/delta validation, audits and pending work.

## 4 November — action-specific shift financial validation decision

Each ORIGINAL closing and later authorized administrator RECOUNT/correction must validate the financial inputs at that action's saved point. Preserve prior accepted audit/receipts and later legitimate corrections. Do not compare a delayed historical closing to today's mutable refund state. Booking-deposit drawer attribution remains a separate task. FIN62 preparation may not claim complete financial verification from internally consistent graph values or author signatures alone.

Owner requires all proposed cloud/local database upgrades collected for exact final review before any application. Supabase is production even when used by beta. Prepare additive existing-data local SQL upgrade files where required; no reset/rebuild, stock/sales rewrite, credential or permission change is authorized. Membership and checks requiring owner credential entry remain excluded. Release requires explicit tested acceptance, not a zero-error promise.
## 4 November FEED55 rollout evidence

The exact owner-approved service-only bounded feed RPC and PR384 are applied/deployed on beta. Existing selector/privacy grants and businessrecords are preserved; native continuation is bound to authenticated response metadata. Live147request sample all200/ok with no CPU-exceeded; CPU2–114ms/mean9.469 means NO guarantee allrequestsbelow10ms. Electronfeed131613→133184, all6shiftCTvalid; largebacklog stilldraining. Keep implemented/sample-verified status distinct from fullsync completion, production promotion or installerpublication. Supabase migrationtool ledger20261104042158 corresponds to approvedfile20261104040251, SHA83495D696622241ECA2A8D396234E2FD65EE7C7A3050E93E4280638D6530D59B; do not replay based solely on differing timestamps.
## Historical project memory

## 17 November — measured beta Electron catalogue acceptance

PR #472 is merged into beta at efe0d948 after exact-head CI passed; the native
sale-item fix still needs a newly published/installed beta beyond beta.10.
An actual beta.10 inventory UI save produced one zero-stock SKU-000008 in pinned
POS_Local_Beta, its durable journal29 and automatic cloud acknowledgement.
Both databases contain the same identity, branch and values. A guarded brand
update on the same synthetic Beta row downloaded as version2 with no upload
echo. Independent read-only local and hosted agent checks confirm that limited
round trip. Preserve the existing local-first writer and coordinator; keep
nullable sale-item labels under their verified sales parent and retain safe SQL
diagnostics. See [the scoped report](database/beta-sync-smoke-2026-11-17.md).
Do not turn this into whole-POS, disconnected/restart or updated-client financial
acceptance. No production database change, local reset, registration change or
additional installer publication was part of this test.

## 14 November — one-file beta setup and active replacement local SQL

Owner requests one standalone local SQL file that creates only missing
POS_Local_Beta, selects it internally and installs current full core/sync schema.
Reuse the reviewed strict fresh payload, reject caller/implicit transactions and
populated targets, and never drop a database on failure. Exact operator instance
selection remains necessary; creating/installing the beta database does not
change Electron connection fields. No production or installed DB application.

Re-registration recovery was incorrectly gating read-only SQL discovery. Permit
authorized discovery independently of retained recovery. Owner additionally
confirms the replacement is active and requires new local SQL configuration and
normal workflows. Admit only a positively verified fresh managed target under
the exact active replacement/project, preserve previous pending history/profile/
encrypted credentials separately, and pin/recheck actual database identity before
readiness/restart. Never treat active registration alone as proof old work was
recovered. The installer intentionally seeds one exact default store-group row;
admission may retain that unchanged built-in row and the exact migration ledger,
but no business/history/pending rows. Implement with focused agents/tests;
publication remains separate.

## 13 November — current beta database package and offline close

The owner clarifies that the requested deliverable is SQL for existing Supabase
and local SQL Server databases, matching the current event/outbox plus Change
Tracking beta. Do not supply an old025–030-only file as the complete newer sync
schema or run a fresh installer against populated data. Prepare guarded files
and one downloadable bundle; record source/target hashes, recognized baselines,
transaction ownership, rollback and focused fixture results. Supabase Beta is
irjkmhgrjgcaoixcixut through lucky, system identifier7703759698107299042, with
20261110031005 already installed on read-only inspection. Production remains
excluded; its later upgrade needs its own baseline/delta and execution approval.

Electron must work offline for supported actions when configured local SQL,
offline authority and scoped baseline are ready. At offline close, finish local
saves, verify readable durable pending storage, skip cloud sync and its required-
sync dialog, and retain queues for reconnect/restart. Online close attempts the
existing authorized final sync with bounded retry. Local save/storage failures
remain real blockers. No local SQL plus no internet cannot support new business
writes. Do not confuse network failure with actual permission denial or promise
offline provider acceptance. Record this rule separately from SQL preparation.

Automatic expired-history/date-window recovery uses committed checkpoints,
scoped snapshots and verified operation evidence without deleting pending work.
Date/time alone never establishes a conflict winner. Newly documented permanent
receipt-based catalogue behavior remains distinct from implemented/tested schema.

Prepared files now live under database/beta with a deterministic generator and
frozen catalogue/source manifests. The cloud wrapper verifies/no-ops on the
captured current beta and applies only the recognized prior reviewed delta;
the local wrapper requires existing POS_Local_Beta/core24 and composes13 reviewed
metadata modules atomically. The protected1.4.82 file and all source SQL blobs
remain unchanged.36 focused Node tests and16 owned disposable LocalDB groups
passed, including populated rerun, pending/checkpoint/grant preservation,
rollback and portable FK-name checks. Only beta metadata was inspected remotely.
No live schema application, production action or installer release occurred;
fixture success is not installed/two-till acceptance. Fresh installations and
future production deltas stay separate; do not bypass beta guards.

Owner then clarified the local database does not yet exist after the expected
51031 target refusal. Provide the separate current-fresh local entry, not a
weakened existing-upgrade guard. It requires a pre-created empty POS_Local_Beta
and runs the unchanged full beta core plus the current13-module upgrade. Document
creation/selecting in SSMS. Fresh core/metadata commits remain separate; stop on
errors and preserve any partial setup. Final checks:37 focused Node tests and19
owned LocalDB groups, including three fresh/populated-refusal cases, passed.
No operator database was created/applied. The already-current Supabase Beta
project still uses its existing-project verifier; never fresh-replay it.

## 13 November — explicit cluster and branch workflow rules

The owner additionally requests cluster-based and branch-based rules. Extend the
existing [workflow rulebook](pos-workflow-rules.md#cluster-and-branch-rules) with
C1–C18, B1–B18 and a scope/acceptance matrix; require it from AGENTS.md. Preserve
all previously approved terminal, PIN, permission, Settings and page workflows.

Same-cluster eligible catalogue sharing, separate branch/location quantities and
financial history, global SKU identity, posted-transfer provenance and the latest
positive active same-cluster stock-availability exception remain controlling.
Cluster membership is not user authority. Operations remains registered-branch
bound for every role; Management scope must be independently verified. Shared
SQL/replica contents and NULL assignments grant no extra access. Preserve section
inheritance/locks, Dashboard selected-branch scope, explicit All Shops cluster
filters and the Business Board authorized company directory.

Cover initial bootstrap, push/pull, paused outbound work, reconnect and expired
history recovery using each table's declared scope/ownership. Retain pending
work and original identities on branch/cluster/connection changes. Private stock
remains a saved preference, not proof of a new enforced ACL. Do not invent an
arbitrary Management subset implementation, independent warehouse ACL or blanket
intra-cluster approval requirement. Existing recorded runtime limitations remain
unverified/unresolved by this documentation-only change. No live schema/data,
runtime policy, Membership, production or installer-publication change is made.

The owner further clarifies one shared running SKU sequence across all branches
and clusters in the same POS database. Every distinct new product has a globally
unique SKU; per-branch/cluster counters must not collide. Preserve the existing
atomic allocator/reserved-range model, manual/import uniqueness and stable SKU
on retry/replication of the same canonical product. A global sequence does not
merge catalogue visibility. Offline reservations may create gaps or out-of-order
creation times; strict gapless offline numbering is not established. Existing
SKUs, counters, schema and business data are unchanged by this documentation.

The owner selected separate cross-cluster reference-view and selected-product
sellability controls. C16 records the desired product/target selection: viewing
alone enables no sale or source stock/cost/financial access; sellability needs
allowed visibility, ordinary branch/action rights and destination stock policy.
Keep the same canonical product/SKU and preserve stock/history/pending evidence
when hiding or disabling future selling. The current manual selector is not
established as implemented. This is documentation approval only; reconcile
existing transferred-product visibility during a separately authorized runtime
change, without disabling legitimate existing trading or widening other access.

The later controlling correction is C17/C18: a verified posted purchase receipt
or completed incoming transfer adopts the SAME canonical product/SKU into the
receiving cluster's normal catalogue permanently, with distinct branch quantities
and retained origin/provenance. Zero stock must not hide/unshare it, downgrade it
to reference-only or archive it globally. Normal product status, explicit selling
restrictions, user rights and branch stock policy remain applicable. Further
receiving reuses the existing record; show origin, catalogue memberships and
local quantity separately. Persist membership independently of live stock and
finite transfer/history windows. This supersedes requiring a separate manual
reference/selling selection after legitimate receipt; optional manual reference
controls remain for unadopted items. Unrelated clusters gain no automatic view.
Purchase/zero-stock persistence and cross-platform enforcement are requirements,
not verified implementation or permission to apply schema/data changes.

## 13 November — approved workflow rulebook and PIN-user provisioning

The owner approved the terminal/login/permission rules T1–T24 and shared Settings
rules S1–S14, plus all Settings page/subpage responsibilities, and requested
equivalent rules for Home, Selling, Inventory and related workflows. The permanent
reference is [POS workflow rules](pos-workflow-rules.md), required by AGENTS.md.
Its operational rules preserve existing approved financial, branch, catalogue,
booking, report and recovery policies; they are requirements, not new pass results.

The final T10 correction supersedes any reading that each user must previously
sign in on each PC: automatically provision every eligible PIN user's authorized
account/status/scope/permissions and protected sign-in verifier into connected
local SQL through registered-device sync authority when online service is
reachable, independent of the current person session. No readable PIN/password
copying, universal branch access or automatic person login follows. Sign-in and
approval credentials stay separate. A signed-in person's granted actions within
their authority require no additional approval PIN. Existing explicit approval
policies beyond direct authority remain in force; remove the unrelated manager
prior-sign-in example from T10. Known revocation/denial cannot become offline
admission, and disconnected devices retain approved freshness limitations.

Preserve T13 explicit user grants/denials on ordinary account edits; explain an
intentional role preset change before save. T15 requires visible page/action
dependencies and a deliberate authorized grant, not silent privilege expansion.
The current batch is documentation only: runtime compliance/permission defect
verification, code fixes, database changes and installer publication are distinct.
Membership remains ON HOLD and production is excluded.

## 12 November — online fallback includes explicit replacement recovery

The owner clarified that no connected local SQL must use the configured online
database, and requested agents to fix the still-blocked re-registration. An
explicit native-authorized online recovery can replace registration while
retaining unknown previous local work in a sealed Main-only recovery hold.
This supersedes requiring a readable local SQL target before every replacement;
it does not mark queues empty or allow old local data under the new identity.
Preserve previous binding/settings/evidence, enforce the local hold across
startup/IPC/sync, use normal online account/branch authority, and keep schema,
production and installer publication approvals separate.

## 12 November — saved SQL connects during application startup

The owner explicitly requires enabled, saved local SQL Server configuration to
be restored and connected automatically as part of Electron startup. Do not defer
connection until Settings, login or a business action. Show startup progress and
verify the canonical connection, required schema and scoped bootstrap before
publishing local trading readiness. Keep one coordinated native connection path,
operator settings, permissions, pending work and existing unavailable-SQL fallback.
This grants no new schema/data execution authority and does not classify a
missing previous SQL profile as a fresh terminal or an empty queue. The separate
beta.7 replacement-registration recovery case remains unresolved.

## 12 November — explicit Emergency Access registration repair

The owner reports beta.6 cannot recover the saved registration and cannot open
registration in Emergency Access. Current credential-free diagnostics identify
a terminal-token mismatch; ordinary retry cannot reconcile different identities.
Fix the repair lockout through the existing verified Emergency Access session
and an explicit operator choice, preserving saved evidence and native pending-
work, branch and proof checks. This supersedes blanket hiding of the activation
form in Emergency Access for a readable connection plus known registration
failure: expose only an explicitly chosen guarded repair flow, never classify
the failure as a fresh device or grant trading. Keep unreadable native storage
closed. A dedicated native repair action may connect the saved previous SQL
profile without requiring old registration restoration, editing its target or
running schema/bootstrap changes. An absent/unreadable saved profile is not
proof of no pending local work. Production,
live schema/data changes, manual profile resets and relaxed identity admission
remain excluded.

## 12 November — retained registration selection and beta publication

The owner reported beta.5's registration recovery pending and main startup
failure, and explicitly requested agents to fix and publish the next beta.
Baseline is `b8a9a781`. Installed diagnostics show an original-binding refusal;
source reproductions prove an old plaintext fallback can hide a valid encrypted
registration, and either format may be the newer copy. Consider the bounded
retained candidates only through the existing strict native original-binding,
project, proof and canonical verification. Preserve evidence and stop on an
actually changed native context. Distinguish unreadable marker, binding/project,
proof and verification failures using credential-free reasons on recovery and
startup screens. Do not weaken branch/terminal locks or fabricate lost proof.
After focused checks and exact-head CI, merge beta and publish the owner-requested
beta installers. Production, schema/data changes and direct installed-profile
repairs remain excluded.

## 11 November — Electron saved settings must restore before sign-in

The owner authorized agents to fix beta.4's saved-settings restore failure on
Electron. Read the device's encrypted database/backend settings independently
of retained-registration verification in recovery. A failed registration read
must remain unknown and must not open new activation/trading access. Recover
only the original proof-verified registration through a bounded native restore
operation; ordinary activation writes keep their existing permissions. Preserve
operator settings, stored evidence and pending work. Use focused isolated tests
and beta PRs; production, installed-data repairs and another installer release
retain separate approval boundaries. Baseline: `5011a42b`.

## 7 November — two-way POS synchronization plan

The owner requested permanent rules for the revised two-way sync plan and a
backup of the earlier rules. SQL Server 2025 Express uses the existing ODBC
connection and one durable business-event uploader. Change Tracking is limited
to approved legacy current-state mirrors. Supabase sends authorized committed
change groups back through the durable feed, with private Realtime wake signals
and checkpoint-based catch-up. The [current plan](database/pos-sync-implementation-plan.md)
controls staged implementation. Live acceptance requires matching data and an
isolated two-till cutover and handback drill. The plan records proposed pilot
settings. Store policies, staging targets and production actions retain their
existing approval boundaries.

Store rules synchronize in both directions. An authorized Management account
can save for a permitted selected store through the cloud. An Operations till
is restricted to its registered store. Use the existing verified settings save
and preserve the original expected revision on any deferred native edit.
Distribute the committed result to the eligible tills for that store. Keep
Management replicas read-only and preserve the operator's existing connection
fields.

On 9 November the owner requested completing sync code on PR #451 with
agents and focused tests. Only the production project is available. Keep
hosted acceptance, the beta merge and installer publication pending. Run
database checks against disposable instances and keep prepared SQL outside
the deployed migrations.

The owner subsequently created a separate Retail POS Beta project in
luckycharms Org and authorized its POS schema, isolated test relay and
two-till acceptance on PR #451. Use synthetic data and independent test SQL
Server databases. This supersedes the hosted test hold for that isolated
project only. Production and shared deployments remain outside the work.

## 7 November — branch history isolation and affected-PC follow-up approved

Owner approves agents to fix history synchronization so Operations terminals
receive their own branch's history and explicitly enabled Management replicas
receive all shops in the configured company database. Check Electron/web held
sales and the now-connected affected PC. This authorizes bounded implementation
and isolated tests plus read-only remote inspection, not live SQL, automatic-DDL
activation, data copying/deletion, queue/checkpoint/registration reset or release.
Present exact cloud/local database changes and target before application.
Keep shared catalogue/availability rules, current user/action permissions,
offline checkout and retained closings/corrections intact. Root must resolve
unattributed/global history safely; timestamps or counts alone grant no access.


## 6 November — chart and summary presentation refinement

Owner requests clean, compact, readable chart frames with soft graph ends/joins,
hidden-bar HORIZONTAL finite scrolling/swiping and smooth confirmed-data summary reveals.
The latest owner correction explicitly supersedes earlier vertical/two-column
chart layouts: all graph cards use the same responsive width, height and plot. Unknown
initial values stay hidden; meaningful negatives remain, and All Shops retains
its zero-valued directory entries. Preserve current branch/identity/permissions,
same-scope confirmed refresh/error behavior and reduced-motion support. This is
Point tooltips use transparent backgrounds with theme-foreground labels/values
and colored indicators; preserve mouse/keyboard interaction and readable axes
in light/dark themes. Plot-only transitions never fabricate numeric zeros.
This is presentation only: no provider, query cadence, financial calculation, database or Membership
changes. Root keeps a separate HMR preview alongside existing web and Electron.

## 6 November — complete history-count coverage without changing audit scope

The strict70-table reconciliation check exposed a confirmed central contract gap:
the live four-argument count wrapper delegates69 registered tables and omits
change_history. Prepare only an exact-source/metadata-guarded append of the missing
count, preserving its existing all-history bootstrap predicate and service-only
authorization. Do not weaken client completeness validation or fold the separately
held broad audit-privacy review into this correction. The current21019 cloud and
20799 local history totals are a net220 gap; a consistent UUID comparison is needed
before classifying missing, local-only or divergent facts. Live history pull already
supports UUID dispatch but its feed trigger is absent. Future trigger/recovery work
requires its own concrete plan and exact database approval; no manual PC/cloud row
copy, checkpoint reset or history omission is authorized.

## 6 November — existing-PC stock-history delivery

Prepare one consolidated existing-data local SQL file, retaining the reviewed
025–030 transaction/shape guards and appending031 only after the stock-history
writer explicitly freezes its source. The currently released preparation artifact
090F24031A07660C2D36512D2B38197A06491BB28408CCAAFDBB66FC400A4730
is not silently extended with unfinished metadata. Preserve existing records,
grants, local pending work and operator configuration; unknown/partial shapes
fail closed and the complete update rolls back on failure. No live application
or publication is authorized by preparation; exact file/target review remains.


## 6 November — consistent trading charts

Cards must remain hidden until their current branch/cluster/range read is
actually confirmed. Preserve same-scope confirmed cards during background
refresh with truthful stale/error status; scope/identity/cost-permission changes
hide the previous scope immediately. Preserve meaningful negative values and the
loaded All Shops zero-shop-directory exception. Historical chart color/layout directions below are SUPERSEDED by CHART80 on
6 November: use the full existing authorized directory to allocate12 categorical
hues before selection/rank/date, and a finite HORIZONTAL rail. Directory membership
changes can change color assignments; over-capacity series retain labels/styles.
No infinite duplication.


SUPERSEDED historical direction (retained as history, not an active rule):
equal-height chart cards and fixed plot heights
on Dashboard, All Shops and Live Business Board, in a vertically scrollable
area with its scrollbar hidden. Use two columns on large screens and one on a
phone; charts are never infinite/horizontal carousels. Separate revenue and
gross-profit trends (now combined under CHART80), retain a stable vivid color for each authorized shop, and
offer daily/monthly grouping plus Today,15days,20days and custom dates. The
financial comparison stacks cost plus gross profit to revenue and labels margin
as a percentage; it must not stack revenue a second time.

Dashboard remains the selected registered/authorized branch, All Shops follows
its selected cluster (or explicit all authorized clusters), and Business Board
uses only its authorized company directory. Existing financial, refund,
sponsorship and export rules remain unchanged. Hourly figures must use actual
saved sales/cost evidence, never apportion daily profit into hours. Reuse existing
bounded sales on Dashboard/All Shops; prepare a bounded authorized Board hourly
read separately if required. Any new database routine remains preparation only
until exact-target/file approval. Membership remains ON HOLD.

## 6 November — dependency integration is beta first

The owner requests the latest local Electron preview and prompt integration of
completed chore/version PRs into beta. This does not approve main promotion or
native publication. Retail version1.4.82 is already prepared; dependency PRs406
through410 do not increment the application version. Recheck their combination
with actual current beta before merge: the original green dependency checks use
the older beta4e9a854a, while the reviewed destination is3074a475. Preserve source
commit attribution, resolve only necessary dependency-lock conflicts, and keep
payment/recovery source and all operator profiles/databases untouched. Use a
fresh isolated dependency tree rather than changing the running Electron's
shared node_modules. Record runtime/package acceptance separately from CI.

## 5 November all-table synchronization clarification

Dashboard decision69: Live Dashboard selected operating branch; Live Business
Board company-wide across authorized shops/clusters; All Shops cards/charts
follow the explicit cluster filter, with All clusters showing every authorized
shop including zero-data shops. This supersedes the earlier always-visible-card
rule only for a selected cluster. Never expand management grants or normal till
branch access. Use consistent shop series/colors and existing financial formulas.

The owner confirmed "All applicable tables; missing/changed records only."
Cover each applicable table, dependency group, tombstone and recovery path within
the one coordinated sync pipeline. This does not authorize repeated full-table
downloads, changes to per-table access/direction or activation of Membership.
Initial authorized baselines and scoped expired-history recovery snapshots remain
required where saved progress cannot safely support incremental downloads.
Owner selected one coordinated active data-sync lane per terminal with bounded
upload/download turns. SQL Server remains the native durable business/pending
operation store; Electron Main coordinates requests, while protected device keys
stay in their existing OS vault. Reuse existing sync code, preserve independent
authentication/control/health and do not change Supabase connection pool settings.

## 5 November — approved legacy recovery and historical stock semantics

Owner approved actual stock at the selected original movement time. Late offline
uploads restate the applicable past stock position; cloud-arrival time is not
the business cutoff. Preserve an additional recorded/received timestamp for audit,
unique movement identity and truthful history coverage. This is a reporting
decision, not approval to invent unavailable pre-baseline balances or prices.

Owner approved audited Administrator recovery for old closings whose original
financial snapshot is unavailable. Require an actual Administrator's explicit
review, reason and immutable provenance stating administrator-reviewed historical
recovery / original financial snapshot unavailable. Preserve original cashier
details as historical claims, not new cashier signatures. Preserve later web
corrections and reject changed cloud records. Never use this legacy path to bypass
new protected-shift financial/author checks or grant broader roles permission.
Implementation and isolated tests are approved; live schema/data application
still needs exact-target/file review and separate approval.

## 5 November controlling sync and stabilization decisions

Owner approved application recovery implementation and isolated tests, using
agents, not manual local-to-cloud closing repairs. Use the existing coordinated
event/aggregate sync engine with a transactional durable outbox, incremental
downloads and resumable recovery snapshots. Preserve long-offline pending work,
original closings and later administrator corrections; versions or device clocks
alone never determine the winning closing. Runtime progress/errors must reflect
actual committed/acknowledged work. No registration, queue or checkpoint reset.

Priority is sync recovery, Electron policy loading/sharing enforcement and Excel
import correctness first, with separate focused beta PRs as they pass checks.
Historical stock reporting follows evidence/accuracy decisions: selected date
and exact time, including raw shift closed_at. Existing movement history is not
proven complete, and historical valuation cannot be inferred from current prices.
Do not fabricate past balances or promise production readiness before acceptance.

Owner explicitly authorized permanent AGENTS.md improvements. Routine approved
implementation/review/PR work proceeds without redundant approval requests;
exact live database changes and specific production promotion/publication remain
separate approval boundaries. Membership stays on hold.
## 5 November — controlling instructions and current integration status

Owner explicitly approved permanent AGENTS.md improvements: one coordinated
event/aggregate synchronization engine with durable local outbox, incremental
downloads and resumable recovery snapshots; preserve long-offline pending work,
offline checkout, permissions and original/admin-corrected histories. No version
or device timestamp alone selects a winning record. Database calls, import
accuracy, historical-report evidence and truthful progress rules are in AGENTS.md.
Routine work within an approved batch proceeds without redundant approval asks;
exact live database changes and specific production promotions remain separate.
Membership stays on hold. Existing DEC-48 stock availability is preserved.

Current verified GitHub state: PR354 is already merged and Retail1.4.81 was
published on 5 November at11:01:30 Asia/Brunei. Its older draft/pending paragraphs
below are historical checkpoints, not the current release state. New imports
PR396 and native/offline policies PR397 are merged into beta e4be3768 only.
Their merge trees match their reviewed heads; final combined policy/import
regression passed5,729 tests/7 skipped, with required platform/hosting/permission
checks passing. Installed-device acceptance remains unverified. These new fixes
have not been promoted to main or published as new installers.

PR399 single sync-data lane and PR398 permanent rules are also merged; current
beta is59674214. Production draftPR400 tracks these reviewed beta changes and
passes required checks; no new production promotion/installers are authorized.

Recovery PR395 remains draft. Its committed review/upload head c900679d passes
5,848 full-suite tests/8 skipped/0 failed and required CI, not full installed
runtime recovery. The owner approved audited actual-Administrator recovery when
old financial snapshots are unavailable; preserve that provenance and all newer
protected-shift checks. Reviewed local adoption remains an unactivated prototype.
A subsequent ordinary-delta precision regression originally rolled back. The
owner approved its exact-witness writer/baseline correction;40 actual disposable
SQL groups and53 focused tests now pass with existing guards/legacy behavior.
Full integrated regression and actual runtime adoption remain pending. Never manually copy
retained closings into cloud records. Historical stock's quantity kernel is
tested, but proven opening/movement storage, authorized loader and UI remain
unfinished. Preserve these tasks and evidence in TASK_TRACKER.md.

Last reconciled: **2026-11-03, Asia/Brunei**. This is approved architecture and
decision memory, not a claim that all implementation conforms to it.

4 November integration status: STARTUP51 (PR379) and verified cloud-repair documentation (PR381) are merged into beta. RECOVERY53 has 4,977 passing full-suite tests plus 16 real SQL Server recovery groups; both real SQL Server/API/isolated-PostgreSQL closing workflows pass, including OPEN acknowledged before offline closing. The owner-requested local restart loaded the integrated source at port8084 with saved STR1 registration and cashier list. Hosted RECOVERY53 deployment and historical local repairs are not yet complete. LOCAL54 now has three closed-summary repair preparations and a separately approved fourth stale-OPEN adoption plan; no live local repair has run. The historical preparation/status paragraphs below remain evidence for their recorded stage, not current completion claims.

RECOVERY53 source preparation passed full regression (4,961 tests), 16 actual
isolated SQL Server recovery groups, scoped lint/typecheck, web/Windows builds,
workerd privacy/wire tests and isolated Electron ASAR loading. It has not been
deployed or applied to the running POS. Only fresh, complete, exact local/cloud
graphs can bypass ambiguity as no-op evidence; all retained graphs and V0/concurrent
work must be covered before ordinary checkpoint completion. Proof is optional
for responses up to 32 KiB; larger or nonfinite/-0 cases retain full ordinary
privacy-filtered downloads with no proof header. Unknown or differing history
stays held. The three known local summary differences need separate reconciliation.
Large-request Cloudflare Free CPU and installed end-to-end recovery are not
verified. Never equate prepared code, zero queues or successful download with
completed recovery, and never manually reset checkpoints to hide the guard.

Owner approved RECOVERY53 preparation and isolated tests only: fresh verified
cloud-vs-lockedlocal exact complete-graph proof, no-op adoption for proven equal
graphs, complete retainedbranch coverage/concurrency protection before ordinary
recovery completion. Preserve unknown/divergent/pending work. No liveSQLrepair,
manual checkpoint reset, queue clearing, permissions or deployment. Empty queues,
locally editable baseline metadata or acknowledged_at alone are not proof.
This PC has18retainedshifts,zero savedbaselines/anyshiftintents,and3closedlocals
stillmissing summaries (d252a275,2e735bd8,85902cc1; allcloudpreviouslyrepaired).
Do not silently fill those differences or claim a comparison-only correction
resolves them. Exact local data repair needs separate reviewed approval.

4November SHIFT52 verified cloud repair: exact owner-approved SHA
3745EE19DCBA22F34B8ECA5395201F35CE2D88A8C736984F1745CB4BCED94650
applied after passingCI/freshpreflight. Saved1November web closing remains
effective. Five summaries filled from existing reconciliation; audit proves
unchanged counts/time/children/otherparentfacts, version6,oneaudit/twofeeds.
All27STR1graphs now validate; PR380 merged to beta4590d63b. Earlier held-eighth
original-PC requirement is superseded for this selected web repair.
Local download then reaches a distinct ELOCAL_PENDING_UNVERIFIED apply guard:
all6localgraphCTcheckpoints expired with18retainedshifts, no pending journal/
intent rows. Do not infer safe overwrite or reset from empty queues. Local
recovery/fullcheckout and original-PC adoption remain unverified; scoped
evidence/guarded-recovery preparation is a separate proposed batch.

4November SHIFT52 decision supersedes the earlier held-shift authority choice:
owner selected keeping the saved1November web closing for STR1 shift
1a349429-cea1-4f45-8d2b-36678d37ad27 and authorized preparation/isolated tests
of a one-shift derived-summary repair. Original-PC access is not a prerequisite
for this selected cloud repair. Preserve the saved web count/time/children and
audit evidence; copy only the five missing parent summaries from its existing
reconciliation. Live exact-project/artifact approval remains required. First
unblock cloud graph validation/download, then separately verify affected-PC
pending upload/adoption; never assume powering it on proves sync completion.
Earlier original-cashier restoration plans/#359 remain historical, not runnable
authority for overriding this decision. No live single-row repair has run yet.

3 November SHIFT49 verified outcome: the separately approved future-write
routine correction and exact seven-shift historical repair are applied to
ROSEGILL pos `qhrufhtbeguxydenzfey`. Seven graphs pass strict validation; their
counted amounts, closing times, children and unrelated parent fields are intact.
Seven maintenance audits and fourteen normal sync-feed entries were verified.
PR375 merged into beta `8ab8e387`. All other26 STR1 graphs validate, but the held
31 October shift `1a349429-cea1-4f45-8d2b-36678d37ad27` is unchanged and remains
unresolved. Its original cashier PC is unavailable. Do not claim complete sync,
adopt the later web closing as authoritative, reset checkpoints or bypass graph
validation. The tracker records exact approval hashes, the safely aborted first
attempt, corrected raw-trigger-byte tests, readback and local verification limits.
No production promotion, installer publication or Membership work was performed.

3 November acceptance update: owner authorizes beta integration after checks and
separately approved the exact STREAM46 migration SHA256
54A39A26FEDDE4E3CCD6E1DDAA03F4B604742CFEDD56BB70B1A70465C8BC4E91
on ROSEGILL pos qhrufhtbeguxydenzfey after final checks. No other live migration,
hosting flag, production promotion or installer release is included. The Worker
uses bounded binary buffering and awaits EOF before HTTP success, preserving
privacy and complete-body validation without JSON parsing. Immediate native
passthrough failed a delayed-extra-byte case and must not be reinstated merely
for speed. Local workerd CPU means do not prove hosted per-request acceptance;
physical-disconnect behavior remains separately unverified.

3 November RESUME45 / STREAM46: owner approved preparation and isolated tests
only for durable history recovery and a protected byte-bounded history-download
protocol. Save each applied page and its opaque cursor in one local transaction;
retain the original Change Tracking baseline and advance it only after the full
snapshot succeeds. Preserve pending edits and terminal/backend/branch scope.
The protected RPC must retain existing visibility and privacy, never omit a
large record, and fall back only to the existing guarded/redacted path when the
capability is unavailable. These approvals authorize no live migration, repair,
deployment, production promotion or installer publication. Actual installed SQL
transactions, hosted wire behavior and CPU budget remain separate verification.

HOST44 performance decision: bound only audit-history bootstrap at the RPC
request before SQL generates rows and cursor; never truncate returned pages or
advance SQL Change Tracking before the complete snapshot applies. ROSEGILL pos
qhrufhtbeguxydenzfey live metadata was read-only verified with minimum10 and
matching completion threshold. Current and1.4.79 clients follow opaque cursors.
Other operator databases with minimum100 remain lossless but their10-row/CPU
bound is not certified. No change to visibility, grants, retention or records.

Permanent owner rule3November: integrate each approved, reviewed fix promptly
into beta after exact-head CI/regressions; do not accumulate finished PRs until
they become stale. Preserve only scoped feature changes and required reviewed
dependencies. Verify merged/deployed beta workflows, maintain production PR
readiness and promote after beta acceptance plus specific production approval.
Existing database, billing and installer approvals remain separate. AGENTS.md
contains the controlling session rule; unfinished tasks must remain tracked.

3November HOST42 approval covers CPU preparation and isolated tests only.
Keep pure redaction for arbitrary/shared callers. An owned parsed-JSON response
optimization must preserve exact privacy, fields/order, rows/cursors and guards;
do not skip history, reset checkpoints or widen audit/branch access. Local
synthetic speedups never establish Cloudflare Free10ms success. No deployment,
database/billing changes or production promotion is included in this approval.

DEV-41: development Electron owns its native vault/renderer override, but not
the external Vite server. Saving cloud credentials must not start a packaged
dist-desktop server while DEV_URL is active. Preserve real packaged restart,
failure recovery and credential activation; external SSR hosting environment
remains developer-managed. Owner approved the focused correction and365/366
beta integration on3November. No production, database or installer approval.

3 November DEV-38: owner approved a narrow local module-loading correction.
Vite development SSR does not wrap the local CommonJS shift protocol, although
Vitest and production builds handle it. Keep the canonical Electron wire module
unchanged; an exact-file serve-only export transform supports the dev evaluator.
Real Vite failure/fix and signed-message byte parity tests are required. This is
not authorization to relax signature checks or modify database data. READ-35
subsequently merged into beta3dbc0f4d with all final checks passing; production
acceptance is still separate.

REG-39 approved decision: native request proofs must use Windows Main's existing
sealed proof when renderer and Main token/platform/branch/mode match; stale
renderer proof is not a reason to re-register a valid terminal. Reject changed
identity or unreadable native storage, preserve mobile/legacy behavior, and keep
backend verification mandatory. Actual local roster changed401→200 without any
registration or database rewrite. Proof values must never enter diagnostics.
3 November HOST-40: beta sync/adoption/enrollment can still exceed Workers Free
CPU budget. Confirmed11:58:26 sync event:503/exceededCpu/12ms. This blocks scoped
history bootstrap and causes repeated ECHANGEGAP; it is not evidence to reset
checkpoints or rebuild the database. Further shared-entry optimization requires
separate preparation approval; production acceptance remains incomplete.

3 November HOST-40: confirmed beta Worker sync503 is CPU exhaustion, not grounds
for SQL repair. Matching11:58:26.967Brunei event reports exceededCpu/12ms; failed
scoped history snapshot preserves its old CT checkpoint, so ECHANGEGAP repeats.
Owner keeps Workers Free and approved five-runtime-file direct native API entry
preparation/isolated tests only. Reuse unchanged guarded sync/adoption/enrollment
handlers with exact CF-only dispatch; retain nonCF framework context, named
operation routing, per-route CORS and all authority/signature checks. Do not
reset checkpoints/queues, change audit visibility or weaken guards. Source/build
verification is not deployment or hosted CPU acceptance. DEV-38 and REG-39 are
tracked separately in PR365/366; native proof correction restores staff roster
without registration rewrite. Production354 and historical359 remain pending;
Membership/dependencies remain on hold.

Latest beta is 575092c7 after verified merge #363; merged and reviewed trees match
and all beta-push checks passed. Six approved cloud upgrades are installed;
production #354 is updated but not yet accepted. The new Management closing-graph
read has two confirmed compatibility defects (HTTP replica-read recognition and
SQL admission using the write validator). Existing management pull/bootstrap/
counts use a separate read validator; do not confuse its purpose with write
authorization or broadly allow NULL-location devices. The owner approved a
bounded additive correction and isolated tests; source preparation now passes
allowed/denied and raw Windows/Unix newline cases. The owner then approved the
exact live migration and beta integration. READ-35 is installed as
20261103025854; readback proves only the graph admission call changed, with all
three routine attributes and both validator bodies unchanged. Beta PR364 awaits
final integration checks; production acceptance remains separate. Preserve installed migration history and
normal terminal branch locking. See READ-35 in the tracker.

Live schema evidence: public.app_users.role is enum public.app_role, not text.
Keep explicit role::text at existing text-helper boundaries; do not change role
or grant rules to solve type resolution. The captured-schema six-upgrade test
caught this before any live DDL. The owner renewed approval for the two
corrected hashes; all six current pinned upgrades are now applied to POS
qhrufhtbeguxydenzfey. Live readback matches 70 isolated routine-body hashes and
preserves all 48 existing routine authority attributes. New metadata tables
remain empty; no actual key enrollment, historical repair or local SQL upgrade
was performed. The missing guarded raw-write RPC now exists; retain remaining
management-scope, financial-policy, installed-device and hosted-CPU acceptance.

3 November hosting decision: keep Cloudflare Workers **Free**; no billing or
CPU-limit change is authorized. The owner approved a separate five-runtime-file
login loading correction and isolated tests. Only exact public cashier-login
POST requests with Cloudflare runtime metadata may bypass UI-router loading;
other runtimes retain framework request scope and address-throttle behavior.
Existing PIN/account/address protections, terminal/branch permissions, sessions,
audit, CORS and security headers remain mandatory. Source/build measurements
are not hosted Free-budget acceptance or deployment approval. Keep production
PR #354 prepared separately from beta integration and exact live schema gates.

The owner subsequently requests merging verified PR #363 into beta and promoting
the completed work through production PR #354 after stability checks. This is
conditional release intent for the current work, not approval for live schema
changes or an assertion that unresolved acceptance gates have passed. Current
source CI passes, but existing relay summary writes need a new missing database
RPC; preserve atomic author admission rather than falling back to unguarded REST.

Signed closing handover decision: the person starting closing and the person
counting may differ. Preserve each verified author through offline storage,
restart, retries and later uploads by another cashier. A separate domain-bound
start proof accompanies only the ORIGINAL intent, with exact immutable receipt
association; later RECOUNT/VARIANCE must not carry it. Existing start and count
permissions remain distinct and current permissions govern new writes. Never
manufacture proof for unsigned historical starts, retag earlier actors or drop
pending work. Preparation and isolated tests were approved; live migration,
enrollment, legacy retirement and publication remain separate approvals.

Latest 2 November checkpoint: pending dependency PRs #343–#347 and prepared
lifecycle source #357 are confirmed merged through beta PR #362, merge
41463049; reviewed and merged trees match. Source metadata is 1.4.81; no
installer publication, main promotion or live lifecycle migration followed.
The owner approved separate SHIFT-34/35 correction preparation and isolated
tests for native recount parity/truthful replay and pending-aware web-to-PC
shift adoption. Preserve current drawer, original facts, branch/actor authority,
all pending journal/CT edits and other tables; no live PC/cloud changes.
For the historic STR1 shift the owner reconfirmed one effective closing using
the original 31 October cashier facts; retain the later web action as audit
history. #359's superseded replay remains HOLD pending a new exact plan.

The owner further clarifies that later authorized administrator corrections on
web **or terminal** must be retained and synchronized to the other side, including
when a powered-off terminal restarts/reconnects. One effective closing retains
its audit history. The historical original-cashier selection does not override
future accepted administrator changes. Protect pending offline work, reject
stale reopen/closing overwrite and surface conflicts without using independent
client counters/timestamps as proof of correction authority.

The owner subsequently approved SHIFT-36 protocol preparation and isolated tests:
an atomic complete closing-graph read, separately stored accepted cloud baseline,
pre-write causal checks for queued corrections, and original-count retry proof.
This is source/isolated-test authorization only; exact live project/local schema
application, historical repair and release remain separate. Preserve legacy
first closures, real exact replay, offline pending work, configured shift modes,
cashier permissions and immutable history; do not guess a baseline for old work.

Later the owner explicitly approved AUTH-37 **author-bound security preparation
and isolated tests**: separate Main-only keys per actual author/terminal/project,
automatic enrollment after that same person's verified online login, current
permission checks before new uploads, pending review on revocation, and no-write
acknowledgement of already accepted history. Offline sign-in/sales remain usable;
protected uploads may wait for same-author enrollment. Never cache plaintext
PIN/password or substitute a terminal manager's claim for the author's identity.
Do not repurpose existing approval, session or iOS keys. Real enrollment, live
schema changes, deployment and unsigned legacy retirement remain separate.

Earlier update, 2 November 2026: the owner approved a narrow server CPU
correction in `sync-download-redaction.ts` and isolated tests. Production
Cloudflare `/api/v1/pos/sync` failures have outcome `exceededCpu` / HTTP 503;
Supabase's sampled bootstrap RPCs succeeded. This locates the hosting failure,
but does not establish how much CPU each helper consumed. Preserve exact privacy
output, rows, cursors, permissions, settings, shifts and operator configuration.
No live deployment, promotion or data/schema repair follows from that code-only
approval. The owner's later request on 2 November authorizes the reviewed CPU and
native fixes (PR #360/#361) to merge into beta and production preparation if ready.
PR #360 is merged as `cdc7bbed`; PR #361 is merged as `0bc58a16` and final CI passed.
Main promotion, beta installer publication and live repair remain separately
gated. Preserve existing features through scoped PRs and exact combined checks.

Later on 2 November, the owner explicitly includes pending dependency/chore PRs
#343–#347 and prepared lifecycle source PR #357 in the beta-first integration,
and selects Retail **1.4.81** for production metadata (REL-31). This supersedes
the earlier source exclusions for those PRs, after fresh combined validation.
Keep original PR ancestry and all existing features. Source integration grants
no authority to apply the lifecycle SQL live. Historical recovery #359 remains
HOLD; production readiness and exact promotion remain separately reviewable.
Preparing source 1.4.81 changes the next computed beta to 1.4.82-beta.1; it does
not authorize publishing installers. Membership and its dependencies stay on hold.

The separate historical STR1 recovery in draft PR #359 is **HOLD**: its old
cloud-OPEN premise was superseded by the owner's deliberate web closure.
Complete private PC/cloud evidence now exists. The owner selects the original
cashier facts as authoritative while preserving the web history. A new exact
reconciliation plan and approval are required; never stage the old eight-key
replay. Preserve all unfinished tasks; Membership remains on hold. The owner
reconfirms that the existing multiple-shifts setting must control a shared
one-shift-per-till policy versus permitted multiple shifts. Do not invent a new
mode or change that setting's enforcement in this CPU-only batch.

The owner's latest inventory UI refinement (DEC-25) combines adjacent Products
and Categories metrics into one compact card, hides loaded zero inventory
indicators, and requires responsive cards to contain large numbers. Retain
scope, visibility permissions, calculations and real loading/empty states;
The later DEC-26 explicitly extends zero-card hiding to financial/count cards on
Live Dashboard and Live Business Board; keep All Shops zero-valued cards.
Never hide meaningful negative balances or treat incomplete data as loaded zero.
Expand table is phone-only; Columns belongs beside its table/section heading.
DEC-27 further asks for small-screen summary cards to swipe sideways in a manual
loop, last card back to first, with no visible scrollbar. Keep desktop layout,
visibility grants and loaded data; do not interpret infinity as endless database
fetches or introduce automatic movement.
The owner's controlling correction DEC-29 excludes graphs, charts and their
containing cards from the new loop. Apply it only to non-chart summary,
inventory, financial and shop card groups; retain existing chart behavior.
DEC-30 extends the same behavior to Windows/desktop when available container space
would otherwise make cards wrap. Use responsive fit detection, not a phone-only
platform check; keep the ordinary layout when all cards fit on one row.

On30October the owner reconfirmed loaded-zero summary visibility and requested
smooth appearance/reflow when a card gains data (UI-15). Animate presentation
only; do not fetch again or reset operational state to animate. Preserve real
loading/errors, meaningful negative balances, permission-hidden reflow and
reduced-motion accessibility. The owner explicitly reconfirmed that All Shops
continues showing every shop even when its totals are zero. Preserve required
operational actions and chart behavior; a zero summary is not a reason to hide
the controls needed to create the first transaction.

Read [../AGENTS.md](../AGENTS.md) and [TASK_TRACKER.md](TASK_TRACKER.md) first.
The tracker records defects, unfinished work, verification and approvals.
Technical detail remains in the existing references linked below.

1November: the owner confirms terminal registration works in the latest published
beta1.4.81-beta.2; no further terminal change is requested. Shift synchronization
is the priority. Actual production cloud rows for the STR1/Gardong PC retain both
31October and1November shifts OPEN, with no uploaded closing counts/events.
Source/isolated-worker reproduction confirms that protected Windows closing used
only Change Tracking, while opening used the durable journal; an earlier history
gap can therefore upload a new opening while leaving the previous closure local.
The same structural defect exists in production1.4.79 and the published beta.

SHIFT-28 correction is implemented and isolated regressions passed: journal
protected final closing operations
atomically under their existing Main authorization/calculations. The owner also
explicitly approved reader/worker capture of the complete current closing graph
before upload, so an offline recount cannot leave its count records behind.
Preserve cloud v2 acknowledgement, source attribution, handover permissions and
default checkout/renderer restrictions. Membership stays on hold. No live schema,
grant or business-row change follows from this code approval.

Existing stuck closures require their exact saved PC records and separate repair
evidence/approval; never infer counts/time, auto-close cloud rows, hide history,
reset checkpoints or clear queues. Use the existing registered production profile
for any approved recovery; a separate beta installation is not that profile.
The earlier broad history-recovery investigation remains deferred.

The owner selected original saved-closing recovery first on 1 November. Preserve
its actual closing timestamp as well as counts/IDs; a cloud activity report is
supporting evidence, not a substitute for the complete saved local graph. The
closed-shift count correction currently does not edit time or close an OPEN row.
Any administrator-only fallback for one selected unresolved shift requires a
separate audited workflow; do not remove the existing closed-only recount guard
or change ordinary manager/cashier closing permissions to implement it. The
primary current-shift card is singular; complete history must offer clear
status/filter/identity controls without changing checkout's selected shift.

Source correction PR #353 is now merged into beta as b31c74e4 after exact-head
checks and Codex code review. That does not update an installed production
Electron Main process or recover its existing queue. Production preparation is
separate draft PR #354; main merge can automatically initiate stable publication,
so the owner's approval of that exact promotion remains mandatory.

SHIFT-31 history visibility is subsequently merged as beta423950b4 / PR #355;
its merge tree equals the reviewed source. SHIFT-33 status-only PR #356 is now
merged as betaead66f30, with the reviewed tree preserved. SHIFT-32 draft guard
PR #357 remains preparation only. A native journal count must never be
presented as proof that all Change Tracking history reached cloud. Durable
browser counts include backed-off work; status reads must neither create storage
nor modify queues/retries. Current error/unknown state and newer subscription
events take precedence over delayed diagnostic reads.

The 1 November read-only evidence found the original 31 October closing saved
locally with its exact timestamp and matching reconciliation while cloud was
OPEN. On 2 November, complete capture confirmed those original PC facts, but
cloud was CLOSED after a later deliberate web correction with different children.
The owner confirmed that web action. Stable 1.4.79's CT-only closing and expired
earlier history checkpoint establish a blocking path; normal pull also waits for
successful history recovery, whose hosted snapshot requests can fail with 503.
The complete original delivery/acknowledgement sequence remains unverified.
Recovery must preserve the original
graph/time/profile, verify its full facts, obtain exact repair approval, and
verify central parent/children afterwards. A notification, generic ok response,
opening acknowledgement or zero journal is insufficient proof. No original
closing is to be fabricated or changed into today's closing.

31October SQL-08 verification: a new native build must receive a compatible,
server-verified terminal descriptor before adopting local POS authority. An older
backend without that descriptor is an upgrade requirement, not a reason to trust
renderer identity or widen permissions. Temporary verification failures remain
distinct from genuine denials. The owner separately approved changing only this
development profile to the HTTPS beta backend; do not switch other devices or
production configuration automatically. HTTP local transport is not an exception
to the synchronization HTTPS requirement.

Electron's legacy device HMAC key is origin-local. Preserve the existing native
renderer origin/session during development and test upgrades; restoring a sealed
activation alone does not restore a missing renderer key at another origin.
On this PC, normal sign-in at the existing native origin43117 verified the proof
and saved it in the sealed activation; STR1 binding stayed unchanged. Never copy
a central claim proof, reset a claim or unpair a terminal to bypass a mismatch.
Local Settings/Approvals now load; separate Change Tracking/bootstrap503 warnings
remain unfinished in SQL-09. This is not full installed-device or sync verification.

31October SQL-09/11 follow-up: automatic diagnostics identify a non-JSON503 while
downloading change_history during expired-history recovery. One-page100-row reads
succeeded; this does not prove the entire recovery completed or identify the
upstream503 cause. The owner requested a narrow download reliability/performance
fix and beta release preparation. Preserve all records and cursor/checkpoint
integrity; do not skip history, force a new baseline or clear pending work.
Audit-history branch/GLOBAL access-rule corrections remain explicitly PENDING.
The new request does not reactivate those policy changes. Any prepared database
read optimization still requires separate exact-project approval before live use.
The owner subsequently approved SQL-11's exact UUID history-read optimization;
unchanged source89388522…DA3C1FE was applied to ROSEGILL pos with live history
20261031110429. Post-apply definition matches only the reviewed CASE-tail delta;
all function metadata and service-only grants are unchanged. This does not resolve
the held audit-scope/GLOBAL policy or certify full affected-PC recovery.

Latest30October decisions: SHIFT-14 correction code/isolated tests are approved;
the exact shift-sync migration was subsequently approved and applied at23:59:38
Brunei (livehistory20261030155938). Future live changes still need separate
exact-project approval. Never treat
a client/local closure notification or aggregate applied count as proof that the
central shift closed. Same-branch, same-shift authoritative acknowledgement and
idempotent replay are required; no existing shift/count repair is authorized.
See [prepared correction review](database/shift-closure-sync-review.md).

31October follow-up: the owner explicitly approved the corrective version2
shift-proof helper. The unchanged reviewed20261030164829 source was applied to
the exact ROSEGILL pos target; live history20261030234442 confirms it. Pre/post
checks retain service-only SECURITY INVOKER access and exact closing/branch
facts. Live read-only validation returns cloud revision4/requested revision9;
no business rows were rewritten. Installed-terminal acceptance remains separate.
The owner also approved shared-popup reconnect correction plus isolated browser
tests, and notification acknowledgement correction preparation/isolated tests
only. No live notification migration approval is inferred.

The owner also approved compact Low/Negative stock alerts with clickable numbers
and a review→existing stock-count workflow. Physical counts begin blank, require
explicit review (0 when actually counted), permission and audited posting. Never
silently zero live stock. Numeric current-branch Stock column searches explicitly
include both Active and Archive; clear UI scope must distinguish this from the
ordinary selected-view filter. Preserve branch/cluster boundaries and global SKU.

Manage locations keeps All Shops/Live Dashboard buttons. Catalogue and quantity
scope are distinct: same-cluster products, per-location quantities, permitted
same-cluster availability and authorized management views. A saved privateStock
preference currently has no independent runtime consumer; explanatory text must
not claim that switch alone enforces privacy. Do not silently invent a new rule.

## Native slow-network scope — 2 November 2026

NET-02A/B approval permits bounded/coalesced telemetry and correct timeout
classification through CloudClient.request response-body reads, in the two named
runtime modules and focused tests. Preserve trading, identity, authorization,
queues, operator configuration and Membership dependencies. No pool/database
changes or deployment follows from this approval. The request-only fix leaves
health/readiness semantics unchanged; cancellation propagation, obsolete
catalogue work and sync-pass budgeting remain separately scoped pending work.

Supabase service pools and terminal sessions are different resources. Native
paths use HTTPS APIs; their local Microsoft SQL Server pool is separate from
PostgreSQL. Evaluate active/idle transactions, waits and measured request load
before proposing pool changes; do not tune connections to equal terminal count.
Critical writes must await authoritative storage acknowledgement and preserve
stable retry identity. Making a CPU-bound helper async does not move its work
off the event loop or establish successful persistence.

The separate CPU fix remains draft PR #360; original STR1 recovery remains HOLD
in draft PR #359 after the later deliberate web closure. Original cashier facts
are selected, but a new exact reconciliation design and execution approval must
preserve the web history. Never stage the superseded metadata replay.

## Historical scope of the initial batches

The owner approved **documentation-only Batch 0** on 2026-10-27: preserve existing
rules, record branch locking and all pending work, and keep Membership on hold.
No application/test code, migration, database record, permission or operator
configuration change is authorized by that batch. Later correction batches need
separate review/approval. Publication and production promotion retain AGENTS.md's
separate approval gates.

On **2026-10-27** the owner separately approved **Batch 1**: check Electron and
mobile activation for Operations/normal and Management terminals; fix trusted
branch locking; preserve cashier checkout and unrelated functionality; use agents
and the beta-first workflow; keep Membership on hold. AUTH-09 investigation and
the narrow AUTH-01/02 identity/branch enforcement corrections and their necessary
tests are now authorized. No live database mutation, unrelated workflow redesign,
installer publication or production promotion is approved by that instruction.
Record required shared-boundary changes and remaining later-batch risks explicitly.

On 2026-10-27 the owner additionally approved **report-only corrections** (DEC-32):
align authorized sales/sponsorship scope and refunded-bill totals and explain
before/after receipt adjustments and sponsorship values. Preserve checkout,
receipts, stock and stored records; use a separate recoverable commit. This does
not authorize forcing totals to a manually expected amount or rewriting history.

The owner subsequently confirmed that a proposed missed-bill entry is for a
historical sale already paid and handed over, with a mandatory choice about
whether its stock was already corrected (DEC-34). The owner explicitly requested
design review before implementation (DEC-35). Keep that proposal separate from
ordinary checkout and report display; no new financial write is authorized yet.
The manual expected total may include unentered bills; the owner will compare
the originals (DEC-37). Do not treat a suspected omission as an existing record
that may be invented, overwritten or silently reattributed.

On 2026-10-29 the owner approved UI-only Archive clarification (DEC-38): display
the archived-product count separately from active-stock metrics, identify the
current Active/Archived view and disclose filters limiting it. Preserve product
status, branch/cluster catalogue visibility, stock and valuation calculations.
This is not approval to automatically archive every zero-stock branch row.

## Archive ownership clarification (2026-10-29)

DEC-41..43 require ROSEGILL only for POS checks and explicit identification and
approval before any database edit. Chrome independently verified project pos
(`qhrufhtbeguxydenzfey`) in rosegill0011@gmail.com's Org
(`bjxgimekljzlnwejuawj`). The owner confirmed the 592 hidden archived products
belong to STR1 / 361 Degree Sports (`a611a328-2217-4d77-944a-5f6a637d123b`).
Prepare the [ownership repair review](database/archive-ownership-repair-review.md);
do not apply a database update without separate approval and trigger/sync checks.
Private stock restricts quantities; it must not hide products belonging to the
same configured cluster. Preserve other clusters' isolation and normal-terminal
branch restrictions. Confirmation of provenance is not permission to merge
catalogues, change stock/archive flags or bypass authorization.
Actual STR1 location dialog confirms cluster **361 DEGREE SPORTS**, with both
Private catalogue and Private stock enabled. Source audit INV-10 found stock
privacy is not yet enforced consistently; do not describe the switches as proof
of protected reads. DEC-45 confirms authorized management keeps stock access only
within its granted branch scope; normal terminals expose their own quantities
even when a management-role user signs in. Device type alone grants no scope.
Keep redacted display/read projections separate from authoritative
stock maps used for company-wide lifecycle and checkout mutation validation.
DEC-47 further narrows Inventory Other Sources to active, authorized locations
with positive stock in the selected branch's own cluster. Exclude zero/negative
stock and other clusters even for a product available through a completed
transfer; this does not narrow authorized management's separate All Shops cards.

## Membership: ON HOLD

DEC-57 approved Add missed bill implementation (supersedes FIN-13 design-only
status). Administrator-only historical, already-paid entry uses a separate atomic
online service and requires an explicit stock-handling choice. Record original
sale/payment time and cashier; keep operational shift IDs NULL and original shift
as audit metadata, preserving current drawer and issued shift snapshots. No
provider charge/drawer pulse/auto print. Web/mobile/Electron use hosted online
transport; offline historical creation is deferred. Migration application is
separately approved, never inferred from code approval. See
[implementation/migration review](database/add-missed-bill-review.md).

DEC-52 selected-branch Inventory classification: Active means quantity>0, Archive
means quantity<=0 with explicit negative warning. It is a read-only catalogue
view, not a change to global product archived flags or another branch's status.
Footer, cost review and Inventory export choices follow the same branch view.
Existing manual shared-status actions are explicitly labeled global/shared.

Ownership sync durability candidate DEC-51 preserves established product owners
on newer NULL/blank-owner uploads (cloud conflict update and local renderer
upsert). Explicit nonblank assignment, new inserts and version/stock rules remain
unchanged. Migration20261029064933 is locally tested, not yet applied; do not claim
live protection until owner approves and the routine is deployed. Real installed
Electron/mobile catalogue refresh remains unverified despite fixture pagination.

Latest DEC-48 overrides the earlier own-stock-only display assumption: normal
terminals may view positive available stock from other active locations in their
registered branch's cluster. This is read-only stock availability, not permission
to switch the operating branch or write another branch's stock/sales. SKU numbers
remain globally allocated across clusters; catalogue data remains cluster-scoped.

Do not redesign, activate or modify Membership. Preserve existing functionality
and data. Only a confirmed critical shared dependency, with the owner's explicit
approval before the Membership change, permits an exception. Earlier membership
tier/email enhancement and consolidation requests remain deferred in HOLD-01.

## Source identity and evidence baseline

| Item | Recorded baseline; re-check every session |
| --- | --- |
| Development checkout | `D:/Retail POS/retail-pos-main/retail-pos-main/work/security-review-fixes-beta` |
| Branch / source checkpoint | `codex/shift-variance-colors` / report-only commit `eb970d1b21e7d7e5def4ad5d305cc523882f8414` after separate UI checkpoint `c514762d`; re-check HEAD for later approved Archive UI work |
| Source package version at that checkpoint | `1.4.80`; not an assertion of the latest published installer version |
| Existing review | [PR #341](https://github.com/amirosesingh/retail-pos/pull/341), target `beta`; source/merge/check state must be refreshed before acting |
| Last inspected remote refs | `origin/beta` `e86bf889`; `origin/main` `2f404e6f` (stable 1.4.79). Cached observations, not current remote guarantees. |
| Older primary checkout | `D:/Retail POS/retail-pos-main/retail-pos-main`, commit `3b35eb27`, release 1.4.65; do not overwrite current source with it |
| Other chat-attached checkout | `C:/Users/Asus/.codex/worktrees/security-findings-beta/retail-pos-main`; a separate checkout, not automatically the newest source |

Multiple worktrees and distinct source/release version labels caused confusion.
Verify root, branch, commit, dirty files and actual release channel separately.
These paths identify the reviewed session; they are not permanent machine paths
that future contributors must recreate. Preserve unrelated local work and drafts.

## Approved architecture

### Normal / Operations terminals: controlling owner correction

- Register each normal Electron or mobile POS terminal to one specific branch.
  Users cannot ordinarily switch its branch or access another branch's protected
  sales, inventory, settings, reports, employees or other operational information.
- User permissions determine actions **inside** that branch. Wider manager/admin
  account authority never overrides a normal terminal's registered restriction.
- Verify the restriction in backend APIs/RPCs, RLS/equivalent controls, Main/IPC,
  local SQL/offline operations and caches, as well as navigation and selectors.
  Preserve verified session terminal identity even if request fields are absent.
- Never trust renderer/request branch identity as the terminal's registration.
  DPAPI/Keystore sealing protects storage; it does not authenticate arbitrary
  activation fields supplied by a renderer.
- Reassignment is a distinct authorized administrative operation with safeguards,
  audit attribution and a pending-transaction recovery/drain protocol. No session
  adoption, temporary pairing or activation mirroring may silently reassign it.

### Management and web

- Management terminal classification grants neither a staff role nor action or
  all-branch access. Device admission, account assignment, authorized branch set,
  action grants and selected operating/report view are separate concepts.
- Authorized management devices may select branches or consolidated views only
  within the account/device's allowed scope. Do not bind an authorized management
  device to a stale normal-terminal branch. A NULL assignment is not proof of
  unrestricted access or of a particular multi-branch subset.
- A browser is web management: use normal authenticated account scope; do not
  require native terminal registration or inherit cached native activation.
- The owner's 2026-10-27 clarification specifically includes **existing Electron
  terminal activation and mobile terminal activation, for both Operations and
  Management**. Review temporary registration, pairing, claim, verification,
  session adoption, expiry/revocation and reissue together before correcting
  online authority. Their existence is not proof of a bypass or a reason to
  duplicate/remove them. See AUTH-09 in the tracker.
- Home/consolidated management views use all authorized shops. All Shops shows
  each authorized shop separately; totals have explicit cluster/all-cluster and
  period scope. A normal branch terminal displays its branch only. Selected-store
  views must not reuse another branch's shift, bills, cache or totals.
- A management PC configured for local SQL should retain data from all shops in
  its configured authorized scope, supporting protected offline reads. Operations
  PCs use their own branch locally; other permitted remote views require online
  access. Do not present incomplete replicas as authoritative complete totals.
- Current implementation limitation: the inspected account model principally
  represents one assigned branch or NULL/all, and management replica discovery
  enumerates all stores. An arbitrary authorized subset such as A+B excluding C
  is not demonstrated. AUTH-03/REP-03 must resolve this distinction before claiming
  configured subset isolation; documenting the desired scope does not implement it.

### Warehouses, clusters and stock

- The implemented model represents stores, buildings, central warehouses and
  sub-warehouses as locations (`Store.locationType`, `parentId`). Hierarchy and
  picking exist; an independent per-warehouse ACL is not yet established across
  all paths. Do not invent that feature or equate parenthood with access.
- On a normal terminal warehouse permissions remain subordinate to its registered
  branch. Another branch's protected warehouses/stock require an explicitly
  approved cross-branch workflow.
- Cluster catalogues remain separate unless products are transferred through the
  approved workflow or the owner approves a merge. Broad management visibility
  does not merge catalogues, stock ownership or private data. Intra-cluster moves
  retain ordinary action permissions; inter-cluster moves additionally follow
  configured approver rules. Do not add a blanket higher-authority approval to
  every intra-cluster move.
- Catalogue stock is view-only for current and other locations. Change quantities
  through receiving/purchasing, transfers and authorized stock movements/counts,
  not incidental product-detail edits. Avoid creating starting stock implicitly.
- Purchase cost value, configured Total Unit Cost value and retail value are
  distinct. On-hand valuation uses that branch's quantity and applicable costs/
  prices; do not combine different valuation concepts or rewrite history for UI.
- Negative stock follows the saved operational policy, not a hardcoded universal
  allow/deny. Enforce the authoritative policy online/offline and on retry.
- Missing category/group/subcategory should follow the approved `Default` naming
  behavior; ambiguous legacy ownership needs review, not guessed cluster assignment.
- E-commerce visibility/editing is management-owned and setting/permission gated.
  Branch sync must preserve management-owned e-commerce fields/settings. Do not
  indiscriminately copy them to normal terminals or grant cost visibility to cashiers.

### Storage, synchronization and configuration

- Electron uses **Microsoft SQL Server**, not SQLite, for local business storage.
  Web/Android/iOS operational data are online-only; offline phone token generation
  is not offline billing.
- Try configured local SQL during Electron startup; use the canonical connection/
  readiness state. The owner approved automatic online fallback when local SQL
  becomes unavailable. Preserve pending/uncertain local transactions and stable
  identities; a business denial is not a connection failure or fallback permission.
- Shared physical storage grants no shared access. Preserve original business,
  branch, warehouse, terminal and user context where applicable. Retries,
  reconnects, replication and reassignment must not relabel old transactions.
- Use transactional sale/payment/stock writes, dependency-aware sync and durable
  retry identities. Receiving a new catalogue must not block checkout or replace
  pending financial/stock work. Avoid a second competing synchronization engine.
- Cache by database/session/user/permissions/branch/period as appropriate. Reuse
  loaded data, invalidate matching changes, coalesce concurrent reads and avoid
  needless whole-page refreshes. Do not promise row-only reads where the actual
  report implementation reconciles an authoritative range.
- `supabaseConfig()` remains the single runtime resolver. Native operator values
  are sealed and supplied through Settings; hosting supplies web values. Never
  restore generated clients that bypass this configuration or disclose secrets.
- The connection named **beta has used the same real POS database as the preview**.
  A name or a beta website is not an isolated test environment. Use disposable
  fixtures for financial, inventory, security and destructive tests.
- Existing Postgres upgrades use reviewed incremental migrations, not replaying
  the full schema against production. Local SQL uses its controlled/generated
  update process. Record actual database migration state separately from code.

### Permissions, settings and approval credentials

- Copy appropriate role defaults when creating/changing a role; preserve explicit
  user additions/denials on ordinary account edits. Do not grant rights to resolve
  frontend/backend mismatches. A page flag, action grant, approver eligibility,
  financial limit and device admission flag are distinct controls.
- **Staff management is delegatable** through the saved `can_manage_staff` grant.
  The owner's later correction supersedes the temporary admin-only suggestion.
  Existing global staff administration is not silently narrowed or widened.
- Management computer and management mobile/tablet sign-in switches belong at
  the bottom of **Edit account**. Earlier requests placing them in Edit permissions
  were superseded. Page/action/element controls belong in Edit permissions;
  selected approvers and their limits belong in Approver rules.
- Settings need explicit Save, authoritative acknowledgement, correct reload,
  locks, path ownership and scope-specific cache invalidation. Live previews must
  not auto-save. Shared sections inherit Global → Cluster → Branch or Global →
  Cluster → Terminal according to section ownership. PRIVATE owner preferences
  use a separate path; they are not a generic SettingsFrame override tier.
  Separate company/warehouse tiers are not proven implemented features.
- Personal themes/display preferences are private. Store/system timezone and
  saved currency govern business dates, date filters, receipts and reports, not
  the remote viewer's timezone. The owner reversed the earlier viewer-local idea.
- PINs and per-user soft tokens authorize only eligible users/actions/branches
  within limits, offline-policy validity and replay controls. Preserve approval
  attribution. A delayed/unavailable verifier response must not say incorrect PIN.
- Offline selected-approver verification on the same PC is allowed only when
  offline approvals are enabled. Offline phone-generated tokens require a valid
  enrolled Windows verifier and accurate clocks; do not promise immediate offline
  revocation discovery or global single-use coordination across disconnected PCs.
- Successful token use records who approved and notifies the verified owner and
  administrator through notification rules after synchronization as applicable.
  Device-level token setup must not be exposed indiscriminately on branch tills.

### Sponsorship, booking, receipts, reporting and notifications

- Sponsorship records recipient, time, reference, discount, approval and handover;
  prints a receipt and deducts stock once. Numbering is configurable with other
  documents. The daily-sales inclusion policy is explicit; stock value is not
  customer cash. Hide zero sponsorship rows.
- The latest sponsorship decision allows configured administrator/direct-issuer
  exceptions. Other issuers require selected eligible approval at **any amount**.
  This supersedes the earlier absolute approval-for-everyone wording. Offline
  sponsorship coverage remains unfinished; do not claim the UI establishes it.
- Booking deposit money counts in the drawer/payment totals of the shift that
  actually receives it. Count the full merchandise sale once at collection;
  never count the old deposit as newly received cash. This is approved but not yet
  implemented consistently. Do not guess historical payment/shift allocations.
- Fully paid booking collection should not ask for payment again. An outstanding
  balance uses the ordinary payment-method/customer-display flow. Atomic payment,
  sale, stock and receipt linkage/retry recovery are unfinished work.
- Collected legacy bookings without a provable sale link require **Needs review**.
  Never automatically charge, issue a second sale or deduct stock to repair them.
- Booking/racket receipt and tag controls stay in **Booking Rules & Services**;
  sales receipt printing is separate. A customer slip and a separate racket tag
  are intentional outputs, not evidence of two barcodes on one receipt.
- Receipt preview reflects paper size/margins and printable layout. Preserve
  business/cluster visibility/order, per-section content, font family/font/custom
  size, extra sections, QR/barcodes and configured numbering. Per-bill print-off
  must not suppress an otherwise required cash-drawer pulse.
- Explain subtotal, item/bill discounts, net sales, applicable tax, rounding and
  final collected total in order. Hide zero tax/sponsorship breakdown rows. Report
  scope, sale-period versus shift-period semantics and cost estimates explicitly.
- Later owner correction (2026-10-27, DEC-23): remove **all added sales-breakdown
  panels** from Home, Selling, All Shops, Reports and other pages where added.
  Preserve normal totals, receipt details and financial calculations. This
  supersedes the presentation-panel request above, not the accounting rules.
- DEC-24 clarifies that financial breakdown belongs in compact hover/click
  information icons for Revenue, Gross Profit and related totals, including the
  Business Board. Explain existing amounts/deductions and resulting values with
  small keyboard/touch-accessible icons; avoid extra network/item-history reads
  or revealing cost details without the existing permission.
- One notification rules table includes WhatsApp, selected users/roles and routes;
  remove duplicate controls only after proving their responsibilities are covered.
  New events must not replay old toasts; retain unseen items in the user's queue.
  **Clear hides for the current user only**; retain immutable events/delivery audit.
- Native software update availability/install is global, including signed-out and
  cashier users. Show the small circular progress indicator on login or beside
  profile/bell as applicable only while an update is available/in progress/requires
  action. No unnecessary percentage label; no completed-update icon left behind.
- Keep branding consistent with the configured company/Retail identity; preserve
  existing login, printer and hardware behavior while improving the UI. Compact,
  readable mobile forms/search/buttons and reflow of hidden cards are required.
- The owner's latest refinement is one clear management home per setting/field
  responsibility, removing genuinely duplicate editors only after checking saved
  data and consumers. Preserve distinct scopes and purpose (permissions versus
  approvers; sales versus booking receipts), necessary fields and existing behavior.
- Give one concise status update when a task starts, enters verification or
  completes, identifying completed/working/pending work. Do not repeatedly report
  unchanged status or call an unverified draft complete.

## What is actually verified versus unfinished

- Batch 1 source commit `608398c6` retains verified session terminal identity,
  validates native activation adoption and protects sealed configuration. Hosted
  and installed-Main isolated regressions pass, including legitimate cashier
  grants. This does not close alternate direct database/RPC authority or establish
  native-versus-web attestation; TASK_TRACKER.md records the residual scope.
- Approved tooltip and inventory-card UI refinements use existing data/formulas
  and permissions. The DEC-25 full candidate passed 544 files / 3,354 tests and
  desktop/phone/tablet inventory card containment checks. DEC-26's live zero cards
  and table controls passed separate render, allowed/denied visibility, desktop
  heading and phone expanded-dialog checks. Adaptive non-chart loops passed actual
  narrow-Windows/390px phone wraparound and 2200px fitting-row checks; graph
  behavior is unchanged. There is no global UI/device verification guarantee.
- The 2026-10-27 read-only audit inventoried 123 route source files, including 20
  API and 45 settings files, and a 70-table synchronization registry. Existing
  tests were inspected; no new automated suite or formal Codex Security scan ran
  as part of that read-only pass. Browser observations do not certify native apps.
- The session's prior checkpoint reported 531 test files / 3,266 tests, then focused
  compatibility (29) and reconciliation/guard (27) checks, TypeScript, lint and web
  build. Those are historical execution reports, not a fresh full run on all later
  or untracked files. Re-run appropriate checks after approved implementation.
- Source-confirmed gaps include lost terminal proof, untrusted native activation
  adoption, account/management scope mismatch, legacy booking RPC scope, settings
  patch ownership, permission refresh/normalization, blocked management report IPC,
  and non-atomic booking/payment/deposit accounting. None is fixed by Batch 0.
- Read-only database catalog inspection confirmed deployed `booking_balance_state`,
  `booking_collect` and `store_visible` definitions. Authenticated execution is
  permitted for legacy booking routines; anonymous execution is denied. No
  unauthorized call or business mutation was executed to demonstrate impact.
- The prior session recorded owner approval, successful application and invariant
  checks for four migrations listed in TASK_TRACKER.md. Batch 0 does not reapply
  them or independently recheck live migration history.
- The empty atomic-booking migration and shared-ID helper are unfinished,
  untracked drafts, not a completed/applied upgrade. Preserve them and other
  local scratch work; never stage them with documentation by accident.

## Existing technical references (reuse, do not duplicate)

- [Technical master](POS-MASTER-DOCUMENTATION.md): detailed legacy architecture;
  flagged historical portions require revision-specific interpretation.
- [Platform capabilities](PLATFORM-PARITY.md),
  [management activation](management-device-onboarding.md),
  [management replication](management-terminal-replication.md).
- [Sync architecture](audit/system-sync-architecture.md),
  [table scopes](audit/table-scope-classification.md),
  [generated sync coverage](audit/sync-coverage.md),
  [conflict rules](audit/conflict-rules.md). Generated reports retain their generators.
- [Database upgrades](database-upgrade.md),
  [existing Postgres deployment precautions](../supabase/sql/README.md).
- [Native approval credentials](native-approval-tokens.md),
  [token notifications](soft-token-approval-notifications.md),
  [settings behavior](settings-health-fixes.md).
- [Feature inventory](audit/feature-inventory.md),
  [historical functionality audit](audit/feature-functionality-audit-2026-10-03.md),
  [verification history](audit/verification-matrix.md),
  [go-live checklist](audit/go-live-checklist.md),
  [browser performance evidence](audit/signed-in-performance-2026-10-24.md).
- [Beta releases](beta-releases.md), [iOS OTA](ios-ota.md),
  [stable revisions](stable-release-revisions.md),
  [PR template](../.github/PULL_REQUEST_TEMPLATE.md).

## 30 October 2026 — login and loading recovery
The owner approved fixing administrator/password and cashier/PIN login, Auth resume, Realtime refresh duplication and confirmed service-delay classification. Preserve real credential lockouts, branch/device binding and user permissions; unavailable verification must not consume incorrect-credential attempts or grant a new session. Scope downstream timeouts to login callers, preserving shared checkout defaults.
The owner explicitly declined the proposed Membership shared-loader correction and repeated: ignore Membership for now. Membership workflows AND bootstrap dependencies remain unchanged, even though the audit recorded that a denied Membership read can block the shared snapshot. Do not silently mark that dependency resolved or remove its reads in a later session.
Catalogue read-policy optimization remains approved for pos qhrufhtbeguxydenzfey but last confirmed helper is absent. Supabase migration-history initialization repeatedly times out. Product/barcode UUID pagination and typed PIN verifier are applied. Recheck exact catalog state before any retry; do not infer application from a source commit or successful isolated test.

## Loading readiness boundary — 30 October 2026
A verified location directory or SQL connection is not a complete POS business snapshot. Initial data readiness must match the current authenticated person, backend mode and branch. Retire superseded reads synchronously on retry/branch changes and recheck deferred state updates; expose recovery on stalled/failed startup rather than showing default/empty data as healthy. Preserve prior matching confirmed data during failed refreshes. These guards do not change Membership dependencies or authorize skipping permission checks.
Live catalogue policy fallback was submitted through SQL editor query 36802140-949a-47b1-bb5a-cccd02f34360, but execution/readback remained unconfirmed. Supersedes earlier "definitely not applied" as a statement of current state: last successful catalog showed absence, later attempt has unknown outcome. Check catalog/pending execution before any retry; do not infer migration history or successful deployment. Database CPU/memory/IO warnings remain a separate operational blocker.

## CPU incident checkpoint — 30 October 2026
The previously approved catalogue read policy is now verified active (18:26/18:27 Brunei), superseding the earlier unknown deployment state. No history entry is inferred. New20261030102943 branch-sync migration is prepared/tested only and requires separate live approval. CPU summary values lack current ten-minute samples; schema-cache PGRST002/57014 is the confirmed direct Data API outage, with expensive PostgREST14.5 timezone metadata work observed. Preserve distinctions between host pressure, SQL query cost, cached metrics and authorization. Owner approved one project restart; browser control was lost before submission, agent has not performed it. Do not duplicate if owner restarts. Membership remains unchanged.

## Owner restart and Authentication-first scope — 30 October 2026
The owner performed the approved restart; PostgreSQL start is verified at 18:48:29 Asia/Brunei. Do not issue another restart under the consumed approval. Authentication is now the first live incident priority; preserve other pending tasks. Auth role/login/expiry, required grants, listening addresses and sampled connection capacity are valid. Internal connection/lookup timeouts persist; do not treat them as wrong passwords, PINs or missing staff permissions. No credential/grant/TLS change was made. Prepared sync migration remains unapplied and Membership dependencies remain unchanged. Current recovery code is independently reviewed and regression-tested, but hosted Auth/Data API recovery and fresh CPU usage are not certified.

## Latest source and deployment boundary — 31 October 2026

PR342's pushed source ec4e3e7e includes reviewed initial report/scoped-settings
readiness and restored-session landing corrections in8b840192. Confirm current
person/session generation, mode and branch/cluster/terminal before declaring
settings ready. Keep confirmed same-scope data during background failure; bounded
loading status does not cancel/restart the underlying read. Retry must preserve a
real trailing change hint and avoid overlapping composite reads. No permission,
formula, operator configuration or Membership dependency changed.

Shift proof v1 was applied with exact approval, but its first fixture omitted the
actual revision trigger. Local and cloud revision clocks are independent: valid
local CLOSEDv8/cloud OPENv4 can become cloud CLOSEDv5. Source correction v2 binds
requested_row_version separately while preserving exact closing facts and branch
checks. All seven actual triggers are now tested. The owner's31October approval
was followed by live v2 application (history20261030234442); see the exact-target
application evidence above and shift-closure-sync-review.md. Do not silently
alter the global revision trigger/business rows. A stale high-version
OPEN upload can also reopen a closed shift on the pre-change baseline; this is a
separate unresolved lifecycle defect requiring a controlled correction plan.

The reconnect retained-content/portal experiment and notification acknowledgement
correction are in newly approved preparation, not the last pushed HEAD. Actual
earlier browser tests found portal escape/modal-lock problems; isolated notification
tests found a foreign-branch event-ID acknowledgement mutation. Preserve both
findings until independently verified corrections are committed. The notification
approval permits preparation/isolated tests only, not live application.
Do not apply the old personal-clear migration unchanged or claim either fixed.
Keep beta merge, live migration, website deployment and installer/OTA publication
as separate states. Membership remains ON HOLD.

## Public PIN response boundary — 31 October 2026

AUTH-12 was approved by the owner's “Check and fix” instruction. Keep typed PIN
diagnostics private through server accounting, then use the shared public response
serializer in every exposed login transport. Unknown/wrong, inactive, unavailable
verifier, lock and private input-validation results must not disclose account
state through body or status, including repeated attempts and aliases. Validate
blank public usernames before lock checks. Public failures use neutral guidance;
actual server lock enforcement/counters, successful permissions and device/branch
checks remain unchanged. Preserve independent offline messages and safe fallback
only for existing infrastructure failures. Never turn a missing verifier into a
wrong-PIN attempt or grant a stale local session after authoritative denial.

## Terminal restore and repair navigation — 31 October2026

TERM-13 confirms native login setup links must reach the existing protected
recovery flow, not authenticated PC token administration. Search/section hints
are presentation only; retain EmergencyPinGate and web's no-native-registration
redirect. Await shared profile hydration before deciding registration/connection
is missing, preserve unreadable stored activation for retry, and subscribe to
configuration changes with stale-result fences. An unavailable staff roster does
not invalidate proven registration. Never overwrite/clear unreadable sealed or
legacy activation, fall through from a failed sealed read to editable plaintext,
or broaden a user's branch scope to make setup/login succeed. Saved registration
details are local evidence, not proof of online authorization. Default bundled
Android/iOS/Electron sources are tested; actual installed-device acceptance and
the optional remote-hosted Android artifact remain distinct verification limits.

NOTIF-22 preparation verified31October: additive20261030234813 checks existing
event ownership at conflict time against verified transaction-local terminal/
branch context before unioning personal acknowledgements. Preserve immutable
content, service-only access, existing global-event handling and legitimate
retries. Canonical/generator parity,23 isolated SQL cases and6 actual two-session
races pass independently. This migration is not applied live; preparation
approval does not authorize application, notification-rule activation or messages.

TERM-13 Admin view retention: preserve chosen sign-in method, visible failure
and in-flight request ownership across existing shell readiness/connection
returns. Keep this presentation state instance-local and credential-free; reset
on verified identity adoption/logout and reject stale request completions.
Do not bypass a startup/branch/device gate to retain the form. Preserve web
password-only access, native PIN default and the explicit blank-password PIN
shortcut. An online registry heartbeat does not establish that a legacy client's
staff-list/login request supplies the required terminal proof. The last published
beta1.4.81-beta.1 is an ancestor of the current source and omits device proof
from roster requests; current source sends the existing saved proof. Test the
updated installed app before attributing that phone's exact failure to one path.

31October delivery clarification: the owner requires targeted commits/diffs to
the existing beta code and preservation of unrelated features, rather than a
particular Git merge method. Never replace the checkout, stage all local files,
or copy older code over current beta. A new reviewed beta PR is authorized after
verification; production promotion and installer/OTA publication remain separate.

Popup recovery preserves same-scope loaded browser presentation only, always
inert while disconnected. Initial/unconfirmed, revoked, permission/configuration
and changed-scope states remain gated. Owned portals must pause document effects
without discarding drafts, complete delayed focus cleanup before restoring
parents/children in order, and keep Retry accessible. Shared Radix focus/layer
runtime identity is required across builds; do not deduplicate blindly to an
older incompatible module or suppress global browser errors. Final isolated
browser/unit evidence is in TASK_TRACKER.md; it does not certify physical devices.

SHIFT-15 deployed-context correction is applied after separate exact-project
approval: ROSEGILL pos live history20261031032545. Validated native aggregate
and batch establish transaction-local branch context after terminal validation,
as the shift ownership guard requires. Preserve it during regeneration/upgrades.
No cashier grant change/data repair was needed. Source-only fixtures can miss
deployed-definition drift; test captured installed definitions as well as fresh
generated installs. Owner confirmation and central readback show the original
31October STR1 OPEN shift uploaded successfully after correction. This does not
certify all queues, live checkout or the separate stale-OPEN acknowledgement gap.

Permanent delivery rule: beta and production PRs must contain only approved
feature/fix diffs and necessary reviewed dependencies, preserving other behavior.
No repository/check-out replacement or blanket staging. Check the latest target
diff, dependent workflow regressions and exact reviewed-head CI before merging;
retain a recoverable baseline/targeted rollback and report unverified behavior.
Merge method alone is not a correctness guarantee. Production promotion still
needs separate explicit owner approval. See AGENTS.md for mandatory enforcement.

SQL-07 is an approved query-only local SQL correction. Keep existing normalized
catalogue ID comparisons explicit about collation when OPENJSON keys meet stored
text, preserving current database semantics and all cluster/privacy/transfer guards.
No schema/data/global-collation/configuration repair or grant change is authorized
or required by it. Actual SQL compile and isolated fixture success do not establish
all Electron readiness/settings/auth gates or real checkout success; tracker
SQL-08 retains the separate settings-read blocker observed after restart.

TRF-15 correction code/isolated tests and its exact ROSEGILL live migration were
separately approved. The reviewed migration was applied on 31 October at 15:47
(Asia/Brunei) as
live history20261031074715; future live changes still require separate approval.
Preserve existing shortage checks and partial/
zero close-without-remainder behavior. Stock picking and linked-request completion
must commit together; retry requires immutable dispatch intent plus current
authorization and must not deduct twice. Native identity/terminal binding comes
only from the verified server session, never renderer labels. Do not set goods
verification fields to attribute request paperwork. Preserve current notification
channels and fresh-event behavior; lost-response delivery remains best effort.
Historical dispatched rows without proof and changed document facts stay review-only.
See database/transfer-dispatch-recovery-review.md for the exact migration and limits.

TRF-16 confirms shared child-ID formatting must not be nested for request and
fulfilment records in the same child table: its replaced UUID suffix can steal
the original row. New fulfilment headers use a full-request-derived,
domain-separated UUID while checkout/draft identities and legacy children remain
preserved. Request approval reconciles central authority, not local/cache absence;
pending local children deny replacement until synchronization. The owner
separately approved the parent guard and one exact historical request-line repair:
applied on 31 October at16:31Brunei, guard history20261031083126 and an append-only
maintenance audit. Existing stock/SKU/prices, child/header states, approval grants
and shortage checks stay preserved. Future live repairs require their own evidence
and exact-project approval; never infer missing original quantities from a child.
Physical-device and fresh-installer limits remain tracked separately.

## FIN62 current continuation — 4 November

Owner reiterated: complete shift totals/refund validation first with agents; update PR391 and prepare PR354; present exact database changes before application. Current published PR391 head d15be0af passed required CI; uncommitted foundations are not covered by that result. Exact-decimal v2 math, cloud snapshot/version lineage and optional authenticated admission are prepared. Local basis persistence passed 14 disposable LocalDB groups, 10 upgrade groups, 21 capture groups and 12 unit tests; TypeScript passed. All metadata remains default-off/preparation-only. Native journal integration, fully offline opening-origin provenance, final regressions and exact final migration manifest remain pending. No new live database writes, main promotion or publication. Booking deposit attribution remains separate; Membership remains on hold.

## 5 November — superseding FIN62 release checkpoint

Main-private runtime assembly, offline opening provenance, saved financial history,
OBSERVE refresh, durable no-op proofs and guarded administrator adapters now exist
in the PR391 continuation. Earlier unassembled/pending notes above describe their
historical revisions. Capability enforcement remains disabled without separately
approved rollout, compatible installed clients and scoped readiness. New metadata
does not activate it automatically. Original accepted history and unresolved
legacy work must remain intact; installing an update alone is not proof that every
historical closing has uploaded.

Eleven owned Main/LocalDB/HTTP/native PostgreSQL scenarios passed, including saved
original closing after later refund, retries/no duplicates, full Change Tracking
progress and exact large scalar decimals. Independent native review passed397
tests across17 suites. Nested payment transport and final-head full CI remain
distinct gates; isolated fixtures are not installed-device/hosted CPU acceptance.

Candidate exact cloud/local artifacts are recorded in
database/shift-financial-upgrade-manifest.json and production-upgrade-bundle.md;
old prototype hashes are superseded. No application or rollout approval exists.
Fresh/reset composition is legacy supabase/schema.sql, then FIN62 cloud90000,
then the separate SHIFT63 sharing migration90100. Base schema alone is not the
complete new protocol. Do not paste guarded migrations into the base schema or
replace the captured live sale writer's promotion checks.

Owner explicitly requires PR391 and PR392 integrated into beta, combined conflict
resolution/regression verification and final production PR354 review before any
production release. PR392 is a separate default-ON Operational Rules sharing
control; local027 is required before its new native installer is used. Preserve
same-PC cashier handover and distinguish sharing from multiple-shifts-per-terminal.
Production promotion, exact database application and installer publication remain
separate approvals. Membership stays on hold; booking deposits remain separately
tracked, never silently declared fixed by FIN62.

## 5 November — database application and guarded compatibility

PRs 391, 392 and 393 are merged into beta `596566a1`, with their required checks
passing before merge. The owner-approved retry of the Workers dependency-install
timeout succeeded without code, settings or billing changes. Do not mistake that
build-environment timeout for an authentication/database failure.

The owner approved exact cloud 90000/90100 and local 025/026/027 artifacts. The
first cloud attempt (hash `75DCFA47…F21F20`) was rejected by its source guard and
fully rolled back: zero new namespaces, public protocol routines or migration
receipts. No second cloud or local script ran. Preserve those unchanged approvals
and their safe-maintenance conditions; do not infer approval for changed bytes.

The revised cloud candidate `A37FD005A688C1E2AC4815E0455E9B97B842531C3ACE0BC3F0A105287498EC2E`
accepts only two reviewed cosmetic source variants and normalizes CRLF before
alias patching. Unknown definitions, changed permissions and wrong owners still
abort. Raw live sources must be distinguished from LF-normalized comparisons.
Captured live delegates remain unchanged and are exercised in isolated workflow
tests. This revised hash needs renewed owner approval before application. No
rollout activation, sharing-OFF cutover, production merge or publication follows
from the earlier database approvals.

The owner subsequently approved the revised exact A37FD005…98EC2E file. On
5 November both cloud files and local025/026/027 were applied successfully to
their exact approved targets; independent postflight passed. See
[the application record](database/shift-financial-application-20261105.md) for
hashes, cloud ledger versions and the single local database GUID. No rollout
approvals/protected shifts exist, sharing remains ON, and no production release
was performed. Treat earlier pending-status notes as historical checkpoints.
Never infer permission to repeat026, update another PC or activate a cohort from
this completed application. Installed/deployed acceptance and specific production
approval remain separate.
## SHIFT63 — Operational Rules sharing control approved, 5 November

Owner explicitly approved preparation and implementation of a separate sharing control. Preserve current behaviour by default: sharing ON. OFF limits normal registered tills' operating checkout shifts to their own terminal; multiple cashiers on one PC and authorized management reporting/corrections remain supported. Do not confuse this with allow_multiple_shifts_per_terminal. Independent branch codex/shift-sharing-rules-beta starts current beta68470185 in work/shift-sharing-rules-beta, not the unfinished FIN62 branch. Exact cloud/local schema changes remain unapplied and require final review. Scope: canonical scoped setting/save/reload/inheritance/cache, old-schema capability compatibility, trusted normal-terminal online/offline enforcement including direct APIs, and regression tests. Do not silently change existing rule values, widen management grants or show an unenforced checkbox. Old clients/unknown offline policy and pending sales require explicit rollout safeguards. No application code changed in this worktree yet; FIN62 remains first priority.

SHIFT63 verified decision: sharing remainsON bydefault, nullablebranch inheritsglobal. OFFisnormal-tillownshift only, samePCcashierhandover andauthorizedManagement preserved. A validnativeproof/syncRPCdoesnotproveprecutoverhistory: enforceactualtillownership evennewnativeuploads; exactacceptedreceiptsmayACK, unknownlegacyworkholdsreviewwithoutdropping. OFFrequiresowner-reviewedcompleteFIN62PCcohort+pendingdrain/currentbuild/local027; noPCbranchesgainnoofflinecapability. Installationorderfinancial090000→sharing090100; reviewedSQL/localfileandhashes in docs/database/shift-branch-sharing-upgrade.md. No liveapplication oractivation; actualbrowser/phonecredentialchecks remainunverified. KeepMembershiponhold.
## 5 November — POLICY-65 approval and invariants

Owner authorized completing the Electron Operational policies correction with agents and preparing a separate beta PR. Preserve explicitly validated native device proof and terminal/session context through rules transport validation; never bypass terminal proof checks to make a read succeed. Safety-default/unavailable settings are not a verified editable baseline. Confirmed cached or pending offline rules remain editable under existing permissions. This batch makes no schema, grant, stored-setting or terminal-registration change. Membership remains on hold.

The owner also requires the confirmed shift-sharing capability to survive offline
use/restart. Cache that capability only after a verified rules reply and bind it
to the registered terminal, branch, backend and database project addresses,
including any normalized path prefix.
Known connection-scope changes invalidate both cached rules and capability;
legacy unscoped cache cannot claim the capability for a configured connection.
Do not infer upgrade readiness from the sharing rule value. Keep current
permissions, versioned saves and server-side capability/branch checks intact.

During a first offline upgrade, an old unscoped cache may preserve operating
values only when its nonempty terminal and branch exactly match. Label it
LEGACY_CACHE: it is not verified for the configured connection, may not enable
sharing capability or new edits, and is never rewritten/relabelled on read.
Pending edits remain pending. A verified online reply establishes the new
binding; known mismatched scopes remain rejected. Offline duration alone never
abandons an unacknowledged rules edit. Current-user handover also invalidates an
awaited save, even when both users have the same settings permission.


## IMPORT65 — preserve workbook values, 5 November

Inventory import reads stored cell values, not Excel presentation strings. Do not rewrite the operator workbook or execute formulas. Decimal prices/costs remain unrounded during parsing/review. Percentage-formatted numeric amount/tax cells are ambiguous for percentage-point fields and require an explicit plain value; do not multiply by formatting silently. Numeric barcode/SKU values of more than 15 digits may already be irreversibly rounded by Excel and must be supplied as original Text values. Preserve leading zeros in Text codes. Reject duplicate normalized headers, contradictory populated amount aliases and populated unnamed columns instead of shifting/mixing data. Preserve original physical Excel row numbers in errors. Invalid nonblank amounts remain invalid; only genuinely blank fields may use the existing catalogue/default fallback. Inventory/purchasing quantity rules, save batches, permissions and branch/cluster ownership remain unchanged.

Textual import amounts must also survive decimal serialization into the existing JavaScript-number product contract unchanged. Reject an amount whose normalized decimal identity differs from Number.toString() (for example 9007199254740993), without imposing a two-decimal limit or rejecting ordinary 0.1 solely for binary approximation. Already-rounded numeric Excel cell values cannot be reconstructed; never claim otherwise. Existing supported separator conventions remain unchanged.

IMPORT65 is prepared in beta PR396, runtime commit 7ffb9862d039941946d9a67b0dce2673a44f47c3. Final frozen-source full regression passed 5,660 tests with 7 skipped and 0 failed; 91 focused importer tests, TypeScript, scoped lint and diff checks passed. This is source/isolated-fixture verification only. The exact customer workbook symptom, installed Electron/mobile decimal-entry interaction and deployed beta acceptance remain unverified. No production import, database/schema/registration/permission change or publication was performed by this batch.


## STOCK68 — selected-time stock quantity, 5 November

Owner selected actual stock by original operational effective time. Late offline uploads may restate a past report; retain arrival/recording time separately. Inventory report requires selected date+time with explicit zone and exact saved shift.closed_at shortcut. A verified opening and complete deduplicated movement coverage are prerequisites; do not infer arbitrary old balances from current stock, item logs alone, row versions or arrival timestamps. Missing coverage must remain explicit with no invented zero quantities. Historical valuation is separate because current prices/costs do not establish prior value.

The quantity-only kernel and36 synthetic/existing report tests are prepared in codex/historical-stock-report-beta at baseline a73f24e8. No UI/loader/writer/schema integration or database application exists yet. Required ledger/coverage/atomic-writer scope is recorded in docs/database/historical-stock-report-plan.md for review before shared writer changes. This is source preparation, not a complete historical reporting feature.

## SYNC68 — single data request lane, 5 November

Owner requires one coordinated sync-data HTTP lane within the terminal's existing Main sync client, with fair bounded upload/download page scheduling. Electron durable pending business storage remains SQL Server only; a transient in-memory request scheduler is not a browser/file business outbox. Auth, registration/admission and health control requests remain independent. Preserve existing atomic batch groups, acknowledgements, request timeouts, permissions and checkout. Capture source identity at enqueue and verify before sending/accepting; changing backend/project/terminal/SQL profile may not relabel queued work. This does not imply one physical Supabase database connection or change pool/billing settings.

SYNC68 source preparation passed109 focused actual-client/scheduler tests and the full frozen-source regression (5,748 passed/7 skipped/0 failed,5,755 total), TypeScript/scoped lint/diff checks. It changes no durable SQL outbox/retry/acknowledgement/permission behavior. Installed/deployed acceptance and production promotion are not established by these tests. Exact operation/proof payloads, branch/profile/project guards, independent health/admission and original request deadlines remain required.
## DASH69 — owner page-scope correction, 5 November

Latest approved rule: Live Dashboard is selected operating branch only; Live
Business Board is all authorized company shops across clusters. All Shops cards
and period charts obey its explicit selected cluster, with All clusters showing
all authorized shops including zero-valued shops. This supersedes the former
always-visible all-cluster card rule; normal terminal/user authorization remains
the outer boundary. Preserve financial formulas and distinct collections versus
net revenue/sponsorship labels. Stable shop identities drive comparison colors;
charts are responsive in place, never sliding/infinite. Unknown summary values
must not flash as zero or temporary cards; confirmed same-scope values survive
background refresh, errors stay visible and losses remain meaningful. No database,
role, configuration, checkout or publication change follows from this UI batch.

DASH69 preserves the original Business Board data reader. Source review corrected
an earlier assumption: Management's business mode was already online-only, so
that page already used cloud auto reads. A prepared native Management projection
is parked outside active source and must not be published implicitly. Existing
cold-offline/PIN-only Board metadata readiness and the separate Main precise
report-cursor limitation remain tracked gaps. The approved UI scope/series work
does not claim to fix those preexisting capabilities or grant cross-branch access
to normal terminals. Preserve exact existing financial formulas, sponsorship
policy and explicit loading/error/source labels.

DASH69 is prepared in draft betaPR402, runtime headb91530314d2aa08e3f0b45ac999ce203d5bfd0ea.
Final full regression passed5768/7 skipped/0 failed of5775; focused UI/financial,
TypeScript, lint, independent review and synthetic390/768/1440 chart checks passed.
An obsolete graph-carousel test was updated to the latest in-place graph rule;
its category rail assertions remain. The original analytics reader, checkout,
permissions, Main/IPC and database sources are unchanged. CI/hosted/installed
acceptance, beta merge and any production promotion/publication remain separate.

## Current completed beta batch and release boundary, 5 November

Completed imports, native policy/proof loading, permanent rules, single data lane,
dashboard/chart scope, precise Management cursors, Electron last-unit/replay guards
and1.4.82 version metadata are integrated through PRs396–399/402–405 at beta
8b1cb17b04187fe468033c04c4383eecc691babb. Reviewed and merged trees match exactly;
final reviewed-head CI passed5789/9skipped/0failed and beta delivery passed.
Production remains1.4.81 on main3d9d314c. PR400 proposes only these completed
changes, with no database execution or new schema requirement. Exact promotion
and automatic publication approval, remaining merged-head checks and installed
acceptance/disposition are separate. Do not treat the latest generic status or
merge request as approval for unpublished scope.

Keep recovery395/CT safeguards, historical-stock401 storage/UI, guarded consolidated
local recovery upgrade, Management handover/navigation-pin follow-ups and deposits
tracked separately; new dependency PRs406–410 are unreviewed. Membership remains
ON HOLD. The reproduced sale-completion refusal is in Electron's local aggregate
path; web uses a different path. The native fix requires a new installed build,
not merely a website deployment, and performs no ownership or stock data repair.

### 2026-11-05 — prepared last-unit checkout branch correction

Owner approved a narrow checkout-code correction and isolated tests only. In a
multi-cluster catalogue, an unowned legacy product can be readable solely because
it has nonzero stock in the registered branch/cluster. Saving a valid last-unit
sale removed that transient proof and the aggregate post-write catalogue check
then rejected its own update with `SYNC_BRANCH_FORBIDDEN` / `products`.

The scoped correction captures the eligible product under the existing serializable
transaction's row/range locks for strict Main-validated sale-stock updates only.
After the update it requires one affected row, unchanged catalogue/ownership facts
and the existing own-branch stock-delta equation against actual persisted values.
Only stock and existing SQL archive/clock fields may change. General product writes,
other-branch stock, permissions and catalogue policy remain unchanged. No schema,
configuration or business-record repair is required by this patch.

Verification: 43 focused tests and 39 uniquely owned disposable SQL Server groups
passed, including actual complete commits, manager-authorization metadata present/
absent, last unit/negative-to-zero, provenance/foreign denials, tamper rollback,
concurrent sales, row locks, retry, same-operation replay and the real archive
lifecycle trigger. These tests do not constitute installed cashier UI acceptance.
A separate preexisting issue was reproduced: reusing an already saved sale/item
identity under a NEW aggregate operation ID can deduct refilled stock again, on
both original beta owned products and the scoped patch. It remains separately
tracked; this patch does not claim comprehensive sale-identity idempotency.
Live incident linkage still requires the affected local row/configuration evidence.
No database changes, production deployment or installer publication were performed.

### 2026-11-05 — separately approved existing-sale replay guard

Owner subsequently approved the extra replay correction and isolated tests in the
same checkout batch. After the exact accepted operation-receipt replay check and
before any stock, financial metadata or journal writes, the repository locks new
sale INSERT/UPSERT identities in deterministic order. Supported rows and values
forms are both covered. Duplicate normalized identities are rejected. A saved
sale without this exact operation receipt is held for reconciliation rather than
having its stock effects guessed, including a legacy partial header. The response
does not identify another branch. Legitimate original-bill references/authorized
exchange-link UPDATEs and dedicated refund paths keep their existing validation.

The negative-stock configuration, branch assignments, product ownership, prices,
SKU, permissions and database schema remain unchanged. Administrator status does
not widen branch stock access. At the current frozen source, 49 focused tests and
53 actual disposable SQL groups pass, including current Main Administrator policy
writing exactly one header/item/payment/receipt and four journal entries across a
retry. New-operation-ID replays, mixed rows/values forms, partial/foreign headers
and competing same-sale operations are denied before stock. The final expanded
full regression and independent review are pending; the earlier 5,777-pass full
run covered the last-unit-only source. An intervening expanded run was canceled
after a review found the now-fixed values-form gap and is not final evidence.

## REPORT70 — exact read-only report pagination, 5 November

Management sales/shift pages must preserve SQL Server datetimeoffset(7) precision
in their descending timestamp/ID cursors. JavaScript Date milliseconds are not a
safe pagination boundary. The approved correction selects an internal exact SQL
string, strips it from business rows, and preserves current authorization,
completeness and privacy behavior. Only isolated fixtures may be changed during
testing; no production database or configuration change is authorized. Session
handover authorization races require a separate correction plan/approval.

REPORT70 source is frozen after51 focused tests across7 suites, TypeScript,
scoped lint and independent review passed. An opt-in wrapper separately passed
both tests and all13 actual disposable SQL Server groups. SQL style127 may omit
zero fractions/use UTC Z; exact SQL timestamp equality is the pagination proof,
not a mandatory seven-digit display format. Public business dates still use the
previous serialization. Final normal-temp full regression passed5775 tests with
8 skipped/0 failed of5783 on runtime head422daaf7; an initial sandbox-cache import
failure was rerun without source changes. Draft betaPR403 is open; exact-head CI,
beta integration and installed-device acceptance remain separate. This is not a
session-handover authorization fix.

## RELEASE71 — proposed 1.4.82 metadata, 5 November

SQL72's urgent manual PC deliverable is one standalone existing-database SQL file
for completed025–030 only; stock031 and Supabase application are excluded. It
must recognize schema24 plus installed canonical metadata, preserve all existing
rows/permissions/queues/checkpoints/settings and roll back the entire batch on
unknown or partial objects. It must not replay the full installer, rewrite archive
flags, switch databases, activate a rollout or change connection settings. Source
capture, test fixtures and packaging never authorize a live operator target.

SQL72 now emits `database/sqlserver/retail-pos-existing-upgrade-1.4.82.sql`
without runtime/source dependencies; current SHA256
090F24031A07660C2D36512D2B38197A06491BB28408CCAAFDBB66FC400A4730.
Exact typed/binary JSON catalogue guards recognize only reviewed schema24 plus
canonical installed module shapes. Preserve SQL literal bytes while recognizing
reviewed structural LF/CRLF variants; never globally normalize definition strings.
Scoped LF attributes preserve emitted/source provenance hashes across checkouts.
Final tests pass10 packaging,28 full-Retail actual SQL and4 original composition
groups; all owned fixtures cleaned, no operator connection. Installed target
approval/application, device acceptance, beta CI/integration and publication stay
separate. Unfinished stock031 and Supabase execution are excluded.

Retail 1.4.81 is already published; do not overwrite or retag it. Prepare 1.4.82
on beta with matching package, application, SQL artifact labels and iOS marketing
version/build metadata. These edits must preserve SQL semantics, dependencies,
signing identities and private keys. Metadata preparation does not publish a
release or authorize database execution. Main promotion can trigger automatic
platform publication, so require the exact final scope, acceptance evidence and
owner approval before that promotion. Unfinished recovery and stock-report work
remain in their separate draft PRs; do not imply they are released.

## STOCK401 — retained unfinished stock-history foundation, 5 November

6 November: owner explicitly approved implementation/tests for the dedicated
stock-event domain in `docs/database/stock-history-author-domain-plan.md`, using
only existing enrolled Main-owned keys. No generic signing API, rotation, new
enrollment or live database/deployment action. Reports must expose the same
historical stock reader alongside its Inventory shortcut. Exact source-effect,
cohort/opening/time coverage remains required; never certify unknown past stock.

Owner reactivated completion on 6 November; this supersedes the later deferral
description retained below as history. Continue reviewed report/Main/UI/export
then actual effect-bound capture, durable single-lane sync and coverage proof.
No historical quantity may be inferred from current stock or unverified clocks;
no live schema/baseline application before exact review. The existing standalone
local025–030 upgrade stays unchanged while prepared031 is unfinished. Keep PR401
draft until complete independent regression and report acceptance.

Owner approved actual goods-arrival time for receiving, default original
Main/save stock-operation instant unless authorized explicit arrival is supplied;
invoice date remains separate. Do not relabel old invoice entry dates as proven
physical time. Effective-time reporting may restate with late offline evidence.

PR401 now retains an optional storage/capture/read prototype and exact quantity
kernel, with81 focused tests and20 actual disposable LocalDB groups passing,
including15 isolated PostgreSQL cases. Its capture hooks default to null; Main/IPC,
complete writers, validated cloud upload, registry integration, opening activation
and UI/export remain unfinished. Existing receiving defers local stock effect to
cloud; pending history must retain the original physical intent without applying
stock again. Terminal-only ordinary sync does not authenticate a claimed original
staff author/backdated approval; unknown provenance remains incomplete.

Latest urgent release decision keeps this work DRAFT/unmerged and excludes local
prepared031 from the urgent SQL72 bundle025–030. No stock schema/data/activation
or real coverage has been applied. Do not claim a deployed report, full-suite or
device acceptance. See the historical-stock-report plan for exact remaining work.
## Offline approval audit persistence — 5 November

Owner approved a separate narrow helper correction after actual isolated Electron
acceptance found that a valid manager approval PIN could not persist its audit.
`parkGovernanceRow` added `is_synced` and `sync_status` to authorization_log and
authorization_requests, although neither registered native table has these
columns. Omit only these helper-invented fields for those two tables; preserve
caller-supplied unknown fields so native validation still rejects them. Keep
approval authority, awaited audit/failure behavior, native allowlists and every
other governance path unchanged. Accepted native writes already enter the
transactional journal. No schema/configuration/permission change is required.

The narrow patch passes 12 actual native-validator cases and 65 focused approval,
branch, PIN, checkout and shift-activity regressions, TypeScript and scoped lint.
Independent review reproduced all 12 new cases without a blocker. Installed
manager-PIN/payment verification and final full-suite/CI remain separate. Tests
use only uniquely owned synthetic databases/profiles; no business data or live
ROSEGILL enrollment is used. Online approval remains unverified without an
isolated HTTPS authority. Membership remains unchanged and ON HOLD.

Final unchanged-source regression passed 5,960 tests, 10 skipped, zero failures
of 5,970 in a clean exact-head checkout. An earlier active-profile run hit only
Chromium blob-storage EPERM during the canonical SQL inventory; no application
logic failed. Actual cashier device testing exposed a separate preexisting gate:
a `general` audit aggregate requires Supervisor authority even after a manager's
approval PIN verifies. That guarded refusal remains intact and needs a separately
approved Main-owned approval capability; this helper patch does not grant it or
claim to complete cashier approval/payment acceptance.

PR412's helper-only payload fix merged to beta at8633bb294fc3b3f0cde4392c4d926abb342bcff8
with exact tested-tree parity. A separate proposal in TASK_TRACKER describes a
Main-owned verifier-backed offline approval audit capability. It requires owner
implementation approval; it must preserve the generic Supervisor gate, native
scope, existing credential and policy checks, durable audit-before-success, and
lost-ack identity. No inferred authority from a renderer assertion or an existing
audit row, no temporary requester elevation, and no schema/grant change is
approved by the investigation. One-use audit logging must not be advertised as
new financial-grant enforcement. Real cashier approved-payment acceptance remains
pending that distinct gate correction and isolated device verification.

## Native offline ticket approval — implementation approval and bounded fix

The owner explicitly approved the separate Main-owned Electron approval-save
correction and isolated/device tests on 5 November. This supersedes only the
proposal's preparation-only boundary above; it does not approve a live database,
production deployment, generic privilege expansion or installer publication.

The dedicated capability supports only discount_over_limit with the complete
current ticket discount review, on capable Operations Electron bridges. Android,
Management and old bridges retain their existing paths. A real native denial
never falls back. Main admits only its own POS main frame, then verifies the real
approval PIN/TOTP using the existing verifier, current selected rule, effective
global/branch settings, actual credential switches/approval scope and fresh local
requester/approver identities and permissions. Unknown/ambiguous applicable rules
or duplicate canonical UUID settings remain held. Generic cashier general writes
still require Supervisor authority. Case-only UUID/username representations are
normalized without treating arbitrary branch codes as interchangeable.

The fixed audit, canonical JSON-key journal entry and stable local receipt commit
atomically through existing Main-only transaction callbacks. Frozen identical
retries reuse the audit; restart requires credential verification and exact prior
audit/receipt evidence. Pending cloud rows cannot overwrite this new producer's
unacknowledged audit. This is local verified audit acceptance, not a new financial
grant protocol or strong content-readback guarantee for inherited cloud log sync.
The existing generic cloud same-ID/different-content ON CONFLICT behavior remains
a separate limitation; do not advertise that as fixed.

Current verification: 58 new service/transport tests and 73 existing authority,
discount and permission tests passed; actual owned SQL tests passed 19 CI and
20 BIN2 groups, including uppercase IDs, duplicate-case settings, real PIN,
transaction rollback, current revocation, journal pull barrier and lost-ACK
PushWorker replay. Six actual shared React/Radix groups cover platform selection,
no fallback, stable request identity and stale responses. A prior candidate also
completed a real synthetic cashier/manager-PIN 20% last-unit payment with durable
SQL readback. Final exact-head full regression, cold Electron sender/approval
acceptance, beta CI and integration are still required before calling complete.
No business POS_Local/ROSEGILL rows, grants, configuration or schema changed.

## Native approval amount binding clarification — 6 November

The final Main-owned approval capability must derive its percentage from the
complete raw bill, never an untrusted discount denominator. Raw per-line coupon
and discount type plus manual/promotion bill context may be carried by the
existing snapshot solely for this check, before the unchanged audit privacy
normalization/fingerprint. Correct the approval-context fractional-quantity
coupon divisor to actual quantity, matching the actual existing line calculator;
this changes neither checkout amounts nor configured authority. Preserve exact
pricing helpers by verbatim shared extraction and alias/parity tests. Unknown,
missing or inconsistent native evidence remains unpaid and denied. Existing
Android/Management/older bridge paths and general cashier write gates stay
unchanged. No live database or release approval is implied.
## CHECKOUT74 — web exchange payment preparation, 5 November

The existing shared refund UPDATE trigger cannot reference another table's NEW
or OLD fields inside a combined AND condition. Isolate each field expression in
its own table-specific IF block, preserving refund authorization and both trusted
exits. Prepare/test only; the exact live project/file needs separate approval.

## SHIFT75 — report presentation date contract, 5 November

Native snapshot timestamps may arrive as Date objects even though Shift's public
openedAt type is string. Normalize only those report-display Date values; preserve
existing SQL/cloud strings byte-for-byte, including seven fractional digits.
Do not alter active-shift selection, exact cursors, saved times or authorization.
The actual Operations snapshot returns raw shift recordsets (unlike its other
codec-normalized tables); paged history already normalizes opened_at. The report
adapter therefore handles native Date seeds without changing those shared paths.
## 6 November — latest local preview continuity

Keep latest merged beta Electron and web previews running beside each other.
Reload integrated runtime changes safely; preserve unsaved checkout, SQL settings,
sealed registration and pending work. Website local startup must use the existing
hosting environment, not device overrides or hardcoded credentials. DEV76 extends
the already existing development-only shared-protocol loader to its exact public
financial/recovery companions after an actual local SSR failure; no wire behavior
or deployed/native security protocol is changed.
## 6 November — branch-view loading is local to the content area

Retain the already confirmed shell for the same authenticated session, tenant,
storage mode and permissions when an authorized user changes branch. This is
presentation memory only: it must not declare the new branch snapshot/settings
ready, render protected prior-branch content or permit opening/closing a shift
before confirmation. Preserve normal-terminal locks, existing drafts and read
generation guards. This does not authorize cross-branch reads or change sync.

## Native approval release evidence — 6 November

PR415's frozen approval runtime passed full6,064/10skip/0fail regression and all
required remote checks. Actual owned Electron cashier/manager-PIN last-unit
payment produced one durable16 sale/4 discount, one approval audit/journal/
receipt, preserved all earlier fixture sales and foreign stock, and survived
cold restart without duplication. Actual customer-display preload and generic
cashier writes remain denied; no session elevation was used. Only the exact
owner/GUID-verified synthetic profile was used, never real POS_Local/cloud data.

This establishes the offline path only. Do not claim real hosted enrollment,
Android credential acceptance, stronger inherited cloud audit-content ACKs or a
fixed activity-log shutdown issue from that evidence. Earlier fixture windows
were killed after failed close attempts; the initiating cause remains unknown.
The final controlled fixture teardown exited0 after durable readback. The newer
beta development-loader integration changes no approval/runtime bytes; require
final-head CI before beta merge. Production and installer publication remain
separately gated.

VIEW77 mounted acceptance uses the actual shell/shift guard and shared Radix
portals with isolated scoped providers. Retaining the shell does not retain a
previous branch page: both data and settings must confirm before mounting its
protected content. Recheck identity/profile/permission changes with the full
startup gate; do not infer backend access from these presentation fixtures.

STOCK401 source refinement (6 November): the approved dedicated stock-author
implementation uses a bounded original operation/cohort digest with later exact
membership/effect proofs for bulk operations. Keep one Main-owned existing key
and coordinated SQL journal lane, capture the real original author/transaction,
and bind exact branch/terminal/document/source rows. Do not activate only small
operations while claiming complete bulk history, use a generic renderer signer,
or infer physical clock/coverage from a signature. Optional history problems
retain their evidence and honest status without failing an otherwise accepted
business upload or weakening required financial acknowledgements. No live SQL,
opening, enrollment or release is authorized by this implementation refinement.

6 November STOCK401 resumption: the owner reactivated all pending historical-stock
source/test implementation after the Escape pause. Preserve the retained cohort
proof and partial fifth-table work; finalize exact physical metadata and accepted
source/effect/cohort/opening coverage before factory activation or complete-history
claims. Refresh beta without overwriting existing features. Exact cloud/local
upgrade files still require final review/approval before application; no real
enrollment, baseline, business repair, Membership or publication is included.
## 6 November — automatic reconciliation before intervention

Owner wants sync to attempt safe resolution of ERECONCILE first and surface a
review request only when it remains unresolved. Use complete scoped comparisons,
the existing authorized sync lane and bounded affected-table recovery. Missing
counts are unknown, never matched; count equality is not financial/history proof.
Preserve retained local work, checkout, permissions and Membership's current hold.
No count difference authorizes deleting records, resetting checkpoints or manual
cloud copying. Live data/schema changes still require exact-target approval.
## 6 November — causal comparison and three-product repair preparation

Owner accepts using original operation history and the last confirmed sync
state together with dates. A newest timestamp/version alone cannot choose a
financial or stock winner. Three retained STR1 unit balances now have matching
accepted cloud sale movements proving cloud0. Prepare a guarded ownership-only
repair that restores catalogue visibility, then use normal sync; exact live
changes still require owner review/approval before application. No manual stock
copy, duplicate movement, queue/checkpoint reset or permission change.

## 6 November — three legacy owners protected and normally adopted

Exact approved SYNC79 cloud files applied: owner-preservation guard ledger20261106024316,
then three-row STR1 owner-only repair OWNERSHIP3-STR1-20261106. All before/after,
stock0/SKU/price/archive and3history/4feed/1audit checks passed. Existing local
Electron normal sync adopted all three with no local maintenance/reset. A higher
version or later timestamp alone did not authorize this repair; original receiving
and accepted sale/delta evidence did. Do not replay this manifest for other records.
COUNT79/history feed/recovery, historical stock report and final release acceptance
remain pending independently. Live grants, operator configuration and Membership
were not changed.

## 6 November — automatic fleet recovery and UI isolation

Owner explicitly requires automatic application recovery for hundreds of PCs,
including short/long offline periods; no manual history/count SQL per PC as the
final workflow. Central reviewed schema upgrades remain one-time gated work.
Reuse the durable coordinated sync engine and scope-bound jobs, preserve offline
SQL work/admin corrections and exact operation receipts, and avoid simultaneous
fleet retries. Count equality is not row equality; allocated feed maxima are not
commit-order fences. Graph period/group/type controls must stay separate from
checkout and business sync, preserving navigation and scoped progress.

Current UI correction supersedes earlier vertical instructions: finite horizontal
chart strip with equal cards, distinct categorical colors, sponsorship first and
combined revenue/profit. Centered whole-strip edge arrows hide when that direction
cannot scroll. Current UI implementation/review remains in separate PR427.
## 6 November — exact history and older-client rollout

PR428 ordinary native history hints must hydrate through the exact15-string
read adapter, preserve existing immutable/pending facts, and commit new inserts
with the same feed-page cursor. Other tables keep their current path. Insert
history after ordinary/graph page writes to preserve business-before-evidence
lock order. Exact payloads and current source are rechecked outside/inside SQL.

The unapplied migration is READ-RPC-ONLY: no new global history feed trigger or
helper for older binaries, which reproduce irreversible bigint/JSON rounding in
their generic feed codec. Fresh canonical assembly retires only its recognized
generated history-feed trigger; retain the immutable guard. Scope/privacy/grants
and business writers stay unchanged. Completed UUID-membership rechecks use the
existing coordinated lane after15 minutes plus stable0–60s terminal jitter, with
no timer/core-poll change or existing-payload redownload. Counts/membership do not
certify full-row equality or repair previously divergent immutable facts. Grouped
exact database approval is still required. Stock401/local031 remain deferred.

## 6 November — installed 1.4.82 shift expiry follow-up

Owner reports shifts ECHANGEGAP on installed production 1.4.82 and asks for
automatic database recovery. Investigate/correct through current beta, preserving
offline closings and later authorized corrections. Do not call publication a
completed recovery on every PC. No new live database application or production
promotion is authorized by this report; show exact required changes first.

Release-source inspection confirms normal managed migrations stop at024;
025–030 are optional metadata in the consolidated upgrade, not automatically
installed by 1.4.82. Also fix the narrow startup recovery-panel admission mismatch
without weakening trading readiness or Administrator/branch checks. Automatic
metadata integration needs its own reviewed activation/compatibility plan before
implementation. The real affected PC still needs current read-only evidence.
Automatic safe comparison is required; unproved historical financial actions
still require the existing explicit, audited Administrator decision.

## 7 November — automatic local recovery upgrade preparation approved

Owner's “do it” approves implementation and isolated tests of the documented
automatic recovery-metadata plan. Use current beta858f023f, which includes the
verified PR430 startup/recovery-reporting fixes. Add only reviewed028–030 metadata
automatically through guarded startup preparation, with exact schema/identity,
backup, transaction and pending-work safety. Keep090F manual upgrade unchanged;
025/026 financial activation, Stock031 and Membership remain excluded.

Do not run the new automatic installer against real profiles/databases or deploy
its DDL behavior yet. Exact final SQL/hash, target or rollout scope and backup/
quiescence safeguards must be reviewed before live application. Production and
installer publication retain their separate explicit owner approvals. True
financial conflicts need the existing audited Administrator decision; schema
installation must never invent proof, choose a timestamp winner, reset a cursor
or acknowledge retained work.

## 16 November — beta.9 closing-status compatibility correction

Beta1.4.84-beta.9 was published from beta5f5dd04 (PR470 and prior sync/receipt
fixes); release workflow43589219525 and public paired installers/update feeds
were verified. Stable manifest and production main remained unchanged.

The owner reports closing recovery/pending-count failures in that version with
POS_Local_Beta selected. Read-only local evidence confirms text store IDs and no
saved shifts or recovery rows. The recovery service incorrectly requires UUID
branch/terminal labels despite the existing128-character text-scope protocol.
Accept valid exact bounded labels while retaining strict database/record UUIDs,
same source/profile/branch checks and all receipt/adoption guards. Do not clear
queues or replace unverified pending counts with zero to suppress the warning.

Focused tests and a real ODBC owned fixture verify the narrow correction and
no-ACK pending preservation. Preserve numeric primary SQL errors across the
existing diagnostic chain; the generic3621 termination wrapper is insufficient
to establish the separate installed EREQUEST cause. This remains unverified;
new installed acceptance and any new installer publication are distinct steps.
No production or installed database/schema/vault changes are part of this fix.

## 17 November — beta.10 native and hosted sync repair

Owner requests agents to inspect the Electron window, fix its current SQL errors
and resolve Supabase errors in beta, preserving production and saved local work.
Beta.10 is published from ce602c2f; no new installer publication is implied.

Read-only installed Query Store identifies repeated sale_items MERGE exceptions.
Legacy NULL child branch labels are excluded by bootstrap/counts but their feed
events were incorrectly global, exposing foreign sale items whose parent sales
correctly are absent from this branch. Derive sale-item scope from the verified
sales parent, retain NULL financial facts, reject explicit mismatches, and filter
historical global events before paging/materialization. Never fetch foreign
parents, disable constraints, rewrite historical financial rows or clear cursors.
New metadata-only feed provenance must distinguish verified deletion ownership;
unprovable historical tombstones require a hold rather than a fabricated ACK.
Current isolated beta has no such old tombstones or missing-child feed entries.

Separate beta logs prove42P10 from terminal-account app_users on_conflict=email;
email is intentionally nonunique. Use its existing unique stable machine identity,
verify ownership/read-back, and preserve valid legacy profiles and inactive denials.
Preserve lifecycle SQL/HTTP/table evidence instead of replacing it with ESYNC.
The guarded metadata-only patch was applied and verified on Retail POS Beta:
scoped legacy item count0→6 and foreign feed items3→0. Its migration ledger version
is20261117052540. Preserve original NULL fields; no financial backfill or cursor
reset occurred. Native comparison/guard code still requires a new approved beta
installer before installed-client acceptance; publication is a separate action.

## 9 December 2026 — Effective staff page grants

Replace the ineffective Grant page entry button with an effective checkbox, expose shared prerequisites, preserve independent action and branch restrictions, and hide unauthorized receipt controls. Verify the saved cashier grant and its revocation through navigation, direct entry and platform authorization.

## 21 November — approved Stock Report and project rules

Use the owner-approved brief stock pause only for the first isolated Retail
POS Beta stocktake. Require each writer's checked cutoff, a full product count
including zeros, independent review, and exact local/hosted proof. Continue
approved source work and relevant tests in PR #401 without repeating routine
approval. Preserve separate authorization for protected database actions,
installer publication and production. The local rules reconciliation preserves
the owner's existing sections and has a byte-verified prior copy.

Completed approval history belongs to the actual reviewer, identified by staff ID. Administrators may review their permitted shops. Keep the shop and approver visible, pending approvals routed to recipients and requester status separate. Never infer identity from a display name.

## 9 December 2026 — Selected-item clearance promotions

An authorized marketer selects multiple catalogue products and a dated percentage offer. Inventory shows the active offer and checkout applies it to qualifying items. Preserve branch eligibility, manual approval rules, historic receipts and the existing sale/stock transaction. Offer maintenance changes pricing configuration only. Verify mixed baskets, expiry, competing offers, refunds and existing clients before rollout.

Clearance policy (10 December 2026): authorize a fixed published rate or a cashier-selected rate up to the configured cap. Count coupons and manual discounts toward the cap before payment rounding. Keep existing campaigns fixed.

The main Inventory product table uses the compact Total products, Active and Archived summary. The separate Verify catalogue totals action retains its location selector and its database results.

The owner requested broader speed improvements including database reads. Limit daily report reads to verified business-day boundaries when possible and retain the wider read plus exact filter whenever the bounds are uncertain.

The shared Beta Inventory compact totals and branch verification dialog were checked on Beta Demo Shop after #540. Draft #534 requires exact-bill approval at both authoritative writers. A passing register simulation alone is insufficient. Retain the ordinary checkout routes for sales outside active clearance campaigns. A web cashier who loses the payment response can check the original submitted receipt in the open register. After a reload, use Sales history to confirm payment. The hosted and Windows transaction paths were exercised with disposable databases. Shared Beta and installed-device acceptance require their own evidence.

Inventory should offer profit per unit alongside margin. Export the current permitted column choices in order across the selected catalogue scope. Hiding a field also excludes it from the workbook.

For per-item clearance, managers enter or import each item's maximum. The campaign editor shows a searchable catalogue and a selected-items table with distinct barcode, name and SKU columns. Cashiers see the applicable maximum and their chosen rate on the cart line.

The owner wants faster web screens and a preview of the new Approvals and Inventory layouts first. Keep full audit evidence available, show each important fact once, distinguish decision from use and follow personal themes. Maintain current branch, staff and approval boundaries.

Keep the existing Inventory and Approvals workflows available through the simpler design. Authorized staff retain purchase cost, total unit cost and margin. Show available stock from eligible locations in the same cluster separately from current stock. Preserve the complete bill, requested and granted amounts, editable item and bill discounts, total or extra controls where applicable and the exact-bill clearance rule.

The Marketing campaign workspace follows the full-page preview, with real campaign settings, selected items, clearance approval preview and save controls. Display the existing promotion types and free-item offers for both minimum spending and qualifying purchases. Continue to use the existing marketing permission and receipt workflow.

Item-based gifts have configurable buy and free quantities and may award the same product or a different one. Show the operator the difference between a single award and repeating for each full set.

The owner wants Bills & Search History to use all available space for a scrolling list, with responsive receipt review and rounded menus in the selected theme. Keep the existing receipt actions and permission boundaries. Look for avoidable work across the web app and database, including repeated reads, without weakening checks or changing operator configuration.

Promotion rules share the clearance campaign list layout. Start with Create new promotion rule, then choose the offer type. Keep details, dates, status, the on/off switch and Edit together for each rule. Preserve the existing staff and display permissions.

Clearance catalogue membership is independent of quantity. Show matching archived items in the selected catalogue and allow managers to plan clearance for them. Selection and save never unarchive a product, adjust stock or waive checkout restrictions. Continue to exclude deleted and out-of-scope products.

The owner wants a higher clearance selection limit. Retain one campaign and one decision per item limit. The 5,000-item proposal must preserve smaller campaigns and avoid unreadable settings on older clients. Track client readiness separately from campaign activation.

For clearance, match Inventory's verified purchase receipts at the actual receiving branch and its cluster. A purchase reference or a zero balance alone does not establish membership. Keep ordinary checkout and native replication rules separate.

Clearance Excel matching compares wrapped names in the same single-line form as the workbook reader. Preserve stored names and reject different names or ambiguous matches. Verify the full Inventory catalogue, including archived items, before promoting this change.

Marketing has two menu destinations. Keep Point rules within Promotions. Use the user's theme for campaign controls and preserve the warning color for attention states.

The owner approved the responsive Inventory preview for Beta on 13 December. Preserve the established workflows behind the compact cards, filters, visible-column export and grouped actions. Give each visible data column a direct search control and provide the same field choice on compact screens. Keep inventory changes in the authorized application workflows. Preview data remains synthetic.

## 14 December 2026 — Inventory search

Keep the approved Inventory layout. The top bar and individual column magnifiers should operate on the same conditions, using one compact, theme-aware control. Allow product name, barcode, category, subcategory and cost to narrow results together. Use demo data for the walkthrough. #557 was merged into Beta and its deployment passed. Signed-in verification remains pending.

## 14 December 2026 — Search on approvals, receipts and campaigns

Use the same column controls on Inventory, Approvals, Receipts and Marketing lists. Keep inactive conditions out of the results. Presentation changes never grant access, approve a request or modify offers. The approved Beta approval-history policy file from #558 was applied at version 20261214022142 and matched SHA-256 aeb108d838577278da81ae408ea2f4f138f809f9825cb0534e2469ef91f4a105. The ten log rows retained the same content digest. Hosted admin and cashier acceptance remains separate.

### 14 December — Current Beta integration and release boundary

Merge the completed Beta features on current passing revisions. Verify the deployed workflows with staff roles before proposing Production. The owner approved the exact #554 capacity migration only on isolated Beta (SHA-256 `72299c46f734509cdafcc256772a3ec21babbe09f8789dcd7f5f0fc01f0c898c`) after checks. Leave the 5,000-item device gate off. #558 merged at `16297423` after the approved Beta privacy migration. All ten log records retained their content. Production migrations, main promotion and installers remain separate.

### 14 December — Align deployed Beta with the reviewed preview

The owner confirmed that approval History belongs inline beside Pending and My requests. Keep individual request review, approval privacy, branch scope, pagination and access to each decision status. On Promotions and discounts, show a search icon on each populated list. Open its own column search on demand and restore the full list on close. Hide empty clearance and promotion sections, keeping authorized creation available even when both lists are empty. Verify all combinations at phone, tablet and desktop widths. Start from Beta `90511ad5`. Production release and installer publication remain on hold.

Live acceptance must compare the deployed Beta Inventory, receipts, marketing offers and approvals with the same authorized Beta database scope. Demonstrate request delivery to an intended reviewer and preserve requester visibility and reviewer privacy. A synthetic preview or signed-out page is insufficient. Keep any new test operations on the approved isolated branch through normal application workflows.

### 14 December — Receipt references in Approvals

Receipts supplies receipt_no for a posted refund. Preserve it as text in approval search, review and new decision history, including leading zeros. Use a saved bill or ticket reference when present. Never derive a receipt number from the sale ID or invent links for older approvals. Keep the authorization rules, bill binding, branch access and native journal unchanged.

### 14 December — Live cashier acceptance follow-up

My requests must show the current person's scoped pending and completed requests. Reviewer history stays separate. Match Bill history entry to the page read permission and keep reprinting independent. The owner requested a further temporary cashier acceptance test on deployed Beta. Prepare the production draft after all checks pass. No production release or schema approval is included.

### 14 December — Windows history consistency

Keep approved request decisions consistent across authorized web and Windows history displays. Preserve the Main-owned reviewer, shop and session guards and keep raw audit details out of the renderer.

### 14 December — Transfer approval wording

The live Beta test exposed bill wording on a stock transfer with no receipt and filter advice on an empty unfiltered My requests list. Preserve the visible request ID, actor, shop, reason, quantity, decision and audit details. Change presentation only. Use the existing cancellation for live readback without requesting another transaction.

### 14 December — Match the reviewed page designs

The owner confirmed that the live pages still differ from the reviewed previews. Use the latest Inventory search view and the reviewed Approvals, Receipts and Marketing screens as references, including spacing, row actions, decision and receipt detail interactions. Preserve the live navigation, operator theme, authorized controls and real scoped data. Demo fixtures and preview switches stay outside the application.

The owner wants horizontal table scrolling by default on smaller screens and a Details button in approval history. Receipts is accepted as it is. Preserve the user-selectable Inventory layouts.

### 15 December - Production web release scope

The requested release is web v1.4.94 after passing checks. The four database changes for [#567](https://github.com/amirosesingh/retail-pos/pull/567) were verified in Production. Installer publication and the 5,000-item switch remain on hold. The post-merge dependency fix goes through Beta and its own promotion.

### 15 December - Next native release

Web v1.4.94 is live after [#569](https://github.com/amirosesingh/retail-pos/pull/569). The owner chose v1.4.95 for installer fixes and testing. Do not move the stable tag, ship the older installer tooling or publish native updates as part of preparation.

### 15 December — Bill Search & History and Inventory

The user now wants one period picker alongside direct shift and Today actions.
Match the Bill Search & History menu label and preserve /receipts, its branch
scope, search and all receipt actions. Only the Inventory summary cards may
change, retaining access checks and all existing actions. Home is separate.
