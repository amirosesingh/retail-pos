# Retail POS

Cross-platform point of sale and shop management for sales, shifts, inventory,
membership, receipts, cash drawers, reporting, Windows terminals, and Android.

## Project instructions and current work

Before making changes, read [AGENTS.md](AGENTS.md),
[project memory](docs/PROJECT_MEMORY.md) and the
[task tracker](docs/TASK_TRACKER.md). They distinguish approved architecture,
current implementation gaps, unfinished work, verification and release approvals.
Normal Operations terminals are branch-locked for every role; management access
is separately scoped. Membership improvements are currently **ON HOLD**.

The [technical master](docs/POS-MASTER-DOCUMENTATION.md) and existing audit reports
remain references; their historical versions and completion labels are not proof
of a later build. Check the Git root, branch and commit before editing a worktree.

The [documentation map](AGENTS.md#where-to-read-and-record-changes) explains
where to record updates. Find operator behavior in the
[workflow rules](docs/pos-workflow-rules.md), offline and recovery requirements
in the [synchronization rules](docs/database/pos-sync-rules.md) and planned
improvements in the [feature checklist](docs/POS_FEATURE_CHECKLIST.md).
Check the [release index](docs/TASK_TRACKER.md#release-index) for shipped
versions and the [pending work list](docs/TASK_TRACKER.md#pending-work)
for the next checks, including those that require a registered till.

## Development

The sideloaded iPhone beta build and self-hosted OTA instructions are in
[docs/ios-ota.md](docs/ios-ota.md). Building an IPA does not publish an update.

Use Node.js 24.21.0 and npm 11.4.2.

```sh
npm install
npm run dev
```

Validation before release:

```sh
npx tsc --noEmit
npm test
npm run lint
npm run build
```

Supabase is resolved through the operator-configured runtime connection. Device
packages intentionally do not embed web deployment credentials.
