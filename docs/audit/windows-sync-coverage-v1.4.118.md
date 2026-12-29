# Windows POS synchronization and record comparison

This snapshot covers v1.4.118. See [subsequent recovery work](../TASK_TRACKER.md#recovery-and-review-evidence)
and [remaining branch checks](../TASK_TRACKER.md#pending-work) before using
these observations to assess a newer installation.

27 December 2026 · v1.4.118 · Release source `0dd987957ae4d59e9a57f073b65271a10690e9b1`

## What the operator should do

Use one comparison table. Start with the parent hold, expand a row and check the differing fields. Check the last verification time before interpreting a count. An unmatched ID may be waiting to upload or download. Selecting a side is appropriate only for a verified conflict that the application already allows the operator to resolve. Keep all other corrections in their owning workflows. Keep the existing registration, queue, checkpoints and financial records intact.

## What happened at the branch

- **Drawer events.** The installed v1.4.118 screen showed 13 tables waiting for Shifts, including drawer events. Shift variance alerts showed 8 on the PC and 7 in the cloud. The recorded totals do not identify the extra record or prove it caused the commit error. The cloud had zero drawer events at the time of the check. A table with no events can still have an expired change tracking position.
- **Audit records.** Counts changed between samples while upload and verification continued. A pending count can reach zero before all tables have been verified. Only a comparison at a common checkpoint can settle the discrepancy.
- **Other holds.** Product ownership or parent verification held seven dependent tables. Payment types, PIN attempts and purchase orders showed differences. Some saved shifts had insufficient evidence for this till. The cloud bill numbers were unique in the branch scope checked. Last reported local figures differed. This does not prove loss or exclude duplicate operations.
- **Shift commit.** The app displayed a local SQL Server shift commit failure without the SQL number or failed step. An isolated failure of the active shift session check reproduced the same message with an inner `ESHIFT_SESSION_CLOSED` error. The live cause remains undetermined. Do not repeat a shift close based on this message alone.

The observations above came from the installed screen and read-only cloud checks at different times. They are not a simultaneous database snapshot. No repair, forced sync, financial selection or configuration change was made on the live PC.

## Why the warnings appear one at a time

The normal change reader checks each table's saved upload position against SQL Server's minimum available version. When it can no longer prove what changed it stops that pass at a gap. Expiration concerns the tracking history. It does not establish that the business records expired. Recovery scans for other eligible gaps together, orders related tables by their dependencies and waits for upload proof before replacing a position.

Audit recovery examines a scoped snapshot in pages, then compares local and cloud signatures before advancing. The second read, a large history and new local writes during verification can make this slow. A count match alone is insufficient. A parent hold or a new pending write must not be turned into an automatic overwrite.

Source references on the release include [change reader](../../electron/sync/change-reader.cjs#L133), [expiry plan](../../electron/sync/expiry-plan.cjs), [lifecycle](../../electron/jobs/lifecycle.cjs#L293), [recovery](../../electron/sync/mirror-recovery.cjs#L178), [verification](../../electron/sync/verifier.cjs#L119) and [commit errors](../../electron/db/repositories/aggregates.cjs#L480). Line numbers refer to the release revision.

## Coverage of all 70 registered tables

60 have a two-way data path. Of those, 46 use scoped recovery, 4 use branch log recovery and 6 use protected shift recovery. Those 56 are eligible for the ordinary expired-position sweep. Three Membership tables and one change history table have separate rules. Membership remains on hold. Ten tables download only. A two-way designation never authorizes arbitrary edits from the PC.

The final column describes the **local Beta change**, which is separate from the installed release. Rows appear for reported issues. Field comparison means a read-only same-ID check with safe values, protected details masked and unmatched records available separately. Summary means counts or a hold reason, with a link where applicable. The shift review keeps the existing authorized choice and save process. None of the additional comparisons can commit records.

| Registered table | Direction | Recovery route | Local comparison |
| --- | --- | --- | --- |
| `activity_events` | Two-way | Branch log | Fields |
| `app_users` | Download only | Cloud authority | Summary |
| `audit_logs` | Two-way | Branch log | Fields |
| `authorization_action_history` | Two-way | Scoped recovery | Summary |
| `authorization_actions` | Two-way | Scoped recovery | Summary |
| `authorization_log` | Two-way | Branch log | Fields |
| `authorization_requests` | Two-way | Scoped recovery | Fields |
| `booking_payments` | Two-way | Scoped recovery | Fields |
| `bookings` | Two-way | Scoped recovery | Fields |
| `branch_telemetry` | Two-way | Scoped recovery | Summary |
| `cashiers` | Download only | Cloud authority | Summary |
| `change_history` | Two-way | Change history | Summary |
| `coupon_campaigns` | Two-way | Scoped recovery | Fields |
| `coupon_events` | Two-way | Scoped recovery | Fields |
| `drawer_events` | Two-way | Scoped recovery | Fields |
| `entity_status_history` | Two-way | Scoped recovery | Fields |
| `held_orders` | Two-way | Scoped recovery | Fields |
| `integration_settings` | Two-way | Scoped recovery | Summary |
| `issued_vouchers` | Two-way | Scoped recovery | Fields |
| `item_activity_logs` | Two-way | Scoped recovery | Fields |
| `member_verifications` | Two-way | Membership | Summary |
| `members` | Two-way | Membership | Summary |
| `membership_tiers` | Two-way | Membership | Summary |
| `nav_pins` | Two-way | Scoped recovery | Summary |
| `offline_sync_audit_log` | Two-way | Scoped recovery | Fields |
| `payment_transactions` | Two-way | Scoped recovery | Fields |
| `payment_types` | Two-way | Scoped recovery | Fields |
| `pin_attempts` | Two-way | Scoped recovery | Summary |
| `pos_settings` | Two-way | Scoped recovery | Summary |
| `pos_store_settings` | Two-way | Scoped recovery | Summary |
| `product_barcodes` | Two-way | Scoped recovery | Fields |
| `product_categories` | Two-way | Scoped recovery | Fields |
| `products` | Two-way | Scoped recovery | Fields |
| `promotions` | Two-way | Scoped recovery | Fields |
| `public_flags` | Download only | Cloud authority | Summary |
| `purchase_order_items` | Two-way | Scoped recovery | Fields |
| `purchase_orders` | Two-way | Scoped recovery | Fields |
| `record_edits` | Two-way | Scoped recovery | Fields |
| `sale_items` | Two-way | Scoped recovery | Fields |
| `sales` | Two-way | Scoped recovery | Fields |
| `secure_settings` | Download only | Cloud authority | Summary |
| `security_findings` | Download only | Cloud authority | Summary |
| `settings_locks` | Download only | Cloud authority | Summary |
| `settings_overrides` | Two-way | Scoped recovery | Summary |
| `settings_scoped` | Two-way | Scoped recovery | Summary |
| `shift_cash_counts` | Two-way | Protected shift group | Fields |
| `shift_close_events` | Two-way | Protected shift group | Fields |
| `shift_notifications` | Two-way | Protected shift group | Fields |
| `shift_reconciliations` | Two-way | Protected shift group | Fields |
| `shift_sessions` | Two-way | Scoped recovery | Fields |
| `shift_variance_alerts` | Two-way | Protected shift group | Fields |
| `shifts` | Two-way | Protected shift group | Shift review |
| `sku_audit` | Two-way | Scoped recovery | Fields |
| `staff_roles` | Download only | Cloud authority | Summary |
| `stock_adjustments` | Two-way | Scoped recovery | Fields |
| `stock_count_drafts` | Two-way | Scoped recovery | Fields |
| `stock_delta_applied` | Two-way | Scoped recovery | Fields |
| `stock_transfer_items` | Two-way | Scoped recovery | Fields |
| `stock_transfers` | Two-way | Scoped recovery | Fields |
| `store_groups` | Two-way | Scoped recovery | Summary |
| `stores` | Two-way | Scoped recovery | Summary |
| `suppliers` | Two-way | Scoped recovery | Fields |
| `sync_metadata` | Two-way | Scoped recovery | Summary |
| `system_audit_logs` | Two-way | Branch log | Fields |
| `terminal_commands` | Two-way | Scoped recovery | Summary |
| `terminal_recovery_secrets` | Download only | Cloud authority | Summary |
| `terminal_tokens` | Download only | Cloud authority | Summary |
| `uom_units` | Two-way | Scoped recovery | Fields |
| `user_roles` | Download only | Cloud authority | Summary |
| `whatsapp_queue` | Two-way | Scoped recovery | Summary |

## What was tested

- The release registry and 70 contracts passed `node scripts/verify-sync-registry.cjs`. Disposable SQL Server checks passed for the 56 ordinary and 14 special routes in `scripts/test-registry-expiry-sqlserver.cjs --run`, and 21 shift groups in `scripts/test-shift-gap-recovery-sqlserver.cjs --run`. This checks coverage and fixtures. It does not certify every live table.
- Local branch `codex/all-table-comparison` is based on Beta `4da2a6d98650270434c77865df264348490cf177` with the same registry. 126 focused tests in 12 files passed with the opt-in Windows LocalDB cases enabled. TypeScript and scoped UI lint passed.
- `scripts/test-record-comparison-sqlserver.cjs --run` used an isolated SQL Server and simulated cloud. It compiled 40 detail routes and restricted 30. In 206 pages it identified exactly one changed record, 29 PC-only and one cloud-only in the synthetic data. The journal, checkpoints and change tracking version stayed unchanged. The synthetic differences do not describe the actual shop.
- `scripts/test-record-comparison-ipc.cjs --run` used Electron 44.9.1, the real preload, IPC and synthetic services. It passed masking, stale cursor, restricted table, Management and cashier checks. `scripts/test-record-comparison-browser.mjs --run` passed at 320, 360, 768 and 1,280 pixels in local Chromium with synthetic data.
- The Database errors preview uses the same shift table inline with a synthetic Admin and simulated uploads. It separates automatic confirmation from manual choices and shows recorded errors independently. Open the local preview in a browser and reload to discard simulated decisions. The preview is under the local Beta worktree in `work/database-demo/preview.html`. Regenerate with `node scripts/test-database-error-screen.mjs --run`.
- Local implementation only. No new installer, merge or deployment. Installed two-till, live read-back and offline/reconnect behavior with the new review remain unverified. A comparison reads pages on demand, limits results per batch and rejects expired continuations. It has a 250,000-key limit per side. Recheck after sync settles before any action.

## Next checks

1. Confirm the latest branch verification result and inspect the exact unmatched shift alert and pending upload IDs under authorized access. Keep protected data and customer details out of shared logs.
2. Preserve a safe shift failure code, operation phase and SQL number in the error view. Reproduce the specific cause before proposing a change to the shift writer.
3. Benchmark the audit snapshot and verification reads separately. Reuse verified progress only when branch, scope and data versions still match. A new write requires fresh proof before any checkpoint advance.
4. Test the local comparison on two isolated registered Windows tills across reconnect, changed session, pending work and failed comparisons. Never use a generic overwrite to clear a hold.
