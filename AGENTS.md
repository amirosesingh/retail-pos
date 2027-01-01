# Retail POS agent instructions

Start with [session startup](#required-project-memory-and-session-startup)
and [controlled work](#controlled-audit-and-implementation). Check the
latest owner instruction, actual checkout and open work before editing.
The linked workflow and synchronization rules are **mandatory** for every
affected path, including shared dependencies. Read all applicable sections
before implementation or review.

For a handoff, start with [pending work](docs/TASK_TRACKER.md#pending-work)
and [release evidence](docs/TASK_TRACKER.md#current-handoff-and-release-evidence).
The [release index](docs/TASK_TRACKER.md#release-index) distinguishes shipped
changes from outstanding device checks. Use the latest dated decision for
the same task. A historical approval applies only to its original scope.
For checkout, use the [register guide](docs/pos-workflow-rules.md#selling-checkout-receipts-and-shifts).
For Windows startup, use [local SQL readiness](docs/database/pos-sync-rules.md#electron-startup-and-local-sql-readiness).
For reports, check [which screens use saved rules](docs/pos-workflow-rules.md#report-coverage)
and [which Excel sheet is being imported](docs/pos-workflow-rules.md#separate-intake-transfers-and-recounts).

## Where to read and record changes

| What changed | Where to maintain it |
| --- | --- |
| How agents work, approvals and safeguards across the project | This file. Keep one entry point. |
| An owner decision and why it supersedes an earlier one | [Project memory](docs/PROJECT_MEMORY.md) |
| A request, approval limit, defect, test result, blocker, next step or release | [Task tracker](docs/TASK_TRACKER.md) |
| A recommended feature and its Beta acceptance | [Feature checklist](docs/POS_FEATURE_CHECKLIST.md) |
| Pages, permissions, branches, stock, reports and pricing | [Workflow rules](docs/pos-workflow-rules.md#workflow-index) |
| Offline writes, updates, recovery, refunds and local SQL readiness | [Synchronization rules](docs/database/pos-sync-rules.md) |
| Planned sync architecture and rollout stages | [Implementation plan](docs/database/pos-sync-implementation-plan.md) and [roadmap](docs/database/pos-sync-implementation-roadmap.md) |

Write the detail once and link to it. For example, a change to transfer
eligibility belongs in the workflow rules. Record the owner's reason in
memory and the actual tests and rollout in the tracker. Update this file
only if the general instructions or the reading map change.

## Required project memory and session startup

- Before development, read [PROJECT_MEMORY.md](docs/PROJECT_MEMORY.md) and
  [TASK_TRACKER.md](docs/TASK_TRACKER.md), including the active approval boundary,
  unresolved findings, on-hold work and latest owner decisions. Follow their
  links to the relevant technical references; historical audit reports are
  evidence for their recorded revision, not proof of the current system.
- Verify the absolute Git root, branch, HEAD, version metadata and working-tree
  changes before editing. This repository has multiple worktrees, including
  older release checkouts. Never select a checkout by its folder name or version
  label alone, reset someone else's work, or copy older source over newer work.
- For a local Production update, compare the original checkout with GitHub
  main, the release tag and the deployed web client separately. Preserve local
  edits and untracked files, reconcile overlapping documentation and verify
  the application diff afterward. Record any gaps in the tracker. A local
  update grants no authority to publish or modify a database.
- At handoff, compare the [release index](docs/TASK_TRACKER.md#release-index)
  with the tag, deployed web client and last published installers separately.
  Reconcile newer evidence from other worktrees with the pending list. Keep
  private observations local and link the shared result once. A shipped fix
  can still require [device verification](docs/TASK_TRACKER.md#pending-work).
- Reuse existing instructions and technical documents. Preserve applicable
  rules and explain any targeted correction. Do not create competing trackers.
- New owner instructions and corrections must be recorded in the tracker before
  dependent implementation, with acceptance criteria, affected scopes and any
  superseded decision. Update approved decisions in project memory. If authority
  or intent is unclear, retain a pending clarification and continue independent
  authorized work; never silently invent a business rule.
- Preserve every unfinished task across interruptions, pauses, handoffs and
  context compaction. Maintain a current next step and evidence. Report task
  starts, entry into verification, completions and blockers with one concise
  status update per meaningful transition (completed / working / pending).
  Avoid repeating unchanged status. Do not discard tasks because a newer request
  arrives unless the owner cancels or supersedes them.
- Keep implemented work separate from verified work. Record revision, test
  command/result, environment and unverified behavior. A visible page, enabled
  checkbox, source assertion, build, merged PR or published installer alone is
  not end-to-end verification. Track database application, merge, deployment
  and publication separately. Link the current release evidence in the
  relevant tracker entry or PR and retain dated reports as historical evidence.
- Record the hosted project/patch, installed version and tested source SHA
  independently. A hosted repair does not certify an older installed client.
  Trace installed sync acceptance through the requested UI action, local SQL
  commit and durable pending evidence, then authorized cloud acceptance and
  read-back of the same operation/record and branch. Check a cloud-origin change
  reaching local SQL without an upload echo when verifying two-way behavior.
  Distinguish local-database checks from an actual network-disconnected or
  restart test. Preserve unobserved steps as pending and keep each result scoped
  to its tested workflow. See the [17 November beta smoke evidence](docs/database/beta-sync-smoke-2026-11-17.md);
  that report is revision-specific evidence, not blanket POS certification.
- Build financial smoke fixtures through the actual domain builder/API and
  validate their required evidence before saving test money. Preserve the exact
  owned database, operation and sealed keys on unexpected failure so a fresh
  process can resume them. Never rewrite saved financial facts, clear pending
  work or relax production validation to repair an incomplete test fixture.

## Code Review Rules

- Before work, read the full on-disk AGENTS.md if the supplied instructions
  end early. Follow Required project memory and session startup, Controlled
  audit and implementation, and the rules for the affected workflows below.
- Separate investigation, authorized fixes and final review. A review request
  alone authorizes no fixes. For a broad review, track the modules and platforms
  checked and the gaps in [TASK_TRACKER.md](docs/TASK_TRACKER.md).
- Prioritize lost or duplicate sales, wrong money or stock, access violations
  and lost offline work. For each finding give impact, file and line, trigger,
  expected and actual behavior, and sanitized evidence. Label unconfirmed risks.
- Compare relevant lint, type, test, build, dependency and runtime warnings
  with the baseline under the same conditions. Separate new, existing and
  intermittent warnings. Trace their cause and record unresolved ones with a
  next step. Never silence diagnostics or weaken checks to obtain a pass.
- When a release step runs several native commands, inspect each test
  summary and exit status. A later command can mask an earlier failure.
  Record the failing case, revision, rerun and any remaining uncertainty
  in the tracker. Investigate the cause before relying on the result.
- For each approved fix reproduce the failure safely, add a regression test
  that fails before and passes after when feasible, and verify the affected
  workflow. If reproduction or automation is unavailable, describe the gap.
  Review the final diff separately for unintended changes and rerun affected
  checks. Report what remains untested even when all executed checks pass.

## Controlled audit and implementation

- Membership is **ON HOLD**. Do not redesign, activate or modify it. A confirmed
  critical shared dependency requires the owner's approval before any Membership
  change; do not treat general stabilization approval as that exception.
- Read the tracker's current scope and approval boundaries. Older batch approvals
  remain historical evidence for the work they name.
- Investigate first and present confirmed defects separately from suspected
  risks and unverified behavior. Identify the recoverable baseline, affected
  dependencies and focused verification for the approved work. Follow the
  approved-scope autonomy rule for routine implementation and tests. Obtain
  separate approval for scope changes and protected actions.
- Preserve unrelated behavior and existing permission grants/denials. Never
  bypass authorization, widen access or silently change operator settings to
  make a test pass. Keep UI-only changes separate from financial/access changes
  and avoid unnecessary refactoring. Scope expansion requires owner approval.
- Use isolated fixtures/development databases for financial, stock, security and
  failure tests. Never perform destructive tests against real business data or
  apply production schema/data changes without explicit approval and reviewed
  migrations. A beta connection label does not prove database isolation.
- Require both allowed and denied cases for branch/warehouse access, direct
  routes/APIs, permissions, revoked/stale sessions and offline/reconnect/retry.
  The eight mandatory terminal scenarios are in PROJECT_MEMORY.md. Test the
  installed IPC wrapper and complete workflow, not just a helper in isolation.
- Audit modules, subpages, popups, settings persistence and shared dependencies.
  Use agents for independent bounded audits/reviews when requested; give each
  an explicit scope and write authority, reconcile results, and keep one owner
  per edited file. An agent report is not verification by itself.
- UI must be minimal, responsive, readable and practical on desktop/tablet/mobile.
  Give each setting/field responsibility one clear management home; verify actual
  consumers before consolidating duplicate editors. Preserve distinct scopes and
  workflows, use links to shared controls, and retain necessary business fields.
  Preserve essential business information; use compact rows/cards or expandable
  detail rather than squeezing desktop tables into phones. Check actual renders,
  accessible labels, keyboard/touch use, numeric wrapping, loading/empty/error
  states and permission-hidden layout reflow. Report unavailable device checks.
- After each batch inspect the final diff and report files changed, corrected
  defects, executed checks/results, remaining risks, unverified behavior and
  recovery instructions. Do not claim a full system or security scan passed
  unless its requested scope was actually completed.

## Approved-scope autonomy and release evidence

- Continue routine implementation, relevant tests, agent review and beta PR updates
  within an approved batch without repeatedly requesting the same permission.
  Ask only for missing business decisions, materially new scope or a separately
  protected action. Approval is not implied by elapsed time or a passing test.
- Keep focused fixes in separate beta PRs with current heads and honest status.
  Do not call a classifier, prepared migration, passing CI or published installer
  a completed end-to-end recovery. Track implementation, regression tests, beta
  acceptance, database application and production publication separately.
- Preserve the existing exact-target database and specific production-promotion
  approval requirements. General instructions to finish quickly do not authorize
  live data repairs, billing changes, security bypasses or unreviewed releases.

## Application-owned data changes

- Create, edit, delete, import, correct, reconcile, restore and backfill records
  through authorized application workflows or their existing service interfaces.
  The application owns scope, permissions, validation, atomic writes, retries,
  synchronization and audit evidence. Apply this rule to Supabase and local
  SQL Server, including Beta and saved operator profiles.
- Limit SQL migrations to reviewed schema changes that preserve existing records.
  Use read-only SQL for live diagnostics. Handle seeding, backfills, repairs
  and test enrollment through the application. If the application lacks the
  operation, implement and verify the authorized workflow before changing records.
- Use synthetic transactions through the normal UI or approved application
  interfaces for hosted smoke tests. Verify the expected effects through the
  app and read-only database checks. Keep direct fixture setup confined to
  disposable databases owned by automated tests.

## Controlling POS architecture: branch-locked normal terminals

- A normal/Operations Electron or mobile POS terminal is registered to one
  specific branch. Every user, including an administrator or manager with wider
  account permissions, remains restricted to that terminal's branch. There is
  no ordinary branch-switching operation on that terminal.
- Enforce that restriction on backend reads/writes, direct APIs/RPCs, Electron
  IPC, local SQL/offline operations, caches and synchronization. Hiding a
  selector is insufficient. Resolve branch identity from verified registration
  and session state, never an untrusted renderer/request field. Omitting a
  request token must not discard a persisted terminal binding.
- Management device type, registered branch, account-authorized scope, role,
  action permission and selected view are distinct. Management terminals may
  select only authorized branches; their type or a NULL branch never grants all
  data. Do not apply an Operations lock to an authorized management device.
- Web management uses browser authentication, not native terminal registration.
  Inspect the existing temporary registration, pairing and activation flows for
  both Electron and mobile, including Operations versus Management, before
  proposing related authorization changes. Do not duplicate or retire them
  merely because their purpose is unclear.
- Warehouse permissions and picking remain subordinate to a normal terminal's
  branch. Another branch's protected warehouses or inventory require an
  explicitly approved cross-branch workflow. Do not infer an independent
  warehouse ACL or new access entitlement from the location hierarchy.
- Preserve the approved DEC-48 exception in project memory: a normal terminal
  may view positive available stock at other active locations in its own cluster
  through the authorized availability workflow. This grants no operating-branch
  switch, other-branch write access or cross-cluster catalogue visibility. SKU
  allocation remains global; per-location quantities remain distinct.
- Shared physical SQL storage grants no shared access. Management replication
  stores only its configured authorized scope. Preserve original business,
  branch, warehouse, terminal and user attribution where applicable through
  writes, reconnects, retries and synchronization; never relabel pending work.
- Branch reassignment requires a separate authorized administrative process,
  audit logging and safe handling of pending/failed/conflicted transactions.
  Ordinary session adoption or renderer activation mirroring is not reassignment.
- Preserve cluster catalogue boundaries and approved transfer rules. A broader
  management view does not authorize merging catalogues or stock ownership.

## Approved page workflows, staff permissions and Settings

- Follow the owner-approved [POS workflow rules](docs/pos-workflow-rules.md)
  before changing terminal/login behavior, staff permissions, any Settings
  subpage, Home, Selling, Inventory or related operational workflows. The
  reference includes T1–T24, S1–S14 and the page/action responsibilities.
  These are requirements, not evidence that the current implementation passes.

For branch or permission changes also read the [scope matrix](docs/pos-workflow-rules.md#cluster-and-branch-rules)
and [eight terminal cases](docs/PROJECT_MEMORY.md#mandatory-terminal-acceptance-matrix).
For stock, sales and reporting preserve the original transaction, actual
stock, complete financial totals and audit evidence. Follow the
[stock and reporting rules](docs/pos-workflow-rules.md#inventory-and-reporting)
for filtered management views, imports, historical exports and counts.

## Synchronization and offline work

Read the [synchronization rules](docs/database/pos-sync-rules.md) for
checkout, financial operations, registration, local SQL, startup,
installation, synchronization, recovery and UI changes that can trigger them.
Keep local writes and pending evidence atomic. Preserve unsent work, original
identities and scope through retries, updates and expired history. Never reset
a queue, registration or checkpoint to clear an error. Require verified
acceptance before acknowledging work. Keep conflicting versions for authorized
review. See also [offline closing](docs/pos-workflow-rules.md#electron-offline-operation-and-closing).

## Database calls, imports and historical evidence

- Resolve database/backend configuration from the existing trusted operator or
  hosting configuration. Preserve terminal identity, branch/warehouse/cluster
  scope and current authorization on every affected online, local and offline
  path. Do not fall back to another database or untrusted request identity.
- Parameterize SQL values and restrict dynamic identifiers to the reviewed
  schema/registry. Use the configured connection pool with bounded concurrency;
  avoid duplicate in-flight reads and unnecessary polling. A terminal is not
  equivalent to one physical PostgreSQL connection. Do not change pool limits,
  operator connection settings or billing to conceal a query/sync defect.
- Use exactly one transaction owner for a migration execution path. Inspect and
  test the provider/tool wrapper before submitting SQL containing BEGIN/COMMIT.
  Prepare tool-compatible, hash-pinned payloads with rollback and ledger-failure
  checks; never silently strip owner-approved bytes. Changed protected payloads
  require renewed exact-file approval. Verify source, grants and ledger before
  responding to transaction warnings; do not blindly reapply a committed upgrade.
- Preserve timeout/network errors separately from authentication/permission
  denials and business conflicts. Do not count connectivity failures as wrong PIN
  attempts or substitute empty/default settings as successfully loaded data.
  Block edits based on unverified safety defaults; preserve verified offline
  cached/pending settings according to existing policy.
  Upgrades must not silently replace previously matched offline operating rules
  with defaults. Preserve a safe read-only legacy transition until connection
  binding is verified; never use it to enable new privileges or unsupported rules.
- Preserve the original failure code, available primary SQL error number,
  registered table and safe operation phase through driver, coordinator and
  lifecycle wrappers. A generic `3621` or `ESYNC` must not replace an available
  cause. Keep SQL Server and hosted Data API failures distinguishable. Forward
  only allowlisted diagnostic fields; keep credentials, requests and row payloads
  out of diagnostics.

Follow [spreadsheet and historical export rules](docs/pos-workflow-rules.md#spreadsheet-imports-and-historical-exports)
before changing import, report or export behavior.

## Supabase configuration (do not regress)

`supabaseConfig()` in `src/lib/external-supabase-config.ts` is the single
resolver for the Supabase URL and publishable key. On a till or phone the
values come only from Settings → Database & Cloud Connection, sealed in the
Electron OS vault (DPAPI) or the Android Keystore and applied through
`setTerminalSupabaseOverride()`. The web deployment supplies them through
hosting variables printed into the page.

Legacy generated clients (`client.ts`, `client.server.ts`,
`auth-middleware.ts`, and `auth-attacher.ts`) must not be reintroduced or
registered in `src/start.ts`. They bypass the runtime operator configuration
that device builds require. The guard lives in
`src/lib/__tests__/own-database.security.test.ts`.

## Beta-first changes and production approval

- Start feature/fix branches from the current `beta` branch and open PRs into
  `beta`. Test changes there before proposing production promotion.
- Prefix beta PR titles with `[BETA]` and label them `beta`. Prefix PRs into
  `main` with `[PRODUCTION]`, label them `production`, and mark unapproved
  promotions `awaiting-owner-approval`.
- Promote tested changes with a separate `beta` → `main` PR. Never push,
  merge, or enable auto-merge into `main` without the owner's explicit approval
  for that specific promotion. Previous approvals and passing checks are not
  permission to promote new changes. Never assert approval on the owner's behalf.
- Keep Cloudflare beta websites live on beta pushes and keep checks automatic.
  Accumulate Android/Windows changes on beta; publish their paired beta installers
  only after the owner explicitly says “Publish beta now”. Do not create a
  `beta-publish-YYYYMMDD-HHMMSS` tag or dispatch the beta-release workflow without
  that request. Implementing or merging a fix is not publication approval.
- Preserve existing functionality, branch restrictions, permissions, and
  operator-managed database configuration. PR labels do not grant access or
  authorize production deployment.

## Automatic Beta integration and verified promotion

- Treat an authorized, independently reviewable Beta PR as ready only when the
  feature is complete, its normal workflow is verified, and the applicable
  regression checks and evidence for shared features are recorded. Keep
  unfinished PRs open and track what remains.
- Verify the latest results for every applicable GitHub Actions job and
  external check on the exact current PR head, including checks outside the
  required list. A missing expected check, a pending run, a failure, a
  cancellation, a timeout, or an unexpected skip blocks the merge. An
  intentionally disabled or inapplicable check may be skipped. Fix or
  diagnose failures and verify the next completed run. Recheck after head
  changes and review the diff against current Beta before merging.
- When the feature and its checks are ready, merge the exact reviewed head
  automatically into `beta` during the task without asking for another merge
  confirmation or waiting for an unrelated batch. Reconcile changes to the
  destination while preserving both intended behaviors, then verify the
  merged result. Apply this automatic merge rule to PRs targeting `beta` only.
- Merge only the changed feature and necessary reviewed dependencies; never
  replace the repository or overwrite newer features with an older checkout.
  Keep each unfinished or failed item tracked separately, with a next step.
- Verify the deployed beta's affected end-to-end workflows before promotion;
  passing CI, a visible page or one successful request is insufficient. Keep
  production promotion ready as beta progresses rather than letting it drift.
  Promote through a separate `beta` to `main` PR after required beta acceptance
  and the owner's explicit approval for that specific promotion. This rule
  does not waive production, database, billing or installer-release approvals.

## Scoped PR changes and regression protection — beta and production

- Creating, updating or merging a PR must preserve existing features. Include
  only the approved feature/fix changes and their necessary reviewed dependencies;
  do not replace a checkout/repository, copy older source over newer code, stage
  every local file, or bundle unrelated edits/refactoring.
- Compare against the latest destination branch, inspect the final file/content
  diff and resolve conflicts by preserving both intended behaviors. A particular
  Git merge method does not guarantee correctness. Never treat a clean merge as
  proof that workflows, permissions or data integrity still work.
- Before merge, run relevant regression checks for the changed feature and its
  shared dependencies, including applicable checkout/receipt, authorization,
  branch/cluster, offline/sync and platform paths. Require passing checks on the
  exact reviewed head; document limits instead of claiming untested behavior is
  preserved. Keep a recoverable baseline and a targeted rollback path.
- If a necessary correction expands the approved scope, obtain owner approval
  first. These rules apply equally to beta and production PRs and do not replace
  the separate explicit approval required for each production promotion.

## iOS signing key preservation

- Preserve the existing iOS signing/OTA private key in `.ota-private/manifest-ed25519.pem` and any operator-supplied signing credentials. Never delete or rotate them during checkout, build, installer, or version cleanup.
- Keep private keys ignored by Git and out of commits, logs, PRs, and published artifacts. Verify an existing key matches `ios-ota.public.json` before using it; do not generate a replacement without an explicit owner request.
