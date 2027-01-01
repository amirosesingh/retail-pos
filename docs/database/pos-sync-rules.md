# POS synchronization rules

These are the current mandatory rules from [AGENTS.md](../../AGENTS.md).
Use them together with the [workflow rules](../pos-workflow-rules.md)
and [terminal acceptance matrix](../PROJECT_MEMORY.md#mandatory-terminal-acceptance-matrix).
For a change, check the affected writer, the receiving side, recovery and
the actual platform. Record the revision, evidence and gaps in the
[task tracker](../TASK_TRACKER.md).

The [implementation plan](pos-sync-implementation-plan.md) and
[roadmap](pos-sync-implementation-roadmap.md) describe the intended rollout.
A planned step or a historical test does not establish current deployment.

| When working on | Read |
| --- | --- |
| Updates, offline operation and local SQL | [Installation](#application-updates-and-installation) and [startup and closing](#electron-startup-and-local-sql-readiness) |
| Cloud feed, journal, terminal status and approvals | [Two-way delivery](#two-way-delivery-and-cutover) and [local writes](#local-writes-and-readiness) |
| Checkout, corrections, refunds and transfers | [Financial evidence](#native-refund-authorization) and [atomic recovery](#financial-recovery-and-transfers) |
| Expired history, missing parents and held bills | [Recovery decisions](#recovery-after-disconnection), [scope](#scope-dependencies-and-checkpoints) and [review](#verification-and-retry) |
| Multiple PCs, UI refresh and testing | [Fleet recovery and presentation](#fleet-recovery-checkout-and-presentation-isolation) |

## Durable synchronization and long-offline integrity

### Application updates and installation

- For Windows Install and update, finish the active sync step under the
  coordinator lock. Stop automatic wakeups and prevent manual sync from
  starting between the local storage check and installer handoff. Keep
  the lock until exit or cancellation. A timeout must invalidate a
  queued check. On failure reopen writes and restore the prior schedule
  without overriding an operator or identity pause. An explicitly held
  and disabled profile in online recovery remains untouched.
- The running version controls installation of its successor. Verify
  the old-to-new queue handoff separately from the new installer's
  own pause behavior.

- Downloading an application update is independent of POS sign-in and sync
  status. Stage and verify downloads while normal work continues. Offer
  installation as a separate action.
- Before installation, finish renderer saves, drain accepted local writes and
  verify the configured local SQL database under the existing sync lease.
  Committed pending uploads, failed uploads and pending shift closes may remain
  queued while the cloud is unavailable. Preserve their payloads, IDs, proofs,
  receipts and checkpoints across the update.
- Permitting an installer after local saves is not cloud acceptance. Never mark
  queues synchronized, advance upload checkpoints or finalize a shift because an
  update starts. Resume eligible uploads through the existing coordinator after
  restart and reconnect. Keep actual local save failures, unreadable local
  storage, active transactions and database migration/bootstrap as installation
  blockers.

### Two-way delivery and cutover

- Follow the [POS sync implementation plan](pos-sync-implementation-plan.md)
  for future sync work. The [previous rules](archive/pos-sync-rules-before-2026-11-07.md)
  and [previous plan](archive/pos-sync-plan-before-2026-11-07.md)
  are historical backups. Implement in reviewed beta stages through the existing
  entry points. Keep compatibility until isolated acceptance and cutover.
- Synchronization is two-way. Local SQL Server uploads authorized business
  events and permitted local changes. Supabase downloads canonical cloud
  changes and confirmed results to eligible tills. The registry defines each
  table's direction, field ownership and scope. Give uploads and downloads
  independent progress and health within their authorization and dependency
  guards. Reuse the existing Windows ODBC Driver 18 connection and HTTPS relay.
- On SQL Server 2025 Express, use one durable transactional outbox and one
  uploader. Use Change Tracking only on approved legacy current-state mirrors.
  Keep journal delivery independent of capture history. Treat native CDC as a
  separate decision for a future deployment that supports it.
- Publish complete cloud change groups in commit order to a durable feed per
  authorized scope. Use private Supabase Realtime signals to wake authorized
  readers and resume from saved checkpoints on reconnect or polling. Apply the
  whole group and its cursor together. Recover an expired cursor through a
  staged snapshot that preserves the journal, pending sales and active shifts.
- Refresh Approvals, Holds and the in-app badge promptly for authorized active
  sessions, including PIN-only tills and named cross-store recipients when
  store policy permits them. Use minimal wake signals and authorized reads.
  Recheck permission and ticket binding when claiming an approval. Preserve
  authorized polling when Realtime is unavailable.
- Before replacing the current route, classify all deployed relations and
  critical writers. Verify two isolated tills against staging with the agreed
  offline rules, matching scoped records and business values, and a successful
  cutover and handback drill with a pending sale and an open shift. Preserve the
  existing live database, production promotion and release approval boundaries.

### Local writes and readiness

- Save a local business operation and its durable pending upload evidence in
  the same transaction. Keep pending operations until verified server acceptance;
  retries and lost acknowledgements must not duplicate sales, payments, stock
  movements or closing actions. A network success alone is not acceptance.
- When enabled local SQL is ready, supported Electron writes must await that
  local transaction before reporting success or uploading the business record.
  The uploader reads committed pending evidence through the existing coordinator.
  Preserve the explicit commit target and the approved unavailable-SQL fallback;
  an actual local write failure must remain a failure rather than silently
  switching the operation to the cloud.
- With a native bridge, treat unreadable, malformed, recovering or enabled-but-unready
  local SQL state as a blocked supported write, never as an empty/unconfigured database. Choose
  the existing central writer only through the verified SQL-disabled state or
  existing web, Management and approved online-session routes. A verified local
  route with a missing native writer requires retry/update, not a cloud fallback.
- For store-rule changes, the existing native edit queue owns the supported
  `block_shift_close_on_hold` and `max_drawer_cash_limit` patches while online as
  well as offline. Preserve exact decimal values, expected revisions, stable
  operation IDs and uncertain-response/context fences. Other or mixed rule
  edits retain the authorized central workflow and explain that target before
  save. Do not add unsupported native policy or cluster authority implicitly.
- Display bootstrap as preparation. Show protected shift review only for an
  explicit registered shift-domain hold; generic item, stock or count failures
  are not grounds for a financial comparison login. Older async snapshots and
  retries must not overwrite newer readiness or connection state.
- Keep online terminal revocation reads at ten seconds and security wake signals
  immediate. Coalesce successful presence writes to sixty seconds per current
  registration/client, retry failed writes and retain unreported sync progress.
  Never discard all terminal-table signals to reduce idle work. Reuse verified
  empty recovery ranges only within the same serializable transaction; do not
  cache empty/proven state across cycles, identities, pools or protected writes.
- Label equal table counts as counts only. Reserve content verification for the
  actual signature comparison; a zero journal or deferred Membership service
  does not certify every workflow. The [18 November evidence](beta-local-first-recovery-2026-11-18.md)
  separates source/fixture checks from installed offline, restart and hosted
  acceptance. Keep that distinction when updating these rules after a release.

### Native refund authorization

- Require Main-owned, purpose-bound admission for every native refund, including
  direct IPC calls. Recheck the current actor, local receipt, exact amount,
  branch, policy and context inside the refund transaction. Direct authorized
  users do not need an additional approval PIN or override reason. Hosted
  approvals must be verified by Main against the existing authenticated service;
  never extend their precommit expiry or fabricate a local approver audit. Keep credentials
  out of persisted records and retain stable receipt-proven replay after a lost
  reply. New grouped and FIN62 refunds save a separately signed, exact-operation
  approval companion with their original transaction and existing journal.
  Main's current operator key witnesses a verified synced manager PIN; it does
  not impersonate the manager or require that manager to sign in on this PC.
  Follow branch/global Refund approver rules and their existing fallback,
  offline-approval and online-only settings. Direct authority adds no extra PIN.
  Admission handles still expire before commit. A committed companion survives
  normal handle expiry and restart; verify current original-author, reviewer,
  approver and rule authority before first cloud acceptance. An exact previously
  accepted receipt is replayed without another financial effect. Metadata ACKs
  never prove business acceptance. Missing or revoked authority keeps work held.
  Hosted verification supports both a named human Auth session and a valid
  revocable terminal-bound PIN session, through the existing admission policy.
  Keep the verified operations-PC, witness, branch and approval checks; do not
  require password users to establish another PIN session. Reject machine
  identities and unbound or revoked PIN proofs.
  Retain Main's native handle for the same uncertain renderer refund attempt;
  coalesce authorization, save and post-ACK reconciliation. Retry through Main
  and the existing receipt-proven repository path instead of authorizing a new
  refund or bypassing `EALREADY`. Fence transient attempts to the current actor,
  session, branch, receipt amount and database context. Clear them on context
  change; unused expired admission needs fresh explicit approval. This does not
  extend admission expiry or Main's existing replay-retention deadline.
  Receipt confirmation must consult that same bound uncertain attempt before
  requesting fresh UI approval; a background `refunded` flag alone cannot
  confirm it. Keep Main's receipt proof and ordinary first-attempt policy.
  A never-uploaded FIN62 sale/refund uses Main's separately signed creation-date
  witness for refund-age eligibility, with current policy and exact original
  financial facts. Match an existing central date or the new projected row;
  never fabricate a central sale or wait on that row before registering its
  required financial metadata. Grouped/hosted issuance keeps canonical checks.
  Share pure protocol, transport-schema and exact comparison helpers between
  native and hosted verification. Keep Electron persistence/drivers and React
  initialization outside Worker imports; verify the actual Worker boundary
  when changing these shared modules.

### Financial recovery and transfers

- Keep every unaccepted financial transaction's rows under its existing journal
  ownership, including `stock_delta_applied.movement_id`. A held, failed,
  paginated or ambiguously acknowledged transaction must not leak its remaining
  effects through independent Change Tracking uploads. Retain dependent groups
  together, use the registry's actual primary key, and recheck pending ownership
  inside the existing serializable row capture. Only exact business acceptance
  permits the corresponding journal/checkpoint progress.
- Validate machine-protocol field sets with explicit byte ordering, independent
  of the hosted database's locale. Preserve strict fields, types, financial
  bytes and function privileges. Test a real linguistic collation as well as
  ordinary fixtures; do not change the database locale or weaken validation to
  admit a valid event.
  Normalize SQL UUID lookup arguments at the storage boundary without changing
  signed payloads. Historical SHA-derived publication IDs use canonical
  PostgreSQL UUID syntax; their read-only transport field must preserve those
  IDs. Keep command, author, entity and authorization UUID checks unchanged.
- During atomic extended snapshot recovery, preserve an already corrected cash
  receipt only when a later accepted correction in that same hash-verified pin
  proves the exact current full receipt graph, complete item/tender sets and
  immutable cash-birth fields. Retain the existing journal and Change Tracking
  holds; commit correction, stock proof and cursor together. A newer timestamp
  or revision alone never authorizes skipping or replacing a receipt.
- Recover approval for a saved refund by attaching fresh verified evidence to
  its original operation through the existing write/recovery barrier and sync
  coordinator. Never refund again, repeat stock, change signed monetary bytes,
  replace chain history or fabricate an old manager/source signature. Legacy
  FIN62 evidence may use a clearly identified review reference for the exact
  original operation, bound to the source verified now; it is not an invented
  historical refund key. Missing or ambiguous original evidence remains held.
- Transfer drafts use the existing local transaction/journal. Before centrally
  coordinated approval, dispatch, receipt or verification, require Main's current
  stage permission, correct source/destination branch and the existing verified
  final-upload barrier. Recheck the local transfer identity/version after the
  barrier. Retain the draft and give a clear online/pending-upload result when
  the handoff fails; do not submit an action against an unacknowledged dependency.

### Recovery after disconnection

- Pending offline work must survive restart, slow connectivity and long offline
  periods. Change Tracking expiry and history-retention policies must not erase,
  acknowledge or overwrite unsynchronized work. Test expired-history recovery
  separately from normal short-disconnect retries. Do not promise unlimited
  offline operation without checking storage capacity and credential/policy rules.
- Synchronize missing or actually changed facts. Avoid rewriting identical rows,
  advancing versions unnecessarily or restarting completed downloads. Use bounded
  pages and durable progress; only advance a checkpoint after its required data
  and acknowledgement/proof have committed. Revalidate scope and pending changes
  before trusting a saved cursor or recovery plan after a restart.
- Versions and timestamps support concurrency checks; neither the highest version
  nor newest device timestamp alone establishes authority. Preserve original shift
  closings and authorized corrections from web or native terminals. Retained
  legacy work with missing evidence needs explicit recovery provenance; never
  fabricate an original author's signature, accepted receipt or cloud baseline.
  Bind acceptance to the stable operation ID and its verified receipt. A cursor
  is a resume position. Advancing it must not rewrite unchanged rows or bump
  their versions. Preserve existing version fields for compatible concurrency.
- Classify exact matches, missing operations, validated cloud evolution and true
  conflicts before recovery writes. Keep both histories for competing closings
  and require an authorized decision where no safe causal winner can be proved.
  Never fix recovery by resetting registration/checkpoints, clearing pending work,
  weakening branch/author checks or ad-hoc manual copying into production.
  Separately approved, guarded maintenance remains subject to exact-target review.

- An expired upload position can coexist with a different table's hold.
  Keep the first hold and all linked tables visible. Allow a single normal
  retry for an eligible newly arrived journal owner after the page rolls
  back. Revalidate the original scope on either side of the retry.
- Retained shift proof requires a complete lossless six-table comparison.
  A change in UUID letter case alone does not establish a financial
  difference. Preserve competing facts, missing evidence and original
  author intent. Keep the admin comparison reachable for the same branch
  even if another warning arrived last.
- A verified forward status transition or missing catalogue scope proof
  needs the same identity and branch, unchanged other business facts,
  locked local checks and final verification. Do not turn a pending
  request into an accepted approval, change product prices or quantities,
  or infer stock ownership from an expired checkpoint. Operator hints may
  name registered fields only. Never return row values in diagnostics.

### Scope, dependencies and checkpoints

- Apply the same sync rules to every applicable table in normal operation,
  initial setup, offline reconnect, and expired-history recovery. Use the
  existing registry to define each table's authoritative source, supported
  directions, identity, authorized scope, dependencies and deletion policy.
  Declare intentionally local-only or cloud-only tables and excluded columns
  explicitly. Preserve each table's actual branch, cluster, Management and
  private-data boundaries.
  Verify that these match the actual schemas and runtime paths when changing
  sync. Electron saves authorized local work and its outbox in SQL Server
  before upload. Cloud-managed data and accepted web/mobile operations enter
  native replicas through the authorized download path.
- Preserve foreign keys, stable record IDs, exact values and business
  dependencies in both directions. Verify parent and child identities and
  scopes. Apply parent inserts before dependent rows and commit protected
  groups together. Publish local changes only after the group commits. Apply
  permitted deletes in dependency-safe order using the existing tombstone and
  retention rules. If a parent is missing, fetch it within the same authorized
  scope or defer the dependent work. Never disable constraints, invent parents or
  acknowledge an incomplete group to make sync advance. Test missing and
  out-of-order dependencies on both push and pull, including restart and retry.
- For `sale_items`, derive branch scope from the verified `sale_id` to
  `sales.id` to `sales.store_id` relationship. A nullable or blank child
  `branch_id` never makes the item global. Native and hosted bootstrap, feed,
  recovery, detail reads, counts and tombstones must follow that same parent
  scope. At native apply, verify incoming and retained parent bindings inside
  the existing page transaction; a missing or foreign parent keeps the page and
  cursor pending. Hosted readers filter unauthorized candidates before limits.
  Preserve historical child labels instead of rewriting business rows to pass
  a scope check. Other catalogue tables retain their own declared scope rules.
- Use stable row IDs, operation IDs and the table's declared unique keys to
  prevent duplicates in the authoritative transaction. A repeated operation
  for the same confirmed sale bill number reuses that sale and fills only
  verified missing dependencies. A bill number that points to a different
  operation or payload is a conflict. Keep existing invoice uniqueness scopes
  and allow multiple distinct item and payment rows under one valid parent.
- Verify retained records against the authorized scoped snapshot, durable
  operation receipts and saved baselines as applicable. Advance a checkpoint
  only after its required records, dependencies and proof commit. An empty
  pending journal, matching business reference or newer timestamp alone does
  not prove that local work can be replaced, especially after tracking expires.
- Preserve durable evidence tying the exact held-cart revision and the saved
  shift closing to their accepted operations, even after temporary holds or
  history are cleaned up. Recover a verified missing sale, its items and
  payments and complete the matching hold in one local transaction. Remove
  the completed hold from the active list after commit and retain the audit
  history. Apply a dependent shift closure only after its holds are resolved.
  A bill number helps locate the related record; verified branch, operation
  identity and cart evidence establish the link. Keep checkout idempotent and
  keep the existing receipt access scope.

### Verification and retry

- An audit snapshot with its last page durably applied can start the
  next attempt at full scoped verification. Recheck the branch, registration,
  local database, valid history floor, previous checkpoint and pending
  journal owners before advancing. A saved cursor alone proves no equality.
  Compare audit keys in scoped pages during proof. Only restore verified
  missing keys through the locked snapshot writer and recheck the full
  scope after any restore. Never replay an entire application pass merely
  to compare a retained same-key difference. The audit review delay can
  survive an unrelated write only with retained tracking and no changed
  audit keys. Manual verification always performs fresh checks.
  Refresh saved upload counts from the same journal summary as Pending.
  An empty queue still requires content verification.
- A held shift permits independent drawer recovery only when both the
  completed scoped response and the locked local drawer are empty and
  no pending owner exists. A failed read is never proof of zero. Keep
  nonempty drawers behind their parent. Sign-out waits for the same
  session's opening write. A prior receipt remains replayable after closing.

- Review per record in the registered branch. A date groups evidence and
  never selects every record for that day. Keep the two source radios and
  expand/clear actions together. An open or closed status describes the
  saved shift. Leave undecided rows pending and recheck selected records
  under the existing administrator authority before applying them.
- Reconcile eligible missing records by original identity through the
  normal upload journal and authorized downloads. A missing row alone is
  not proof of a new local write. Preserve uncertain deletes and provenance,
  partial graphs, conflicting values and their checkpoints. Do not let
  an independent held comparison prevent other safe downloads. Advance
  a shared position only after verifying coverage of the whole scope.
- Compare authorization and activity amounts at their registered storage
  precision. Show the changed fields to an authorized administrator without
  granting a discount, changing audit records or rewriting a bill. Use
  Approvals for a new decision and Shifts for corrections of final amounts.
  Reject sign-ins on a known closed shift, including an unconfirmed local
  opening that has since closed centrally. Keep verified offline operation.
- For a rejected Windows draft, keep the cart open. Verify the original
  ticket, branch, shift and paid state in the local transaction. An
  unchanged rejected ticket must not loop on autosave. Preserve explicit
  retries and surface unrelated failures. A confirmed shift-join rollback
  invalidates only that provisional session and its dependent sign-out.
  Re-read the current registered scope. Never replay a failed write under
  a new account or extend a staff login proof while waiting for recovery.
  Keep unnumbered receipt correction holds unbound until they reopen.
  An earlier correction retry cannot remove a later bill or shift binding.

- On an Operations till, treat expired `change_history` upload verification
  separately from the completed index download. Compare the exact retained
  facts in resumable pages. Recheck the binding, job, journal, tracking range
  and saved position under lock before advancing. Protect unmatched records
  and pending operations. This comparison cannot acknowledge a journal entry.
- During Windows mirror recovery, only defer an unchanged conflict for a
  bounded interval. A manual check, changed scope or changed local tracking
  position requires fresh verification. Do not reuse a previous success.
- Check all relevant pending uploads for missing operation IDs and failures
  even when only 100 are displayed. Keep references scoped. Identify the
  tables waiting on a hold, including staged work awaiting a shared commit.
  Count them as verified only after the commit succeeds.

- When saved local and cloud records differ without decisive evidence, preserve
  both and show their versions and timestamps to the authorized reviewer.
  Save and audit the decision through the app, then resume scoped recovery.
  If review storage is unavailable, show the exact prerequisite and keep any
  independently verified comparison read-only. Schema upgrades follow separate
  approval.
- Automatically retry transient failures with bounded requests and controlled
  backoff, without overlapping identical work. Display actual upload/download,
  retry, paused, review-required and failed states. Do not hide a failure, report
  "up to date" with pending work, or repeatedly present a recoverable condition as
  an unexplained error. Revoked permissions hold work for review, not silent loss.
  Keep one coordinated recovery attempt per retry cycle and one persistent
  status for an unchanged review hold. Preserve raw diagnostics and manual retry.
- Reuse the exact acceptance receipt for a matching operation on reconnect or
  after a lost reply. Retain unmatched work with its original evidence. A cached
  review hold consumes no upload turn. Allow unrelated eligible stock-history
  work to proceed while that hold backs off without advancing its checkpoint.
- Keep **Needs verification** in the existing Database connection sync view.
  Verify a selected case read-only in Main against the current POS operator,
  registered till, branch and local database. Bound the read and recheck that
  context after waiting for SQL or authority. Show original evidence, queued
  work and the exact saved receipt separately. A metadata receipt never proves
  acceptance of a complete sale. Confirm a stock receipt only against the
  original payload and acknowledged journal. Attach a fresh sale rejection to
  its exact pending operation and scope so it opens the right verification
  case. Keep ordinary retry and authorized corrections in their existing
  application workflows.

## Fleet recovery, checkout and presentation isolation

- When checking an upgraded branch PC, record the installed version,
  backup, registration and pending work before the first reconnect.
  Compare original operation identities and accepted effects after
  reconnect and restart. A zero queue count alone cannot establish
  recovery. Preserve genuine conflicts and confirm a downloaded change
  creates no echo upload. See the [upgrade drill](../TASK_TRACKER.md#windows-releases-and-pending-work-preservation)
  and [WIN-LIVE](../TASK_TRACKER.md#pending-work).
- Keep application tests, updater tests and packaged startup as separate
  release gates. A failing command must prevent publication even when a
  later command would succeed. Review the [Windows failure simulations](../TASK_TRACKER.md#windows-test-failure-propagation).
- Routine recovery must run through the application for every applicable table.
  A PC reconnecting after a short or long offline period must not depend on an
  operator running per-PC history/count SQL. Use the existing durable jobs,
  validated incremental cursors and bounded resumable recovery. Classify missing,
  matching, pending and conflicting facts; counts alone do not prove equality.
- Keep recovery progress bound to the actual database/profile, registration and
  authorized scope. One PC's completion does not certify another PC. Coordinate
  shared workers, use bounded concurrency and staggered retries, and preserve
  pending work through interruption, expired history and lost acknowledgements.
  A feed's maximum allocated sequence alone is not a commit-order snapshot fence.
- Electron business writes remain atomic with their SQL Server pending evidence.
  Web and mobile use their existing platform adapters under the same authorized,
  idempotent operation contracts. Do not introduce a competing queue or force
  desktop storage assumptions onto another platform. Enforce current branch,
  author, approval and permission checks in the authoritative writer.
- Confirm sale/payment success only after the authoritative commit is verified.
  An uncertain response must retry or read back the same operation identity,
  preserving the accepted receipt and preventing a second charge, sale or stock
  deduction. Preserve exact financial evidence, refunds, original shift closings
  and later authorized corrections; a newer clock/version alone cannot replace
  them. Never silently acknowledge unavailable or unverified historical work.
- Graph controls, sorting and presentation changes must not restart business
  synchronization, reset cursors, clear caches/queues, change registration or
  reload the entire application. Grouping/chart-kind changes use confirmed data
  already read; a genuinely new range uses the existing bounded report reader.
  Preserve the navigation and controls, show scoped progress, reject stale
  responses, and hide old protected data on authority/scope changes. Do not weaken
  authentication or completeness gates merely to remove a loading indicator.
- Test short/long offline periods, multiple PCs with different retained work,
  restart/lost-ack retries, concurrent administrator corrections, denied/revoked
  access and the actual platform adapters before claiming recovery complete.
  Keep one-time reviewed schema upgrades separate from normal automatic recovery.

## Electron startup and local SQL readiness

- Start the saved connection during the small launch window. Overlap
  native connection setup with app startup. Reuse the same verified
  profile and connection attempt during restore. Keep routine progress
  there and reserve the database recovery page for actionable problems
  or explicit recovery. Do not require an online response for a permitted
  local startup with verified cached readiness.
- Show the verified native state immediately in Settings. Distinguish
  an outstanding check from a failure. Show latency only after a successful
  sample on the current pool. Invalidate it on disconnect or profile change
  and sample again after reconnect. A partial schema response cannot count
  as success. See [release evidence](../TASK_TRACKER.md#release-index).

- Electron must support its approved offline workflows when the configured local
  SQL database is ready and offline session/policy authority is valid. Loss of
  internet is not loss of local SQL. Keep explicit online-only operations and
  unreadable/unavailable local storage accurately distinguished.
- At normal offline close, finish accepted renderer/native writes and verify
  readable durable pending storage, then close without attempting cloud sync or
  presenting a cloud-synchronization-required dialog. Preserve pending work and
  resume eligible sync on reconnect/restart; do not fabricate cloud acceptance.
- At online close, use existing authorized final-sync policy and bounded retry.
  No pending work closes normally; loss of connectivity returns to safe offline
  closing after local durability checks. Never send anonymous staff operations
  merely to close a signed-out terminal. Local write/storage failure remains a
  real blocker. SQL files alone do not establish this application behavior.

- On normal application startup, automatically restore the enabled, saved local
  SQL Server profile and its vault credentials and open the native connection.
  Do not wait for Settings, staff login or the first sale to begin connecting.
  Keep a visible startup/progress window while this work runs.
- A connected socket is not local trading readiness. Validate the saved target,
  required schema and essential scoped bootstrap through the existing canonical
  startup service before declaring SQL ready for business operations. Preserve
  independent registration, person-session, branch and action-permission checks;
  database readiness grants no user authority.
- Coordinate startup and reconnect through the existing native service and pool.
  Show an actionable failure/retry state and preserve saved settings and pending
  work. Respect operator-disabled SQL and the approved unavailable-SQL online
  fallback; return to local operation only after verified local readiness.
- A normal quit during startup waits for the accepted local SQL validation
  work before tearing down Electron. Record the intentional quit after local
  cleanup without marking the build healthy or counting the quit as a failure.
  Keep genuine failed launches eligible for Safe Mode.
- This rule grants no additional migration, schema/data repair or production
  approval. Missing/unreadable previous SQL configuration must not be interpreted
  as a fresh terminal or proof that no pending transactions exist.
- Distinguish three connection states. Use the configured online database when
  local SQL is intentionally disabled or verified unconfigured. An approved
  online-only session may use the configured online route within its verified
  authority. Enabled SQL that failed, is unreadable or is awaiting recovery
  retains pending work and follows the existing recovery or authorized
  online-session flow. A failed local write stays a failed save.
- Explicit replacement registration may proceed online only through
  native-authorized recovery that seals and preserves the prior binding,
  settings and retained evidence, and holds prior local storage from reopening,
  business writes and synchronization under the replacement identity until its
  recovery is verified. Never turn that hold into an empty-queue acknowledgement
  or silently clear it. Ordinary valid-registration SQL reconnect stays automatic.
- A retained old-local recovery hold must not block authorized read-only SQL
  discovery. After verified replacement activation, permit a separate verified
  fresh current SQL target through the existing Settings authorization. Require
  schema readiness and locked verification of all user tables: only the exact
  migration ledger and unchanged built-in default-group seed may contain rows.
  Pin and recheck physical database identity and current registration/project
  before migration, bootstrap, trading or sync. Retain old profiles, encrypted
  credentials and recovery evidence separately; never relabel old transactions.
  Normal disable keeps current credentials; another registration or arbitrary-
  profile administrative path must not discard or bypass retained current work.
