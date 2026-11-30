## Destination

- Fixes/features: base `beta`, title `[BETA] …`, label `beta`.
- Tested production promotion: base `main`, head `beta`, title
  `[PRODUCTION] …`, labels `production` and `awaiting-owner-approval`.

## Change and validation

Describe the problem, resulting behavior, and relevant checks. Confirm that
permissions, branch restrictions, linked features and database configuration
continue to work.

## Beta merge only

- [ ] The feature is complete, with evidence from its normal workflow and
  applicable regression tests.
- [ ] Every applicable CI and external check has passed on the exact current
  PR commit. Any unfinished or failing check keeps the PR open.

Once both conditions are verified, the agent merges the PR into Beta
automatically and verifies the result.

## Production promotion only

- [ ] Tested in beta.
- [ ] The owner explicitly approved this specific promotion.

Record the owner's approval reference before merging. Green checks, labels and
previous approvals do not authorize merging into `main`. Do not enable auto-merge.
