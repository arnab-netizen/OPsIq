# OpsIQ Master Remediation Ledger

Created 2026-11-18 on branch `claude/fervent-sagan-282hv6`. Statuses: VERIFIED_COMPLETE, IMPLEMENTED_NOT_VERIFIED,
PARTIALLY_COMPLETE, BLOCKED_EXTERNAL, BLOCKED_AUTHORIZATION, FAILED, NOT_STARTED, NOT_APPLICABLE.
Historical reports are leads, not facts. Every row below was observed on 2026-11-18 unless marked otherwise.

## Baseline (observed)

| Item | Value | Source |
|---|---|---|
| main SHA | `2d2d57b5e5f0914ead92232634b9077f9838a010` (PR #681) | `git fetch`, local HEAD equals origin/main |
| Last READY production deploy | `dpl_FoU8kC4FtsDjASA8zNd2fxA9EX9X` = `37370e28` (PR #675) | Vercel `list_deployments` |
| Production deploys since | 6 consecutive `ERROR`: #678 `857826e0`, #679 `09198d97`, #680 `8a1786b7`, #673 `9d848aaf` (x2, incl. `dpl_EKvCFjPwa4XroZWLZCR3aoEDBU34`), #681 `2d2d57b5` (`dpl_DGatR1E5eF6j8YYxuZUbAMFGnVxv`) | Vercel |
| Open PRs | 20 (#653/#650/#638/#636 drafts; #631 and ~14 dependabot PRs) | GitHub |
| Latest main workflow run | `44257904842` "Google Search Console - Scheduled Ingestion": `failure` at `2d2d57b` | GitHub Actions |
| Neon projects | 10. Production is likely `OPSIQ NEW` (`patient-lake-61323111`), the only project with `active_time` > 0 (67,867 s) | Neon |

## P0-A Production deployment and runtime-role grants

Root cause (confirmed from Vercel build log for `dpl_DGatR1E5eF6j8YYxuZUbAMFGnVxv`):
`npm run build` runs `scripts/release/production-migration-gate.mjs`. It passes `MIGRATIONS_CURRENT`, then fails with
`BLOCKED: the runtime role cannot read 1 application table(s): search_console_metrics`.
A migration (#678) added `search_console_metrics`, and `opsiq_app` was never granted access. The gate is working as designed.
Every deploy after #678 inherits the same missing grant, so #679, #680, #673 and #681 all fail the same way.
This is a single root-cause class: 1 table, 6 failed deployments.

Required fix: run the governed `Reconcile Runtime Role` workflow (`.github/workflows/reconcile-runtime-role.yml`, added by #681):
DISCOVER, then DRY_RUN, then APPLY with the exact confirm phrase, then redeploy main.

Status: BLOCKED_AUTHORIZATION. Attempted `workflow_dispatch` (mode DISCOVER, `expected_main_sha=2d2d57b5...`) failed with
`403 Resource not accessible by integration`. This session's GitHub integration lacks `actions: write`, so it can't dispatch
the workflow. The workflow also runs in the `production-operator` environment, which may require a reviewer. That is a
second manual dependency, not yet verifiable without repo-settings access.
The gate was not bypassed.

Unconfirmed prerequisite: the exact production DIRECT host to pass as `expected_database_host`. The Neon project's
read-write endpoints are `ep-empty-sky-ay1e6c27` (default branch, active now) and `ep-rough-tooth-ayo6ye8l` (second branch
from 2026-09-01). The Vercel `DATABASE_URL` host is the authority; I did not read it because decrypting env values was not requested.

## Manual-dependency inventory (initial; incomplete)

| Dependency | Evidence | Proposed automated replacement | Status |
|---|---|---|---|
| Reconcile workflow is dispatch-only | workflow header | Run reconcile automatically (a gated job) after `migrate-production` when the grant diff is non-empty | NOT_STARTED |
| `production-operator` environment approval | workflow `environment:` | Replace with automated exact-SHA and CI-green gates, only if the repo settings allow | NOT_STARTED (settings not readable here) |
| Agent GitHub integration lacks `actions:write` | 403 above | Grant `actions:write` to the integration or GitHub App | BLOCKED_AUTHORIZATION |
| Claude Code allowlist (`.claude/settings.json`) | file | Add read-only `gh`/CI-inspection and scoped entries | NOT_STARTED |
| Dependabot PR backlog (#456-#469, #631) | PR list | Auto-merge only after required checks pass | NOT_STARTED |

## Other requirement areas

Every area below is NOT_STARTED in this session unless noted.

- Neon: NOT_STARTED beyond inventory. Nine non-production projects, several stale. Do not delete without dependency checks.
- Backups and R2: NOT_STARTED. Restore rehearsal is unproven.
- Full-suite regression (1,909 files / 40,974 tests): not re-run in this session.
- GSC ingestion: failing. The `44257904842` failure is probably the same missing grant, but it is unverified.
- QuickBooks (PR #636 is still draft), analytics, acquisition, Paddle, Product Hunt launch (2026-11-20): NOT_STARTED.

## Next executable task

1. Obtain `actions:write` for the integration, or have the owner dispatch DISCOVER then DRY_RUN then APPLY for `expected_main_sha`.
2. Redeploy main and verify the production SHA.
3. Read the failure log of GSC run `44257904842` to confirm the shared root cause.
4. Add a CI check that fails when a migration adds a table without a matching grant, so this cannot recur unnoticed.

## Update 2026-11-18 (session 2)

Observed, not assumed:

- main is still `2d2d57b5e5f0914ead92232634b9077f9838a010`. Production is still not serving it: the latest production deploy is `dpl_DGatR1E5eF6j8YYxuZUbAMFGnVxv` (`ERROR`), and the last `READY` is still `dpl_FoU8kC4FtsDjASA8zNd2fxA9EX9X` (`37370e28`).
- **403 identity.** Both the GitHub MCP and the `gh` CLI return `Resource not accessible by integration` on `POST .../workflows/reconcile-runtime-role.yml/dispatches`.
  That wording is GitHub's response to a GitHub App installation token that lacks the `actions: write` permission.
  - It is not Claude Code tool approval: the call is issued and answered by GitHub.
  - It is not branch protection or environment approval: those apply after a run exists.
  - The same identity can read the repo (`admin: true`) and push to the feature branch, so authentication and `contents` write are fine.
  - `gh`'s `GH_TOKEN` is reported invalid by `gh auth status` (a proxy-managed placeholder), and the sandbox proxy blocks other API paths, e.g. `/environments`, so I couldn't read environment protection rules.
- **Search Console ingestion (run `44257904842`) is a different root cause.** The failing step is "Preflight check - required secrets/config exist": `DATABASE_URL is missing or empty`.
  - The GitHub secret for the GSC ingestion DB URL is unset or empty.
  - The `WORKLOAD_IDENTITY_PROVIDER` and `SERVICE_ACCOUNT` values are present.
  - This is `BLOCKED_AUTHORIZATION`: the secret needs a value, and the `opsiq_gsc_ingestion` role credential must come from the owner's secure path. I have not read or printed any credential.
  - Fixing the grant alone will not fix GSC ingestion.
- **Production DB identity** is still unconfirmed. The workflow's exact-host gate is the correct place to confirm it, and it needs dispatch access.

Implemented (verified locally on a disposable PostgreSQL 16, not on production):

1. Test: `src/__tests__/privacy-erasure/runtime-role.db.test.ts` has a new test, "ORIGINAL DEFECT (search_console_metrics)".
   - On the real migration chain (`prisma migrate deploy`, 262 public tables) it revokes the runtime grants on `search_console_metrics`.
   - It asserts the runtime gets `permission denied`, the verifier returns `FAIL` with `grant_gap_tables == ["search_console_metrics"]` (exactly that table), one reconcile repairs it, and a second apply changes no ACL.
   - It also asserts the runtime still has no DDL and no access to `privacy_erasure_requests`.
   - Result: `vitest run runtime-role.db.test.ts`, 20/20 pass.
   - This test runs in the existing CI job "Runtime least-privilege role DB proof".
2. Structural fix: `.github/workflows/migrate-production.yml` (MAIN mode) now runs a blocking "Reconcile runtime role grants" step after post-migration verification.
   - It uses the same reviewed tool, the same exact-host pin and the same `OPERATOR_DATABASE_URL` secret. It does not create roles or set passwords.
   - It fails the job on a non-PASS apply, unparseable verification, or a remaining grant gap.
   - The Vercel redeploy hook now requires `RUNTIME_ROLE_RECONCILED=true`.
   - Test: `src/__tests__/deployment/migrate-workflow-runtime-role-sequencing.test.ts`, 4/4 pass.
   - Regression: `vitest run src/__tests__/deployment src/__tests__/governance/{test-db-isolation-workflows,prisma-mutation-governance}.test.ts` gives 29 files passed, 713 tests passed, 5 skipped.
   - `tsc --noEmit` is clean.
3. NOT verified: the workflow change has never executed. It touches CI security and production credentials, so it needs independent review and the CODEOWNER path before merge. It has not been merged or deployed.

Single owner action that unblocks production, with the exact request:

- Which identity: the Claude GitHub App installation on `arnab-netizen/OPsIq`.
- Permission: Repository permissions, Actions, set to Read and write.
- Where: https://github.com/settings/installations, then Claude, Configure, Permissions, accept the update request.
- After that, the integration can dispatch, rerun and read workflows without further owner steps, and can enable auto-merge on pull requests.
- Still not removed: the `production-operator` environment may require reviewers. That setting is not readable through this proxy (HTTP 403).
  Settings, Environments, `production-operator`: check the required reviewers.
  If it only asks for the owner, replace it with a branch-restriction (main only) so the exact-SHA, host-pin and confirm-phrase gates carry the control.

Not started this session: Neon consumption audit and dependency tracing for the nine inactive projects, backups and restore rehearsal, the full-suite regression run, the open-PR triage, the P1 user-journey and UX audits, QuickBooks, analytics, acquisition and payments. Next: read the production DB identity from Vercel metadata and the Neon branch list, then triage the PR backlog.

## Update 2026-11-18 (session 3): hostile review of PR #682

Findings A-D, each reproduced then fixed in `scripts/release/runtime-role-reconcile-gate.mjs` (`8d4258ea`):

| Finding | Confirmed? | Fix | Test evidence |
|---|---|---|---|
| A. ABSENT role accepted | YES (`SKIPPED_ROLE_ABSENT` and `RUNTIME_ROLE_STATE=ABSENT` could set `RUNTIME_ROLE_RECONCILED=true`) | Production requires `opsiq_app`; ABSENT at pre-verify, apply or post-verify blocks; the gate never creates the role | `runtime-role-reconcile-gate.test.ts` |
| B. Verifier exit status | YES (`set +e`, `\|\| true`) | Exit status must be valid and consistent with the JSON result and the plain token line; null/137/contradictory fail closed | same |
| C. `GRANT_GAP_COUNT=0` insufficient | YES | Post-verify must be PASS + CONFORMING, no failed checks/gap/unclassified, `runtime_owned_objects=0`, `runtime_role_memberships=0`, `public_table_grants_to_public=0`, correct target and phase | same |
| D. Text-only tests | YES | Decision tests plus `[db]` tests that run the real `opsiq-role-cutover.ts` on disposable PG16: missing grant, excess grant (INSERT/DELETE on `_prisma_migrations`, CREATE on schema), reconcile failure, idempotency, stale SHA CLI | 13 gate tests + 4 sequencing tests, all pass (17/17) |

Limits of the evidence:
- The tool's real production target (exact Neon identity) cannot run against local PG, so the `[db]` tests use `--target ci`. Host-mismatch and role-absent are proven against realistic tool transcripts, not live production.
- The GitHub workflow itself has not executed. PR #682's CI result is still to be read.
- Regression: `vitest run src/__tests__/deployment src/__tests__/ci-cd` plus 2 governance files: 41 files passed, 974 tests passed, 51 skipped. `tsc --noEmit` clean.

Finding E (manual dispatch remains): the native release trigger is designed (`docs/opsiq/ci/AUTONOMOUS_RELEASE_PIPELINE_PROPOSAL.md`, draft in `docs/opsiq/ci/proposed/`) but NOT active.
Making a `push`-triggered privileged release reusable broke 6 independent governance tests (`production-secret-isolation`, exact-host, exact-pending). I reverted it rather than edit those controls in the same PR, because a change must not approve itself. It needs its own independently reviewed PR.

Vercel race (verified from deployment `dpl_DGatR1E5eF6j8YYxuZUbAMFGnVxv`): Vercel builds every push to main in parallel, and `production-migration-gate.mjs` fails that build closed, so production keeps the last good deploy. The deploy hook is not SHA-pinned.

GitHub App permissions (official doc, code.claude.com/docs/en/github-actions): the Claude GitHub App DOES request Actions: Read and write and Workflows: Read and write.
The doc states that when the app requests a permission it didn't have before, GitHub asks the account owner to approve it, and the installation keeps its old permissions until then.
So the likely cause of the 403 is a pending permission-update approval on the installation, or an installation that predates those permissions. I could not verify this because the GitHub settings pages are not reachable from this session.
The owner action is: github.com/settings/installations (or the organization's installed-apps page) -> Claude -> accept any pending "updated permissions" request.
If nothing is pending, uninstall and reinstall the app (this re-grants the full current permission set).
docs.github.com is not reachable from this session's network allowlist, so GitHub's own REST docs were not checked.

Search Console ingestion (run `44257904842`), exact requirements from `scheduled-gsc-ingestion.yml`:
- Secret `GSC_INGESTION_DATABASE_URL` in the GitHub Environment `gsc-ingestion` (the workflow job uses `environment: gsc-ingestion`). Repo variables `GSC_WORKLOAD_IDENTITY_PROVIDER` and `GSC_SERVICE_ACCOUNT` are already set.
- It must hold the DIRECT connection string of the dedicated `opsiq_gsc_ingestion` role (SELECT/INSERT/UPDATE on `search_console_metrics` only), never `OPERATOR_DATABASE_URL`.
- Creating the role needs the owner DB credential: `scripts/gsc/opsiq-gsc-ingestion-role.sql`, then set the password interactively and store the URL straight into the secret. Verify with `scripts/gsc-credential-check.sh`. The secret value never goes through chat.
- Whether the role already exists is unknown (read-only inspection needs DB access I don't have).
- GSC ingestion stays `BLOCKED_AUTHORIZATION`.

Still NOT started: Neon dependency tracing, backup/R2/restore rehearsal, full-suite regression, open-PR triage, P1/P2.

## Execution queue (dependency-aware; session 4, 2026-11-18)

Status values: VERIFIED_COMPLETE, IMPLEMENTED_NOT_VERIFIED, PARTIALLY_COMPLETE, BLOCKED_EXTERNAL, BLOCKED_AUTHORIZATION, FAILED, NOT_STARTED.
A blocked task never blocks an unrelated task. "WS" is the workstream from the directive.

| ID | Task | Deps | Status | WS | Evidence | Blocker | Next executable action |
|---|---|---|---|---|---|---|---|
| T01 | Merge PR #682 (privileged CI) | T02 | IMPLEMENTED_NOT_VERIFIED | C | PR #682 head `3f09fc8f`; CI run `44322792446` (earlier head) in progress at last read; mergeable_state `blocked` | No independent approval: the PR author and this session share the identity `arnab-netizen`, so an approval cannot come from this session | Read CI result for the final head; independent reviewer agent report; owner or CODEOWNER approval |
| T02 | Independent review of PR #682 | - | PARTIALLY_COMPLETE | C | Separate-context reviewer agent launched (read-only); its report is not a GitHub approval | none | Apply the findings, push, re-run affected tests |
| T03 | Dispatch DISCOVER/DRY_RUN/APPLY of the reconcile workflow | T01 not required | BLOCKED_AUTHORIZATION | A | Session 4: `rerun_failed_jobs` on run `44257904842` also returned `403 Resource not accessible by integration` (benign probe, no production effect). Effective Actions write is still absent for this session | Session-token permission, not branch protection/environment | One owner-run dispatch (steps in the session 3 section), or restored Actions write |
| T04 | Confirm production DB identity | T03 | NOT_STARTED | A | Candidates only (see session 1); not evidence | Needs the workflow's exact-host gate or Vercel env read | Compare Vercel `DATABASE_URL` host via a secret-bearing workflow output (sanitized) |
| T05 | Redeploy exact SHA and accept | T03,T04 | NOT_STARTED | A | - | - | After APPLY |
| T06 | Ledger-driven release planner (A-C of the review) | - | IMPLEMENTED_NOT_VERIFIED | C | Removed from PR #682 (session 6, one-root-cause-per-PR; the final independent review found a quoted-identifier bypass of its classifier). Preserved on branch `claude/release-reconcile-pipeline` history (commits up to `e9c88623`) for the pipeline PR, where the bypass must be fixed first | not wired into a workflow | Fix the bypass (opaque quoted identifiers before comma/depth splitting, DEFAULT allowlist, always run the destructive check) in the pipeline PR (T08) |
| T07 | Exact-SHA deploy binding (replace the unpinned hook) | T08 | NOT_STARTED | C | Hook is unpinned (verified from the workflow source) | Needs the reviewed PR; Vercel supported mechanisms to be checked against the Vercel docs | Investigate Vercel create-deployment by commit SHA (git source) and `deployment.meta.githubCommitSha` verification |
| T08 | Native event-driven release PR (privileged CI) | T06,T07 | NOT_STARTED | C | Draft in `docs/opsiq/ci/proposed/`; broke 6 governance tests when activated | needs independent review | Author a new trust-model doc; extend (not weaken) the isolation tests; no `secrets: inherit` |
| T09 | Scheduled reconciliation (main vs production SHA, pending migrations, role drift) | T08 | NOT_STARTED | C | - | - | Read-only drift detector first (no secrets beyond the existing read-only checks) |
| T10 | GSC ingestion | secret | BLOCKED_AUTHORIZATION | E | Run `44257904842` fails at preflight: `GSC_INGESTION_DATABASE_URL` empty in environment `gsc-ingestion` | Needs the owner credential to create role `opsiq_gsc_ingestion` | Owner runs `scripts/gsc/opsiq-gsc-ingestion-role.sql`, stores the URL in the environment secret |
| T11 | Neon capacity, dependency tracing | - | PARTIALLY_COMPLETE | A | Inventory in session 1; sub-agent audit in progress | - | Merge agent report into this ledger |
| T12 | Backup, R2, restore rehearsal | - | NOT_STARTED | B | sub-agent audit in progress | - | Merge agent report |
| T13 | Open-PR triage and dependency audit | - | NOT_STARTED | C | sub-agent triage in progress | - | Merge agent report; merge only eligible PRs after checks |
| T14 | Full regression suite | - | NOT_STARTED | C | Not run this session | - | Run with isolated DB (see CI recipe) |
| T15 | P1/P2 (UX, Owner Mode, QuickBooks, analytics, acquisition, Product Hunt 2026-11-20, payments) | - | NOT_STARTED | D/E | - | Product Hunt: provider state unreadable from this session | Needs per-workstream agents |

## Session 4 outcomes (2026-11-18)

**Independent review of PR #682** (separate-context reviewer agent, read-only, against git objects at `5b3d92af`): verdict APPROVE_WITH_CHANGES. It is not a GitHub approval: the PR author and this session share the identity `arnab-netizen`, so only the owner or a CODEOWNER can approve.

| Finding | Severity | Disposition |
|---|---|---|
| 1. Real-tool gate DB proof never ran in CI; test built its own command | MED-HIGH | FIXED: exported `toolInvocation` used by CLI and tests; CI runtime-role step now runs the gate test and fails unless the 3 DB proofs passed (not skipped); stale-SHA CLI test moved out of the `[db]` block |
| 2. Stale-SHA check ran after the migration | MED | FIXED: checked-out SHA must equal `GITHUB_SHA` before any database step; gate keeps its own check as a second layer |
| 3. Merged authorization, contradicting comments, separate concurrency groups | MED (governance) | PARTIALLY FIXED: both production-writing workflows now share group `migrate-production`; comments and summary corrected. OWNER DECISION REMAINS: typing the migrate confirmation now also authorizes the runtime-role reconcile |
| 4. Summary omitted the gate result | LOW-MED | FIXED |
| 5. `PGOPTIONS` read-only may be ignored if the URL carries `options=` | LOW | NOT FIXED: needs `BEGIN READ ONLY` inside `opsiq-role-cutover.ts verify`, a separate PR |
| 6. Workflow-command injection via table names in `::error::` | LOW | FIXED: newlines collapsed, `::` broken |
| 7. Parser took last match over stdout+stderr | LOW | FIXED: stdout only, exactly one result line required |
| 8. Planner `stripSql` bypass (`'--'` hides a DROP; missing DROP INDEX/VIEW etc., UPDATE without WHERE, DO blocks) | INFO | FIXED with a single-pass scanner; 17 of 190 historical migrations are now flagged |

Local verification: `vitest run` deployment, ci-cd and 2 governance files: 990 passed, 50 skipped (DB tests skip without env); with the disposable PG (port 5432): gate + sequencing + planner = 30/30 pass, including the 3 real-tool proofs; `tsc --noEmit` clean. GitHub CI on the final head still to be read.

**Dependency advisories**: PR #683 (`claude/security-npm-audit-fix`): lockfile-only `npm update @sentry/nextjs zod @vercel/functions`, `npm audit --omit=dev` 24 to 17 (critical 1 to 0, high 9 to 6); tsc clean, build exit 0, 1038 tests pass. A blanket `npm audit fix` was tried first and rejected: the build could not resolve `@tailwindcss/postcss`. Remaining 17 need `--force` (major bumps), a separate PR.

**Open PR triage** (agent, read-only; 52 open, not 21; conflict state inferred for most): #631 (security group, CI green at its head, behind main) is the only safe priority; #452/#467/#463 patch bumps need rebase; majors (#465 stripe, #461 js-yaml, #462 @types/node 26, #464/#469 prisma lockstep) need review; #459 only with #457; #682, #636, #638, #650, #311 are owner-gated; 14 stage7 bot PRs (#410-415, #421-428) and old drafts need an owner sweep. Nothing was merged or closed.

**Neon** (agent, read-only; org plan `launch`, a paid usage-based plan, NOT the free tier):
- Production project `OPSIQ NEW` (`patient-lake-61323111`): default branch `br-purple-boat-ayjn6zl6`, 84.7 MB; this billing period 23,656 CU-s (about 6.6 CU-hr) in 1.5 days, far below the plan's included compute.
- The repo's own `CURRENT_MAIN_CLOSURE_REGISTER.md` states `PRODUCTION_PROVEN`: `ep-empty-sky-ay1e6c27`, project `patient-lake-61323111`, branch `br-purple-boat-ayjn6zl6`, citing six convergent sources; `src/infra/production-db-identity.ts` hard-codes the same IDs. This is repo evidence and live Neon default-branch evidence. The remaining inference is that the Vercel runtime `DATABASE_URL` uses it. Still to be confirmed through the workflow's own exact-host gate.
- Production history retention is only 6 h; no snapshot schedule was checked.
- Nine other projects: `Test` is the sanctioned remote test database (KEEP); `OPSIQ`, `Opsiq1`, `shopwithmalini-commerce-intelligence`, `SociOps` need owner review; `QuickBooks Sandbox`, `QBO V1 Sandbox Acceptance PR630`, `Paddle Sandbox PR614`, `zz-DISPOSABLE-retention-test-delete-me` are candidates for owner deletion. None was deleted. `Opsiq1` had a brief compute burst today (07:33Z) from an unidentified source: not referenced anywhere in the repo.
- A disposable branch `restore-proof-pre-beta-gate-disposable` lives in the production project and was active today (14:16Z).

**Backups** (agent, read-only plus local rehearsal):
- The encrypted R2 path exists in code, but run `44120603677` (2026-11-17, manual dispatch) FAILED in 14 s, never read; it has no schedule, and the legacy artifact backup is disabled. So no automated backup is currently running.
- Required secrets/variables (exact names): environment `backup-write`: secrets `BACKUP_DATABASE_URL` (dedicated read-only `opsiq_backup` role), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `MANIFEST_SIGNING_KEY`; variables `AGE_RECIPIENT`, `AGE_ESCROW_RECIPIENT`, `R2_ENDPOINT`, `R2_BUCKET`, `PRODUCTION_QBO_ENABLED`. Environment `backup-recovery`: `R2_READONLY_ACCESS_KEY_ID`, `R2_READONLY_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET`. Whether they exist is unknown from here.
- Local restore rehearsal PASSED on a disposable cluster: plain pg_dump (script flags), then the repo's `restore-database.sh verify`: 262 tables, 615 rows; independent comparison source vs restored identical (tables, indexes, enums, rows, per-table row-count md5). PG16 only; production is PG18, so it is not proven for production.
- The QBO backup gate correctly refuses a whole-database dump while `qbo_*` rows exist (the local test DB has 192): an owner decision is needed for production QBO data.

**Updated queue rows**: T01/T02 as above; T10 `GSC_INGESTION_DATABASE_URL` still `BLOCKED_AUTHORIZATION`; T11 and T12 PARTIALLY_COMPLETE with the reports above; T13 PARTIALLY_COMPLETE (triage done, nothing merged); T14 NOT_STARTED (full suite not run); dispatch probe (`rerun_failed_jobs` on `44257904842`) again returned `403 Resource not accessible by integration`.

## Session 5 (2026-11-18): standing authorization and read-only enforcement

- Owner decision recorded in `docs/opsiq/ci/RUNTIME_ROLE_RECONCILE_AUTHORIZATION.md`: the runtime-role reconcile is authorized as part of an authorized production migration, conditions mapped to enforcement. Independent review and CODEOWNER approval are NOT waived.
- Independently reported GitHub evidence (not re-read by this session): PR #682 head `f9509125` CI run `44327456969` success, "gate-proof tests=15 notPassed=0 dbProofsPassed=3", zero reviews; PR #683 head `e3d201c2` CI run `44326903705` success (its DB verification job was skipped), zero reviews. Both unmerged. `origin/main` is still `2d2d57b5`.
- Read-only enforcement (review finding 5, now FIXED in code): `verifyRoleTopologyReadOnly` runs verification in `BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ`, proves `SHOW transaction_read_only = on` and a write rejected with 25006 before any catalog query, and always rolls back. The `verify` command uses it; the gate requires `facts.read_only_enforced = true`. PGOPTIONS is no longer relied on (URL `options=` overrides it in node-postgres).
- Hostile tests added (`runtime-role-reconcile-gate.test.ts`, all pass on disposable PG16 when run on their own): URL `options=-c default_transaction_read_only=off` plus a session forced read-write cannot defeat it; mode not on; write not rejected; mid-verification failure rolls back and leaves the connection usable; no ACL change from verify; `apply --dry-run` persists nothing; pooled production endpoint refused. Caveat: the two runtime-role DB test files must run sequentially (they share one database and interfere when run in parallel); CI runs them as separate steps.
- Regression: deployment + ci-cd + runtime-role-governance + 2 governance files: 1018 passed, 56 skipped (DB tests skip without env); `tsc --noEmit` clean.

**PR count reconciliation**: the "20 open PRs" in session 1 was an artifact of the first listing call (`perPage=20`, one page), not the real count. The real count is 52 (earlier triage): 14 stage7 evidence-bot PRs (#410-415, #421-428), about 17 Dependabot PRs, a handful of owner-gated drafts (#636, #638, #650, #653) and older drafts/audits, plus #682 and #683.

**Backup failure root cause (run `44120603677`, read in full this session)**: the preflight step failed because ALL eight required `backup-write` values were empty (`DATABASE_URL`, `AGE_RECIPIENT`, `AGE_ESCROW_RECIPIENT`, `R2_ENDPOINT`, `R2_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `MANIFEST_SIGNING_KEY`). The R2 backup environment has never been provisioned. This is `BLOCKED_AUTHORIZATION`; steps are in `docs/opsiq/status/OWNER_SETUP_CONSOLIDATED.md`.

## Session 5 findings (agents, 2026-11-18)

**Migration classifier (hostile audit, replaced).** The earlier keyword scanner flagged 24 (not 17) of 190 migrations and still missed whole classes (DETACH PARTITION, COPY PROGRAM, `UPDATE ... WHERE true`, labelled `DO $$ <<lbl>>`, `ALTER a TYPE` without COLUMN, transaction control, DISABLE TRIGGER, ...). Individual inspection of the 24 flagged: 12 were harmless idempotent patterns; genuinely destructive/incompatible were `20260507_transform_recommendations_schema`, `20260614200257_b12_add_business_condition_fields`, `20260615035700_b15_fix_benchmark_column_types`, `20260725000003_stage3f_entity_workspace_id`, `20260824000001_approval_request_workspace_anchor`, `20260825000001_override_record_workspace_anchor`; `20260628205000_engagement_workspace_required_indexed` and `20261025090000_qbo_governed_privacy_erasure` need human sign-off.
Now `classifyMigration` is a fail-closed ALLOWLIST (additive CREATE TABLE/INDEX/TYPE, ADD COLUMN, ADD CONSTRAINT FK/UNIQUE/CHECK/PK, ALTER TYPE ADD VALUE, COMMENT, pgcrypto); dollar-quoted bodies are opaque; anything else needs authorization. Golden test over the real chain: 159 of 190 auto-approved, 31 named exceptions; 58-statement hostile corpus all blocked (`release-plan.test.ts` 18/18). It is a policy filter, not a compatibility proof (cannot see table size, lock time or old-app writes). No parser dependency added: `libpg-query` (WASM, MIT, tracks PG18, parsed all 190) is an optional CI-only cross-check; `pgsql-ast-parser` failed 8 valid migrations.

**PR #683 audit** (agent; worktree, main tree untouched): lockfile-only; 58 package changes, all inside the dependency closure of `@sentry/nextjs`, `zod`, `@vercel/functions`; 0 unrelated re-resolution; two clean `npm ci` runs give identical `npm ls --all` hashes; no lockfile drift. Notables: `@vercel/oidc` 3.8.4 to 4.0.9 (transitive major; used via `attachDatabasePool` in `src/lib/db.ts`: smoke-test on a Vercel preview), 20 platform optionals lost their `libc` field (check the Vercel build log once). `npm audit --omit=dev`: main 20 (1 critical, 5 high), #683 13 (0 critical, 1 high). Remaining advisories (all build-time or `prisma dev`-only, none reachable in production): `source-map-js` (HIGH, fix 1.2.2 in range), `glob`/`minimatch` (via the Sentry bundler plugin, majors; the plugin does not run because there is no `withSentryConfig`), `hono` (14, override pin 4.12.28 can move to 4.13.19), `@hono/node-server`, `valibot`, `fast-uri`, `@babel/core`. Non-major fixes belong in one follow-up PR, not #683.

**Product Hunt** (agent): NOT VERIFIED. Hosts `opsiq.solutions` and `www.producthunt.com` are outside the session network allowlist. Repo records: launch "NOT_STARTED", Product Hunt asset pack MISSING, legacy pack stale, `public-scope-freeze.ts` marks Product Hunt out of scope, no recorded owner go/no-go, a monitoring routine `trig_01Js9ocvebsuiL2cZQJfKo3d` for 2026-11-20T09:15Z recorded but unproven; a different "OpsIQ" (CCTV safety) already exists on Product Hunt. The cold-email prohibition text was not found in the repo.

**Full regression run, no database env (session 5, local, `npx vitest run` on `534917c59`'s tree)**: 41,233 tests: 37,773 passed, 5 failed, 3,454 skipped (the skipped ones are DB-gated, so this is NOT a full-database result). All 5 failures were one root cause, a test-isolation defect: `src/__tests__/api/signup-control-character-name.db.test.ts` needs the database but was not gated, so the DB-backed rate limiter returned 500 without one. With a disposable PG16 it passes 5/5. Fixed on branch `claude/test-gate-signup-db-test` (one commit, not yet PR'd or merged). The earlier-reported 59 shared-database failures were not reproduced here; a DB-enabled full run is still NOT_STARTED.

## Session 6 (2026-11-19): final review of PR #682 and its disposition

- Ruleset facts (read via API, not assumed): `Protect main` is active with NO bypass actors; `pull_request` rule requires **0** approving reviews, no code-owner review, no last-push approval, review-thread resolution required; required status check is only `branch-protection` (strict up-to-date); merge methods merge/squash/rebase. Repository `allow_auto_merge` is false and the proxy refuses repository-settings writes. So "independent review" is project policy, not a GitHub gate, and PR #682/#683 were mergeable.
- Independent adversarial review of exact head `e9c88623` (separate-context agent): APPROVE_WITH_CHANGES; gate path that is wired is sound (no way found for the gate to return ok wrongly or the redeploy hook to run without it). Required changes, now applied on top of that head: remove the unwired planner/classifier (bypass: `ALTER TABLE "t" ADD COLUMN "(" int, DROP COLUMN "secret";` was approved), correct the contradicting comment and pre-reconcile summary advice, show the gate code in the summary, do not let a failed ROLLBACK mask the original error, assert the workflow-command sanitizer directly. Not applied (noted): reconcile DISCOVER/DRY_RUN share the concurrency group (GitHub keeps one pending run per group and a newer pending run replaces an older pending one).
- Test accounting: the no-DB full run total is 41,233 = 37,773 passed + 5 failed + 3,454 skipped + **1 todo** (the earlier "41,232" omitted the `todo` test).
- `npm audit` reconciliation (lockfile-only, current advisory feed, no installed tree): main omit-dev 20 (1 critical, 5 high, 13 moderate, 1 low); PR #683 omit-dev 13 (0 critical, 1 high). Including dev dependencies: main 40 (2 critical, 7 high), PR #683 34 (1 critical, 3 high). The earlier 24/17 figures came from the installed `node_modules` tree at that time (which can differ from the lockfile and the advisory feed date). Remaining critical/high are `handlebars` (critical, dev), `undici` and `vite` (high, dev) and `source-map-js` (high, build-time): none reachable in production.
- PR #683 preview deployment `dpl_EbMAed1JxTq6ZP2Um9HDnSYMqVBM` (READY): `/api/health` returned 200 with database healthy (41 ms), which exercises the `@vercel/oidc`/`attachDatabasePool` path; the homepage rendered with "Free invite-only beta", "Request beta access" and QuickBooks honestly labelled "not yet turned on for sign-ups".
- Metricool (read via the authorized connector, brand `opsiq.solutions`, 2026-11-19..23, timezone Asia/Calcutta): launch-day posts for 2026-11-20 are scheduled (autoPublish): Facebook 14:00, LinkedIn 14:15, Instagram 14:30, all PENDING, linking `https://www.producthunt.com/posts/opsiq-3` and the site with UTM `ph_launch_2026_11_20`; further resource posts on Facebook/Instagram/LinkedIn through 11-23; the 11-19 10:00 Facebook post is PUBLISHED. The existence and schedule of the Product Hunt listing itself is NOT verified (the host is not reachable from this session). Domains `opsiq.solutions` and `www.opsiq.solutions` are attached and verified on the Vercel project.
- CI already runs, on every DB-risk PR, a real PostgreSQL 18 server+client restore-portability proof and a two-recipient `age` encrypt/decrypt round trip (`DB Verification` job: "Restore portability proof on PostgreSQL 18", "Install and verify real age"; green at `e9c88623`). That is a disposable-database restore rehearsal, not a production backup.

## Session 6 outcomes (2026-11-19)

**Merged**
- PR #682 merged at head `dd3380b888a4d701554c495b8878ea9c1d247f16` into `main`: merge commit `6d91b7080486d32548da2daedc505ecdc4466e3b`. Basis: CI run `44483931489` all five jobs green at that exact head (DB job green incl. the gate proof and the PG18 restore-portability proof); independent read-only review of the exact head APPROVE (earlier review of `e9c88623` APPROVE_WITH_CHANGES, findings applied); ruleset requires 0 approvals and only `branch-protection`; explicit owner instruction to merge once gates are satisfied. Not a GitHub approval; none is claimed. Open Low follow-up: `sanitizeProblem` leaves `::` for an odd run of three or more colons (no security impact: every output line starts with `::error::` and newlines are removed); fix with `.replace(/:(?=:)/g, ": ")`.
- Deployed: NOT deployed. The merge starts a Vercel production build of `6d91b708`, which is expected to fail at the same release gate until the runtime role is reconciled. Production is still serving `37370e28`.

**Open PRs from this session** (branch updated to main so strict required checks can re-run): #683 (lockfile-only advisories), #684 (signup test isolation), #685 (release planner fixes, drift-only gate mode, exact-SHA deploy decision, inert scheduled-reconcile draft). All three await CI on their updated heads; none merged.

**Full regression, database enabled, isolated database `opsiq_full_test` (fresh `prisma migrate deploy`, 190 migrations, PG16; vitest only, no browser tests, so no browser contamination)**: 41,700 tests = 41,522 passed + 65 failed + 112 skipped + 1 todo (accounted exactly). 65 failures in 12 files, classified:
- Quarantined, pre-existing on main per `.claude/test-quarantine.json` (9 files, 59 tests): `demo-permission-proof-backfill` (5), `signup-schema-contract` (1; fails alone too: `prisma.user.delete()` cleanup violates `user_role_assignments_user_id_fkey`, a test-cleanup defect), `workflow-validation` (11; asserts CI structure the deliberate CI-MIN-01 design removed: no `push` trigger, no `lint` job: a stale TEST), `p2a-production-path` (6), `phase-i-runtime-discipline` (1), `phase-i10-error-normalization` (3), `phase-i10-queue-enforcement` (1), `rp1-phase3-persistence-runtime-proofs` (9), `rp2-hostile-http-runtime-proofs` (22). These are NOT remediated; CI excludes them. Remediation is still owed (do not skip/weaken): queued as T14a.
- Isolation defect (1): `signup-duplicate-email-partial-consent-race.db.test.ts` fails in the parallel full run (403 vs 400, rate-limiter/shared state) but passes alone 2/2.
- Local-environment limits, not product defects (2 files, 5 tests + suite): `restore-database-portability.db.test.ts` (`permission denied to create database`: the schema-owner login has no CREATEDB; CI uses the postgres superuser) and `backup-restore-local-proof.db.test.ts` (needs `age`, not installed here). Both run and pass in the CI DB job.
- Dependency set: this run used PR #683's lockfile (`node_modules`), and the failure set shows no dependency-related failures.

**Neon `Opsiq1` compute burst**: provider operations show `timeline_unarchive` + `tenant_attach` + `start_compute` on 2026-11-13 05:15Z and 2026-11-18 07:33Z (about every 5 days), each about 7 minutes (`suspend_compute`), about 105 CU-s: a periodic external client waking an idle project. Provider logs/telemetry return nothing and no caller is named in the repo, so the caller is still UNIDENTIFIED; cost is negligible.

## Session 7 (2026-11-19): serial merge of the remediation queue, independent reviews, defect classification

**Merged to main in this session (each on its exact head SHA, with `branch-protection` green on that head and the head containing the then-current main)**
- #684 (signup test isolation, `e74844d1`), #683 (lockfile advisories, `2822bc55`), #687 (`/api/health` reports the served commit, `4fa5d0ad`), #696 (runtime-proof gate infrastructure + classifier rules, `ce623923`), #692 (demo-permission test mock, `a264a1dc`), #699 (rp4/rp5 genuine proofs + per-request execution-stack scope + governed log scrubbing, `8f89c2cf`), #705 (classifier: production release path runs `db-verify`, `10414c0e`), #704 (tenant isolation + status-transition policy, `e7de7f6a`).
- Independent review (separate-context agents, read-only, exact head): #699 APPROVE WITH NITS (nits applied); #701 branch CHANGES REQUIRED, circuit-breaker half-open regression fixed (`08ccd139`, failing-first test); #697 APPROVE WITH NITS (bounded replay is now read-only; `upToEventNumber=0` is a bound) fixed; #689 APPROVE WITH NITS (stale branch-protection doc/assertions and unconditional db-verify steps fixed; classifier gap fixed in #705); #704 CHANGES REQUIRED then APPROVE WITH NITS after fixes (the missed sibling writer `recordOwnerDecision`, `runIdeaArbitration`, unscoped `updateActionStatus` pre-read, lost-update window in `updateAction`/`updateFinding`, stale-version status code); the release design: NOT EQUIVALENT as designed, acceptable only with conditions (see below).

**CI failures found and their root causes (none fixed by baseline edits)**
- #699 `governance:scan:strict`: five frozen `raw-error-message` findings in `canonical-route-enforcement.ts` are keyed by line number; the wrapper fix added 3 lines. Removed the raw `error.message` uses and pruned the 5 resolved entries (31 -> 26).
- #699 gate DC-13: a second exported sanitizer duplicated the governed `scrubLogText`; removed; `scrubLogText` extended (client secrets, `sk_live_`, Basic auth, scheme-less credentials).
- #704 (and #706 by inheritance) owner-feature preservation verifier `REMOVED_WORKFLOW_STATE startup_actions/ACQUIRED`: a line comment containing `[sessionId]/**` opened a block comment for the baseline generator (which strips `/*...*/` before `//` comments) and swallowed the `status: "ACQUIRED"` literal. Product code never lost the state. Comment reworded; baseline untouched. Rule for all future code: never write a glob such as `x/**` inside a `//` comment in scanned files.
- #699's DB job was skipped at its first head because every changed file classified `APPLICATION_NON_DB`; #696/#705 map the runtime-proof directory, protected capabilities (wrapper, sanitizer, quota/entitlement routes, webhook services, circuit breaker) and the production release path (`scripts/release/**`, `scripts/db/**`, role-topology, `migrate-production.yml`, `reconcile-runtime-role.yml`) to `DB_RUNTIME`. Demonstrated with the CI's own `--base/--head` CLI invocation.

**Integrated runtime-proof run (local, disposable PG16, all pending branches merged on current main, DB lane, `--maxWorkers=1`)**: 14 proof files, 166 tests, 0 failed, 0 skipped: phase-3-http 7, phase-3-live 8, rp1-persistence 16, rp1-boundary 7 (+2 after review), rp10 5, rp2 28 (replaced by 32 genuine tests in #707), rp3-survivability 29 (+1), rp3-isolation 18, rp4 9, rp5 12, rp6 4, rp7 7, rp8 9, rp9 6. The manifest (Phase 2) records the counts measured on main after the rewrite PRs merge, never estimates.

**Defect classification (P0 production/security/financial/tenant; P1 customer-facing or reliability; P2 non-blocking; OUT_OF_SCOPE)**
- P0 closed: Stripe webhook idempotency/atomicity/replay window (#691/#702), event ordering + Paddle atomic settlement + dead-letter audit (#703; Paddle is LIVE: checkout, `/pay`, exempt webhook route), cross-workspace read/write gaps (#704).
- P1 closed or in flight: concurrent execution-stack collision (#699), event replay boundary and as-of read-only (#697), atomic quota across released write paths + reservation crash recovery + partial-batch accounting + cached 4xx replay (#706, record-only on previously ungated paths), decision export/hash serialization + 429 on rate limits + 400 on malformed JSON + tenant-safe 404 (#708), recommendation status lifecycle (#704), `readiness` BigInt crash and circuit breaker (#701), `updateActionStatus` writes a non-existent `blockerReason` column so every legitimate PATCH is a 500 (found by review; follow-up PR).
- P2 deferred (documented, not blocking operation): production request circuit breaker never calls `execute()` (inert); queue durability engine has no production callers; snapshot checksum/Date serialization (snapshots rarely reused; replay falls back to full replay and is correct); `eventCount` semantics after a snapshot; bounded-replay snapshot concerns now closed; `emit()` has no input validation and no deadlock retry (callers composing locks must retry); Recommendation status vocabulary mismatch in UI/dashboards; missing composite FKs; Prisma backstop does not cover upsert `create`/`createManyAndReturn`; `evidence.ts` stale-version 400; `linkEvidenceToFinding` read-modify-write; bad-input validation still 500 on `verify`/`quota`/`notifications` POST/`webhooks/subscribe`; `intelligence/recommendations` `JSON.parse(String(json))`; ~45 routes ignore `cachedError`; Resend webhook for bounces/complaints; Stripe same-second tiebreak by event id; `canonicalStringify` (signature input) intentionally unchanged.
- OUT_OF_SCOPE (never implemented, classified not built): Prometheus `/api/metrics` and request-duration endpoints, graceful shutdown/pool drain, log rate limiting, per-capability plan seeding, in-process notifications persistence.

**Release architecture decision (independent security review of #685: NOT EQUIVALENT as designed)**
The human approval on `production-operator` is today the only human gate between merge and production (ruleset: 0 approvals, no CODEOWNERS). A scheduled pipeline that trusts "a PR was merged" would carry unreviewed changes to production; evidence can be forged by any check named `branch-protection` from app 15368; nothing restricts writes to `release/production`; the migration allowlist classifier approves `CHECK (function())`, `CREATE TABLE` bodies and `ON DELETE CASCADE`. Decision: (1) the scheduled pipeline and auto-migrate stay an INERT draft (deferred, non-blocking); (2) the `production-operator` approval is NOT removed (it also gates unmerged-SQL and provisioning workflows); (3) ordinary merges deploy through Vercel's git integration once the production database is conformant, with the migration gate at build as the fail-closed control; (4) schema/grant changes keep the approval, which after the freeze is exception-driven. Conditions for any later activation are in the review: enforced independent PR review + CODEOWNERS, a separate main-only `production-release` environment, a ruleset and dedicated credential for `release/production`, check-suite-bound evidence, classifier hardening, backup gate bound to the production host.

**Funnel verification (independent, read-only, provider records, 2026-11-19)**
Serving production build `dpl_FoU8…` (`37370e28`) contains all funnel code (main differs by one migration file); every later production build fails closed at the migration gate. Cron scheduler ran 2026-11-18 and 11-19 03:00 UTC. ACTIVE-CONFIRMED: Metricool posts (16 published 11-05..11-19; 15 pending through 11-26 incl. Product Hunt launch posts 11-20), Gmail follow-ups (8 sent 11-14..11-19), bounce suppression. NOT producing: prospect discovery/qualification/first touch (Hunter quota exhausted until 11-21; 0 first touches since 10-30), signup/beta requests (0 evidenced), activation (DB-only, unverified). NOT working end to end: conversion measurement (Vercel Web Analytics 404; GSC ingestion failing, empty `GSC_INGESTION_DATABASE_URL`). Outcome learning is prompt-level only. Owner decisions: confirm Product Hunt listing before 14:00 IST 11-20 or pause those posts; verifier credentials; cold outreach from the primary domain vs policy.

## Deferred findings from branch `claude/operator-route-real-tests` (2026-11-20; no code change in that branch)

- **P2, DEFERRED: process-global shadow-read enforcer.** `src/lib/runtime-shadow-read-enforcer.ts` keeps one module-level `globalEnforcer` that each wrapped request overwrites (and `clear()`s). Under concurrent requests a later request replaces an earlier one's enforcer, so a violation can be missed (the enforcer is not finalized yet, or was cleared) or reported against the wrong request's route and correlation id. Its `AUTH_READ_ALLOWLIST` matches `src/...` source paths taken from `new Error().stack`, which never match bundled `.next` chunk paths in a production build, so in production every post-snapshot auth read is refused regardless of caller. Fix direction: hold the enforcer in `AsyncLocalStorage` (per request, like `runInExecutionScope`) and identify allowed callers by an explicit token or function, not by stack paths.
- **Open: wrapped handlers returning `Response.json(...)`.** The canonical wrapper serializes a returned `Response` as `200 {}` (status and body lost). Tracked by `npm run audit:wrapped-handlers:ratchet`; still present in 9 route files (beta-requests, engagements/[engagementId]/intervention, evidence-bundles/[bundleId], evidence-bundles/[bundleId]/items, users/[userId]/memberships, auth/signup, export, opsiq/consulting-engine/run, evidence/[evidenceId]/validate). `users/[userId]/roles` was fixed in this branch.
- **Open: operator route.** (a) `validateCompletion` treats an `actualOutcome` of 0 as missing, so a zero (failure) outcome cannot be recorded on an item with no prior outcome and the route's failure-notes branch is unreachable for live data (product decision). (b) The route never calls `recordIdempotencyError`; a request rejected after the idempotency check leaves its key `pending` for 24 h, so a corrected retry with the same key is refused.
- **Open (documented, delta review of PR #713, findings 6-8).** (6) The 403 answers of `/api/users/[userId]/roles` refusals (hierarchy, scope, platform role) are message-style `ForbiddenError`s, whose code defaults to `WORKSPACE_MEMBERSHIP_MISSING`, so the response `classification` reads `handler_invocation_workspace_membership_missing` although the caller IS a member: a misleading label (the owner-safe `error` text is correct). (7) The roles route's zod `uuid()` / `uuidSchema` checks refuse an uppercase workspace or user UUID (400), although Postgres accepts it. (8) The sec-01 AST guard blocks the NAME `resolveServerRole`, not the mechanism: any other helper that calls `getSession()`/`getPolicyContext()` inside a canonical handler reproduces the 500. The real protection is the runtime shadow-read enforcer (and its P2 globality defect above).
- **Fixed in PR #713 (role management, once the route became reachable).** Platform roles refused for all actors; caller-bound replay only (global inner idempotency key removed); target must be an active member of the verified workspace (uniform 404); `role.assigned`/`role.revoked` audit events carry the workspace id and commit with the mutation; engagement scope must belong to the verified workspace.


## Session 7 final status (2026-11-20)

- **Merged since the section above:** #713 (operator-route production 500s, roles-route authorization and tenant fixes), squash `f4719168`, merged on head `5b80db447` after `branch-protection` green on that head, the head containing main `a7a8a5af`, and an independent re-check (APPROVE).
- **Mandatory runtime-proof gate:** ACTIVE in CI (33 files, 474 tests, fail-closed on skip, missing test or count mismatch). Quarantine list: empty.
- **Integrated regression:** 0 failed tests. One environment-limited suite needs the `age` binary and is not run in this container. Known not-in-CI: gsc-role proof (16 tests), pgbouncer proofs (8 tests).
- **Not achieved (owner steps outstanding, see the FINAL OWNER PROCEDURE in OWNER_SETUP_CONSOLIDATED.md):** production recovery, encrypted backup acceptance, autonomous release acceptance. Development freeze readiness is therefore NO, and the operating-mode transition has not been performed.

## Correction 2026-11-20 (owner directive)
All user accounts and beta requests that existed before 2026-11-20 were created by the owner for testing. Funnel, registration, activation or beta figures recorded in this ledger before that date are internal testing activity, not commercial evidence. Baseline reset: genuine customers 0, activations 0, retention 0, market validation and product-market fit NOT_ESTABLISHED. See `docs/opsiq/acquisition/COMMERCIAL_BASELINE.md`.

## Update 2026-12-20: PR #752 successor (e946ca696) — scope closed, and what it does NOT close

Closed by the successor (local evidence; CI result is recorded separately once the run completes): package start/resume revalidation of the linked financial source, in-transaction financial authority under source/approval row locks, canonical finance/budget completion convergence, participant exclusion from independent verification. Evidence level: LOCAL_PROVEN (+ CI_PROVEN only after the PR run is green at the exact SHA).

Requirement carried forward (UX, `/work` page and the delegated-package surfaces; not fixed in the financial PR, never silently dropped):

| Id | Requirement | Status | Dependency | Evidence | Next action |
|---|---|---|---|---|---|
| UX-W1 | `/work` "Assigned actions" shows raw action ids (e.g. `f1000000-…`) instead of the action title and exposure | OPEN | a read model for assigned-action titles; owner-language rule | screenshot from flow 61 run, 2026-12-20 | a separate UX slice; reuse the my-actions title source |
| UX-W2 | `/work` package cards show raw statuses (`PROOF_REQUIRED`) and offer Acknowledge / Start / Mark done at once | OPEN | owner-language dictionary (UX-06 section H) | same | map statuses to owner language; show only the legal next step |
| UX-W3 | Flow 61 drives package status, proof submission, proof review and finalisation through the same HTTP routes the pages use, not through page buttons | OPEN (documented limitation) | UX-W1/W2 | tests/browser/61-governed-financial-execution.spec.ts | extend the existing spec to the page controls once UX-W2 lands |

Not closed by closing the three PR #752 findings (each stays in its existing authoritative register with its own status): system-wide tenant-isolation acceptance, production security acceptance, hosted authentication (owner-only `PRODUCTION_ACCEPTANCE_TOTP_SECRET`; GitHub environment settings unreadable from this session, HTTP 403), Stage 7 acceptance, Stage 8 contract ratification, billing lifecycle acceptance, commercial effectiveness, customer activation and retention, product-market fit, enterprise readiness, and main convergence with the R2.2 website release before the next core production deployment.

## Update 2026-12-21: PR #752 hostile-audit closure register (candidate `6ba8530f2`, main `74232da0`)

Evidence level for every row is LOCAL_PROVEN on real PostgreSQL unless stated; nothing below is CI_PROVEN for the corrections made after `6ba8530f2` (they are unpushed; no push or CI cycle is authorised for them yet). Test file for every row: `src/__tests__/owner-mode/financial-delegated-lifecycle.db.test.ts`.

| Id | Finding | Result | Status | Evidence / next action |
|---|---|---|---|---|
| HA752-01 | Broad `catch` around `lockFinancialSource` | Reachable only as a masked error: a swallowed deadlock/lock-timeout aborts the PostgreSQL transaction, so the next statement fails (fail-closed, but with a misleading error). Narrowed to the ambiguous-identity `ValidationError`; everything else rethrows | VERIFIED_COMPLETE (local) | test "a lock-statement failure … is not swallowed" |
| HA752-02 | Latest-approval insertion races, all approval writers | Writers are `approval-resolution.service.ts` create (:258), appeal create (:468) and status updates (:320, :373, :405). Updates hit the share-locked latest row and wait. An insert after the check serialises after the start (a newer pending request can only refuse, never grant). One real gap: two rows with the same `created_at` made "latest" ambiguous between the lock query and the read; both now order by `created_at DESC, id DESC` | VERIFIED_COMPLETE (local); no schema constraint added | `financial-process-link.service.ts`, `financial-execution-guard.service.ts`; the approval race in the START race test |
| HA752-03 | Package amount/plan integrity vs financial authorisation | REPRODUCED: after packages were proven, an exposure change or a cancelled package let the direct completion succeed against a commitment the proven work no longer matched. `completeLinkedWork` now re-validates, in the completing transaction under the source-row lock, exposure known, commitment equals exposure, and live package total equals exposure | VERIFIED_COMPLETE (local) | before: 4 of 4 new tests fail; after: pass |
| HA752-04 | Separate in-progress and completed transactions in delegated closure | CONFIRMED, not removable without changing the shared guarded-transition service: the action FSM requires assigned → in_progress → completed and each is its own guarded transaction. If the second is refused, the action is left truthfully `in_progress`, nothing is completed, no outcome or learning exists, and a retry completes exactly once | ACCEPTED_LIMITATION with recovery proven; re-open if a single-transaction closure API is introduced | test "an interrupted canonical closure … recovers exactly once" |
| HA752-05 | Interruption recovery | Same as HA752-04 for the finance/budget action; the task, packages and approvals roll back with the completing transaction | VERIFIED_COMPLETE (local) | same test; no mid-transaction crash injection (a process kill) was run |
| HA752-06 | Scope/membership/plan/proof changes between prevalidation and completion | Superseded by HA752-13: `assertDelegatedClosureCurrent` re-reads and re-validates inside the completing transaction the finalizer membership, reporting line, site/location scope, work-order status AND stored-plan hash, package identity/amount/status, proofs and exposure. The one uncovered case, a stored plan edited without re-hashing, now has its own concurrent test (`approved plan edited without re-hash`, both finance and budget kinds) | LOCAL_PROVEN | `financial-delegated-lifecycle.db.test.ts` 2/2 for the new case; negative control (hash comparison removed) fails both. Site-scope removal under completion remains covered only by the workspace-location lock test, not a dedicated scope-row deletion case (OPEN, low) |
| HA752-07 | Direct completion bypassing delegated-outcome independence | REPRODUCED: a package worker could close their own packaged work directly. Now refused `SEPARATION_OF_DUTY` unless the actor is the owner (same rule as `requireIndependentFinalizer`). Outcome verification independence was already enforced | VERIFIED_COMPLETE (local) | test "a package worker cannot close their own packaged work…" |
| HA752-08 | Exact refusal codes | New tests assert `details.codes` (PACKAGE_TOTAL_CHANGED, EXPOSURE_CHANGED, SEPARATION_OF_DUTY, PACKAGES_INCOMPLETE, PACKAGE_PROOF_MISSING, PACKAGE_TOTAL_CHANGED); the START test's tampered-binding and cancelled-source cases now assert the exact refusal (message-matched: the approved-plan guards raise `BadRequestError` without a code); only the package-amount tamper case remains `rejects.toBeDefined()` | PARTIALLY_COMPLETE | next action: give the plan guards machine codes, then assert them |
| HA752-09 | Participant attribution immutable across reassignment, cancellation, review, finalization | Participants = every package's current assignee (cancelled included) plus the actors of immutable IN_PROGRESS/BLOCKED/PROOF_SUBMITTED/COMPLETED_PENDING_REVIEW status events; verified after reassignment and cancellation. Proof reviewers are not counted as participants (they are not executors) | VERIFIED_COMPLETE (local) | test "participants stay attributed after reassignment and package cancellation" |
| HA752-10 | 13-test local/CI discrepancy | Explained and reproduced: 13 tests are gated on the `age` binary (`backup-r2-encrypted` 12, `db-verify-real-age` 1). Locally installed: run; the CI `build-and-test` job has no `age`: skipped. With `age` removed from PATH locally: 64 passed, 13 skipped | VERIFIED_COMPLETE | scripts/ci-cd tests; no PR defect |
| HA752-11 | workflow1 feedback-loop requirement preserved after the fixture fix | The test still asserts the finance action completion emits ACTION_COMPLETED and triggers re-diagnosis (18/18); the fixture adds only an empty linked-task table. The execution guard it mocks is covered by real-PostgreSQL tests | VERIFIED_COMPLETE (local) | `workflow1-feedback-loop.test.ts` |
| HA752-12 | Approval writers did not share the execution's source lock; latest-approval INSERT not serialised | `createApproval`, `initiateAppeal`, `makeDecision` now take the finance/budget source row (`lockFinancialSourceIfAny`) before touching approvals; executors take source row then latest approval `FOR SHARE` (`created_at DESC, id DESC`). Real child-process writers tested in both orders (no row, superseding row, revocation, identical timestamps). Negative control: without the writer locks the writer queues only on the audit-chain advisory lock and the row-queue assertion fails (the audit lock alone is incidental serialisation, not the protocol) | LOCAL_PROVEN | `financial-delegated-lifecycle.db.test.ts` (closure serialization) |
| HA752-13 | Closure facts re-validated inside the completing transaction under a shared lock protocol | `assertDelegatedClosureCurrent`: memberships FOR SHARE -> workspace location advisory (shared) -> task -> work order -> packages (id order) -> proofs (id order); membership, reporting line, site scope, plan hash, package identity/amount/status, proof, evidence coverage, SoD, exposure. Bounded 2-retry deadlock/serialization wrapper. Negative control (locks removed): 6/10 serialization tests fail | LOCAL_PROVEN | same file |
| HA752-14 | Rollback of a failed closure (fault injection) and interrupted/replayed closure | DB triggers fail the action update, task update, assignment closure, audit insert, budget outcome insert and a deferred commit-time constraint: no partial action/task/assignment/audit/outcome; retry completes once. Process-loss between in_progress and completed leaves a truthful in_progress; commit-success/response-loss replays as alreadyCompleted. NOT an owner-accepted limitation: the two-transition FSM remains and is documented, not accepted | LOCAL_PROVEN | same file |
| HA752-15 | Owner Mode independence (no general owner exemption) on the delegated path | Participating owner refused while another eligible verifier exists (finance `SeparationOfDutyViolationError`, budget refusal); none eligible: SELF_ATTESTED with `SOLE_OPERATOR_NO_ELIGIBLE_VERIFIER`, no INDEPENDENT row; budget delegate report `safeForLearning=false`. Existing evidence: `verification-separation-of-duty.db.test.ts`, `effectiveness-eligibility.db.test.ts` | LOCAL_PROVEN | same file |
| HA752-16 | Security/DR verification gap: 13 `age`-gated tests run in no protected workflow | `backup-r2-encrypted.test.ts` (12) and `db-verify-real-age.test.ts` (1) are excluded from `build-and-test` (no `age`) and no workflow invokes them with `age` installed; the `ci.yml` DB job installs and smoke-verifies `age` (fail-closed) but runs other files. Cheapest fix (NOT applied; needs owner-approved CI change): add both files to the DB job's existing vitest invocation after the age install step (seconds of runner time, no new infrastructure, `age` already pinned to 1.1-1.3 by that step) | BLOCKED_OWNER_APPROVAL (CI config) | `.github/workflows/ci.yml` ~L567 |
| PPA-UX-01 | Delegated worker's page `/owner/my-actions` has no navigation link anywhere in `src` | Found by the surface inventory (0 literal references); flow 61 reaches it only by direct URL. Open: add navigation (UX-W1/W2/W3 relation) | OPEN (defect candidate, not fixed) | `NON_WRAPPER_ROUTE_CLASSIFICATION.md` |
| PPA-UX-02 | No in-app control for work breakdown (assign packages) or delegated finalization | `/api/owner/process-execution/delegate` (breakdown, finalize) and `/api/supervisor/process-tasks/finalize` have no UI caller anywhere in `src/app`/`src/components`; flow 61 still uses HTTP for exactly these two steps. Worker acknowledge/start/submit evidence/mark done and owner proof review/approve task are now driven through the REAL UI controls in flow 61 (8/8 pass) | OPEN (build required; owner-visible defect against the delegation promise) | `tests/browser/61-governed-financial-execution.spec.ts` |
| PPA-UX-03 | Evidence form defaults to PHOTO although the package needs another proof type | The worker's first submission failed `WRONG_PROOF_TYPE: expected document, got photo`; the required type is not shown or preselected | OPEN (defect candidate) | flow 61 |
| PPA-UX-04 | Human reviewer cannot reject an AI-prechecked-passed proof; the form offers Reject/Route/Dispute that return 422 | `VALID_PROOF_TRANSITIONS[AI_PRECHECK_PASSED]` = NEEDS_HUMAN_REVIEW (system-only) or ACCEPTED; every other review outcome from that state is refused ('Proof review not allowed in current state.'). Real proof rejection/resubmission through the UI therefore cannot be exercised on a passed proof; FSM semantics are an owner/hostile-audit decision, left unchanged | OPEN (BLOCKED_OWNER_APPROVAL for FSM change) | `src/domain/execution/proof.ts` |

Pre-existing / environmental failures seen during this closure (reported, not hidden): three DB test files (`liquidity-contract`, `recommendation-cash-safety-isolation`, `owner-read-token`) failed once in a combined run with "Can't reach database server at 127.0.0.1:5432" while the disposable PostgreSQL was unavailable (environment); all three pass in isolation (13/13). Local PostgreSQL is unstable between tool calls (known, restart documented).

## Pre-owner-pilot acceptance programme (owner directive 2026-12-21): register and status

This section reuses the existing registers (`REMAINING_STAGE_ACCEPTANCE.yaml`, this ledger, `STAGE7_OWNER_APPROVAL_PACKAGE.md`, `STAGE8_CONTRACT_RECOVERY_2026-12-17.md`, `docs/opsiq/ux/`); it creates no roadmap. Identifiers are immutable.

| Id | Requirement | Status | Dependency / blocker | Next action |
|---|---|---|---|---|
| PPA-01 | Close PR #752 financial correctness | PARTIALLY_COMPLETE | owner exact-SHA merge authorisation; push of the post-`6ba8530f2` corrections needs authorisation | see HA752-06/-08; independent hostile audit |
| PPA-02 | Machine-readable surface inventory (pages, APIs, models, schedulers, link graph) | IMPLEMENTED_UNVERIFIED | Duet's authenticated UI inventory for the comparison | `node scripts/inventory/generate-surface-inventory.mjs docs/opsiq/status/SURFACE_INVENTORY.json`; first run: 146 pages, 569 API routes (49 without the canonical wrapper, to be classified as public/auth vs defect), 279 models, 1 cron, 98 workflows, 0 dead static links, 74 pages with no static-literal link (advisory: navigation is partly computed) |
| PPA-03 | Per-surface valid/invalid interaction enumeration | NOT_STARTED | PPA-02 | derive from route handlers + Zod schemas |
| PPA-04 | Original-requirement reconciliation (all directives, factory architecture, domain registries) | NOT_STARTED | recovery from historical documents, no reconstruction from assumption | start from `master-gap-table.md`, `CURRENT_MAIN_CLOSURE_REGISTER.md`, `REMAINING_STAGE_ACCEPTANCE.yaml` |
| PPA-05 | Role-scoped authenticated browser acceptance (owner, admin, manager, supervisor, staff, verifier, restricted) | PARTIALLY_COMPLETE | flow 61 covers owner/worker/verifier locally only; package steps use HTTP routes | extend flow 61 to drive the package controls (UX-W2/W3) |
| PPA-06 | Stage 7 evidence against the correct candidate | BLOCKED_AUTHORIZATION | the evidence tag is 1174 commits behind main; hosted capture and `PRODUCTION_ACCEPTANCE_TOTP_SECRET` are owner-only | prepare evidence plan only |
| PPA-07 | Stage 8 original contract recovery and ratification | PARTIALLY_COMPLETE | owner ratification | `STAGE8_CONTRACT_RECOVERY_2026-12-17.md` |
| PPA-08 | Website R2.2 / main convergence before the next core deployment | BLOCKED_AUTHORIZATION | owner decision; website session independent | untouched |
| PPA-09 | Duet independent authenticated acceptance | BLOCKED_EXTERNAL | authorised test URL, approved test identities, candidate deployment | requires an authorised preview environment (none exists; production Vercel deployments are the website lineage) |
| PPA-10 | Competitive benchmark per domain (8/10, 9/10 differentiators) | NOT_STARTED | Duet's benchmark register | none |
| PPA-11 | Business simulation matrix, independent reference datasets | NOT_STARTED | PPA-02 domain list | none |
| PPA-12 | AI-output quality assurance (provenance, adversarial, provider failure) | PARTIALLY_COMPLETE | existing AI evaluation tests are not acceptance evidence on their own | none |
| PPA-13 | UX-W1/W2/W3 | OPEN | `/work` read model and owner-language dictionary | next slice after PPA-01 |
| PPA-14 | Security: ASVS mapping, tenant isolation, WCAG 2.2 AA, Core Web Vitals | NOT_STARTED | hosted environment for measurement | none |

No row above is a GO. The formal owner pilot is not ready: PPA-06, PPA-09 and the unresolved items remain open.

## Update 2026-12-21: Duet independent authenticated acceptance — A-01..A-22 reconciliation register

Source: cross-session report from Claude Duet's acceptance of production deployment `dpl_H8nvWm3W5w3QZk7PnVWNPXgEj274` (commit `0bd9be9bd`, release/website-acquisition-r2.2), 2026-12-21 05:05-06:00 UTC, QA businesses only, figures from ONE tester. Reported 0 Critical, 10 High, 9 Medium, 3 Low. **Every row is RECEIVED_UNREPRODUCED**: no row is accepted or closed until reproduced against the local build with synthetic data (never against production). Authority: local engineering only; no push, CI, merge, deployment, production-data or credential change; RELEASE_HOLD in force. Duet retests only in an approved isolated environment (owner decision pending).

| ID | Sev | Surface | Reconciliation / first local step | Overlap | Status |
|---|---|---|---|---|---|
| A-01 | High | Source repository public | Owner-only (repository visibility). Local: review `src/app/api/internal/login-diagnostic/route.ts` for a hard-coded demo password and the example env files for secret-shaped values (do not print values); rotate/removal decisions are owner-only | PPA-API-01 | OWNER_ONLY + local review pending |
| A-02 | High | Settings role disclosure | Check what a fresh self-serve owner is granted (code reports 8 permissions); test account holds extra roles, so the statement may be true for the viewer. Reproduce with a fresh synthetic owner | — | REPRODUCE_FIRST |
| A-03 | High | No bank-balance entry | Locate where cash balance is captured; add reachable entry from the finding | — | OPEN_ACTIONABLE |
| A-04 | High | Loss vs break-even cost basis | One basis for both, stated on screen | — | OPEN_ACTIONABLE |
| A-05 | High | Overdue receivables/payables/debt service produce no finding | Add findings and use overdue in receivables pressure | — | OPEN_ACTIONABLE |
| A-06 | High | Business switch shows previous business data | Clear/gate figures until the selected business loads; test 10 switches | — | REPRODUCED_BY_CODE (root cause found, fix not started). Root cause: the shared `BusinessContextSelector` contract leaves clearing and gating to each caller. 12 owner pages gate with `setLoading(true)` on switch; about 13 do not and keep the previous business's rows until the new fetch resolves, and forever if it fails: `data`, `goals`, `inventory`, `manual-entry`, `onboarding`, `procurement`, `trust` (raw `setActiveBusinessId`), plus `customers`, `vendor`, `execution`, `operations`, `sales` (`finance` has only a ref guard). Fetch races are already guarded by `cancelled` flags, so the defect is stale display, not cross-write. Planned fix: one shared business-scoped load hook that clears state on `activeBusinessId` change, adopted by the ungated pages; verified by a 10-switch component test and a browser run. |
| A-07 | High | `/decisions/impact`, `/control` show fixed sample data | Replace with real data or empty state | permanent objective: no fake data | OPEN_ACTIONABLE |
| A-08 | High | `/owner/learning` lists candidates for 7 business ids | Verify scoping per selected business; cross-tenant isolation BLOCKED until two-tenant isolated environment | HA752-15 learning admission | REPRODUCE_FIRST + BLOCKED (isolation) |
| A-09 | High | Governed work loop | Merge with PPA-UX-02/03/04 (assign, prove, verify by three users); new parts: evidence offered before Start, silent no-op submit, duplicate Start buttons | PPA-UX-02..04 | OPEN_ACTIONABLE (FSM change owner-gated) |
| A-10 | High | Home vs Finance/Goals contradiction | Single figure source per card; goal plausibility checks | — | OPEN_ACTIONABLE |
| A-11 | Med | Duplicate/unsourced findings, 400% accepted | One finding per metric; plausibility validation | — | OPEN_ACTIONABLE |
| A-12 | Med | Discourages entering payroll/loan/withdrawals | Remove "yet" guidance | — | OPEN_ACTIONABLE |
| A-13 | Med | "Watch" with no scores | No status without a score or label provisional | — | OPEN_ACTIONABLE |
| A-14 | Med | Create buttons for roles that lack permission; errors beside 0 | Hide by capability (centralized policy, not page logic) | CLAUDE.md: no permission logic in pages | OPEN_ACTIONABLE |
| A-15 | Med | Links to hidden/legacy pages | Link checker over the nav | PPA-UX-01 | OPEN_ACTIONABLE |
| A-16 | Med | Business selector placement | Header switcher | — | OPEN_ACTIONABLE (design) |
| A-17 | Med | Titles, dates, currency, raw keys | Shared formatters | — | OPEN_ACTIONABLE |
| A-18 | Med | QuickBooks statements disagree | One accurate statement; integration inactive under RELEASE_HOLD | — | OPEN_ACTIONABLE |
| A-19 | Low | Menu collapse, repeated notice, digit grouping | Cosmetic batch | — | OPEN_ACTIONABLE |
| A-20 | Low | Start Here step 2 ignores saved data | Derive from data | — | OPEN_ACTIONABLE |
| A-21 | Low | Admin raw enums/ids, counts | Labels and reconciled counts | — | OPEN_ACTIONABLE |
| A-22 | Med | Task/outcome statuses disagree across pages | One status source per item | HA752 package/status work | OPEN_ACTIONABLE |

Not raised as defects by Duet and tracked as scope gaps: manager/supervisor/staff/verifier experiences; cross-tenant isolation (BLOCKED, no isolated two-tenant environment).

### Priority order (local engineering; one root-cause class per commit; each with a failing-first test)
1. Data-correctness and tenant display: A-06, A-10, A-22, A-07, A-08 (scoping review).
2. Finance engine correctness: A-04, A-05, A-03, A-13, A-11/A-12.
3. Governed-work loop (closes with PPA-UX-02/03/04): A-09 — blocked on the owner decision about proof rejection semantics for its rejection leg.
4. Role/permission presentation and navigation: A-02, A-14, A-15, A-16, A-18.
5. Consistency and polish: A-17, A-19, A-20, A-21.
6. Owner-only/deferred: A-01 (visibility, secrets review), isolation retest.

Exact next executable step: reproduce A-06 locally (business switch showing the previous business's currency/figures) with a failing test against the Money page data hook, then fix it; this is the highest-severity item with no owner dependency.

## Update 2026-12-21: owner decision — human review of AI-prechecked evidence (PPA-UX-04 / A-09), and A-01 local investigation

**Owner decision (recorded verbatim in intent):** an appropriately authorised human reviewer MUST be able to reject evidence that passed AI prechecking; AI precheck is a screen, not acceptance, verification or release authority; no competing proof engine; no unnecessary approvals for low-risk work; mandatory controls are not bypassed; no push, CI, merge, deployment, production-data, visibility, credential or spend authority is granted.

**Implemented locally on a separate branch `claude/proof-human-rejection` (from main `74232da0`; NOT part of PR #752 scope):**
- `4d4ff39f8` + lint fix: `AI_PRECHECK_PASSED -> REJECTED | RESUBMISSION_REQUIRED`; in-transaction authority guard (`proof-review-authority.service.ts`): active membership under the membership share lock, task not cancelled, proof is the latest version, reporting-line and site scope for non-owners, exact refusal codes `REVIEWER_NOT_ACTIVE`, `REVIEW_OUT_OF_SCOPE`, `TASK_NOT_REVIEWABLE`, `PROOF_SUPERSEDED`; self-review refusal retained; a rejection keeps the submission untouched, opens a linked correction version (`resubmissionOfId`), and the immutable `proof.reviewed` audit event carries the AI assessment, reviewer, reason, failed criterion and successor id.
- `34b11f43e`: reviewer sees only the outcomes the state machine allows (domain `humanReviewOutcomes`) in plain words, with "what needs correcting" and an optional unmet requirement; worker task list carries server-derived guidance (expected evidence type, preselected — closes PPA-UX-03; the reviewer's correction note after a rejection).
- Evidence: `proof-human-rejection.db.test.ts` 12/12 real PostgreSQL (missing reason, self-review, scope, inactive/suspended/offboarded reviewer, cancelled task, replaced evidence, reviewer revoked and reporting line changed WHILE the decision waits, concurrent accept vs reject, duplicate rejection, resubmission, cross-workspace); 8 tests fail with the guard and transition reverted (negative control). Entry-point guard (not `reviewProof` itself), so fixture-level direct callers are unchanged; `task-workflow.db.test` fixtures now give the owner/reviewer real memberships and test [11] encodes the new contract (reject opens a correction version). 6 previously-affected DB files and the owner-task component test pass.
- **Not done yet (registered, not claimed):** rejection of work whose financial effect already completed is unreachable (ACCEPTED -> DISPUTED only; no silent reversal) but the dispute/correction path and learning-record impact are not yet tested; employee dispute of a rejection via existing escalation; reviewer-pattern analytics (delay, repeated rejection, AI/human disagreement, collusion flags); notification beyond the task list; mobile/limited-connectivity and WCAG 2.2 AA checks; competitor usability benchmarking (SafetyCulture, MaintainX, Connecteam, Asana) from current documentation; extension of browser flow to the full journey including AI precheck, human rejection, correction, acceptance, independent verification, reassessment and learning; Duet retest in an isolated environment; non-technical first-time-user trials.
- Dependencies for the browser extension: flow 61 and its seed live on `claude/finance-assignment-source` (PR #752 scope). Consolidation plan: (1) PR #752 stays financial-governance only (8 local commits preserved); (2) `claude/proof-human-rejection` (3 commits) is its own root-cause class and own PR off main; (3) A-01 fix `claude/a01-diagnostic-credential` (1 commit) is its own PR; (4) the flow-61 rejection leg lands after both #752 and the proof branch (it needs both). Deployment suppression (`vercel.json git.deploymentEnabled`) must list each new branch before any push; nothing is pushed.

**A-01 local read-only investigation (values deliberately not reproduced):**
- `login-diagnostic` route held a literal demo account identity and password (a `demo.local` fixture identity). Same identity is seeded by `src/infra/seed.ts` (run by `seed-staging.yml`) and named in 4 other internal proof routes: it is a known-credential demo account wherever that seed ran. **Whether it exists in production is UNVERIFIED and needs an owner-run read-only check; if it exists the password must be rotated or the account removed (owner-only).**
- Fixed locally on `claude/a01-diagnostic-credential` (`90c800707`): route reads account identity/password from operator environment, answers 409 when unset. Git history retains the old literal (not rewritable; rotation is the remedy).
- `.env.staging.example` `AUTH_SECRET` is a `test-` prefixed placeholder; `.env.example` shows no token-shaped real values by shape check; no committed `.env*` other than the two examples. A full repository-history secret scan was not run (no scanner installed locally); owner decision needed on running one before any visibility decision.
- Remaining A-01 items: visibility itself (owner-only), history scan, other internal routes embedding the demo identity.

**Still open from this directive:** A-06 reproduction/fix (next engineering step), A-08 cross-business isolation tests with synthetic businesses in one workspace, A-02..A-22 per the register above.

## Update 2026-12-21: A-01 classification, owner decision package and deployment suppression (local only; no push/CI)

**A-01 classification: POTENTIAL CREDENTIAL EXPOSURE — treated as exposed until the owner verifies otherwise.** Values are deliberately not reproduced anywhere.
- The route's demo-account password (17 characters) is a literal in four tracked files at main `74232da08`: the route, `src/infra/seed.ts`, `.github/workflows/seed-staging.yml` and `src/__tests__/smoke/smoke-safety-scanner.test.ts`; it appears in 17 commits of history. **Removing the literal from the route is not containment**: it remains in seed, workflow, test and history, and the repository is served publicly (A-01).
- The four other internal routes (`demo-engagement-proof`, `demo-permission-proof`, `engagement-dashboard-route-proof`, `engagements-api-runtime-trace`) reference only the demo *email*, not the password. The two mutating ones are already production-gated by `isNonProductionEnvironment()`; the other two are read-only and gated by the shared diagnostic key only (PPA-API-01).
- No workflow calls `login-diagnostic` (grep), so disabling it in production removes no operational dependency.
- Local fix `claude/a01-diagnostic-credential` `712a5f7f5` (tree `5a95b4592`): the route now 404s on any production deployment before the key check (existing `isNonProductionEnvironment()`; no new mechanism), reads identity/secret from operator env otherwise, 409 when unset. 34/34 tests pass including a production-disabled case; negative control (gate removed) fails that test; tsc clean.
- Seed guard gap (registered, not fixed): `src/infra/seed.ts` only rejects placeholder DB URLs; the staging workflow adds an approved-endpoint check, but a direct `tsx src/infra/seed.ts` against any URL would recreate the known-password account. Proposed follow-up (own root-cause commit): read the seed password from env and refuse production-target URLs. Not done here, to keep the A-01 PR to one root-cause class.
- **Secret scan (no-cost, local):** `detect-secrets` (open source, pip) over tracked files excluding `docs/internal-reference`, lockfiles and `.next`: 277 files / 752 raw hits (382 high-entropy, 244 keyword, 121 basic-auth URLs, mostly CI placeholder DB URLs). High-signal types: 2 private-key, 1 AWS-key, 1 JWT, 1 IBM-IAM hits, all in test fixtures or one Stage 7 evidence artifact — likely synthetic by location, **not individually verified for liveness**. LIMITS: current tree only; the 7,385-commit history was NOT scanned; entropy hits are largely false positives. A history scan (open-source scanner in a GitHub-hosted job or on an unrestricted machine) is still required before any "clean" claim.
- **Owner-only decision package (A-01):** (1) check whether the seeded demo account exists in production/staging databases; if so disable or rotate it and review its access/audit records (I did not and will not authenticate with it); (2) decide repository visibility (below); (3) approve the seed-hardening follow-up; (4) approve a history secret scan and, if anything live is found, rotation; (5) approve landing `claude/a01-diagnostic-credential` as its own PR.
- **Repository visibility implications (no change made):** going private needs checks of GitHub plan limits for Actions minutes, branch protection/rulesets, secret scanning and push protection; the Vercel Git integration, GitHub App installs and the Duet tester's anonymous clone path depend on it; history stays exposed to anyone who already cloned, so visibility does not replace credential rotation. Plan-specific facts UNVERIFIED (not queried).

**Deployment suppression per candidate** (read from the incoming commit's `vercel.json`; `ignoreCommand` only skips governance-only diffs and does NOT suppress runtime changes):
- `claude/finance-assignment-source`: already listed.
- `claude/a01-diagnostic-credential` `1743ebb13` and `claude/proof-human-rejection` `1484cf191`: each now lists itself (`false`), pinned in `vercel-release-hold-freeze.test.ts` (4/4). Before this, a first push of either would have built a Preview.
- `main` is `false` in `deploymentEnabled`, so a merge does not auto-deploy via the Git integration; production release remains owner-controlled. Merging the three branches will textually conflict in `vercel.json` and that test's key list (union resolution; no other overlap). Not verified against current official Vercel documentation in this stretch.

## Update 2026-12-21 (later): A-01 URGENT SECURITY CONTAINMENT — owner directive executed locally
Authoritative evidence lives with the security candidate, not this branch: `claude/a01-diagnostic-credential` `docs/opsiq/status/A01_SECURITY_CONTAINMENT_PACKAGE.md` (head `15ed8bac99f57432097292c331bbeeb2b5a4081f`, tree `2ed733773da2e5cdd962967744c4bff32698c24e`; chain `712a5f7f5` route gate → `1743ebb13` suppression → `940e1078f` credential removal + seed boundary → `15ed8bac9` package). A-01 is NOT a dependency of PR #752 or the proof branch.
- Production (read-only, SELECT, no hash/token columns): the seeded demonstration identity does **not exist** (0 rows, 0 demo-domain users, 11 users total, no sessions possible, 0 demo mentions in 1,569 audit events). Exposure began 2026-04-27, before the production database existed (2026-07-30). Vercel logs: 0 diagnostic-route requests in 24 h; longer retention unknown → INSUFFICIENT EVIDENCE for history; no confirmed unauthorised access. No containment mutation was needed or performed.
- Current-tree retired credential occurrences: 0 on the candidate. Seed boundary (`src/infra/seed-safety.ts`) with 16 negative controls; `scripts/seed-staging.ts` guarded; staging workflow needs owner-created secret `STAGING_SEED_DEMO_PASSWORD`.
- Gitleaks 8.24.2 full local history (6,810 commits scanned vs 7,390 in `rev-list --all`, unreconciled): 107 findings, all classified fixtures/docs/false positives by shape and context; 0 confirmed additional live exposures; liveness of fixture-shaped values unverified.
- Candidate validation: tsc, lint:ratchet (0 changed-file errors; raw lint not run), build, governance strict 0 new, ci-governance-check pass, full non-DB suite 1604 files / 38,051 tests passed, 0 failed. DB suite and preservation verifier not run.
- Deployment suppression union verified (12 keys, no duplicates, freeze test 4/4); production-branch setting, deploy hooks and plan not visible via available tools (UNVERIFIED).
- One earlier tool output in this session displayed the retired default in the local transcript; it is treated as compromised and is not reproduced in any repository file.
- OWNER-ONLY: create `STAGING_SEED_DEMO_PASSWORD`; check staging/disposable DBs and hosted environments for the identity; repository visibility decision; approve A-01 PR and emergency-release route; confirm Vercel project settings and log retention.

## Update 2026-12-21 (A-01 closure round; still OPEN)
Security candidate successor: `claude/a01-diagnostic-credential` code head `c4384c99caf530e78116a3bc22ccd73e40b84ab5` (tree `0bc7d41120bc824c59b367099ad0ebe013959c29`), docs head `75169af26d54fdd459ce9c153f6cbac86b73ea4e` (tree `c66da50bba44ffdcba0ada44b1385d78d0ac4069`); supersedes `15ed8bac9`, which is preserved. Evidence: `A01_SECURITY_CONTAINMENT_PACKAGE.md` §9–§18 and `A01_SECRET_FINDINGS_CLASSIFICATION.md` on that branch. Wording of record: *demonstration account absent from the queried production database; no suspicious activity observed in the available evidence; historical misuse not conclusively excluded.*
- Non-production: restore-proof branch (a production copy) clean; 6 OpsIQ-related Neon projects are archived and NOT queried (waking them needs owner authority); the staging database is UNIDENTIFIED (variable/secret unreadable) and NOT verified.
- Staging account/workflow: no automated path requires them → recommendation: retire; do not create `STAGING_SEED_DEMO_PASSWORD`.
- Seed: runtime server-identity check + atomic/serialized seeding; disposable-PG tests; negative control proven. DB-backed auth/session suite 29 files / 166 tests pass; preservation verifier PASS; raw lint 1,741 baseline errors, none in changed files.
- Gitleaks gap reconciled (merge commits, empty and non-additive commits); `-m` scan adds 0 groups; 57 groups classified; 0 confirmed live.
- Deployed production (`0bd9be9bd`, `release/website-acquisition-r2.2`) diverges from main by 22/634 commits: **an A-01 merge into main does not protect production**; the code patch applies cleanly to the deployed tree → hotfix route in package §17 (owner-gated; not built/deployed).
- Plan facts GitHub/Vercel: repo public, personal account, ruleset "Protect main" active; plan, security features and Vercel plan unreadable → owner navigation steps in package §16.
- Other workstreams (proof-branch concurrency tests, A-06, A-08, browser rejection journey, PR #752 closure) were NOT advanced in this round; they remain OPEN with unchanged dependencies.

## Update 2026-12-24: PR #753 corrective batch — CI-753-01..03 and hostile-audit HA-05/06/07 (this section is the single register for them; it is extended by each corrective commit)

Status vocabulary per row: LOCAL (disposable PostgreSQL), CI (automatic PR run), INTEGRATED (merged to main), PRODUCTION. Nothing here is INTEGRATED or PRODUCTION yet. PR #753 head `0dff759e` ran CI `51624864103` = FAILURE (actionlint and classification passed; build-and-test failed at the governance scan; DB verification failed at the DB suite; branch-protection failed closed).

| ID | Evidence / affected source | Reproduction | Correction | Tests and negative control | Status |
|---|---|---|---|---|---|
| CI-753-01 | `src/app/(authenticated)/owner/start-here/page.tsx:171` rendered a raw caught `Error.message` (new `unsafe-error-render`; 25 of 26 findings matched the frozen baseline, 1 new). | Reproduced: scanner on the pre-fix file = 1 new finding, exit 1. | Store the caught error; render `toOperatorSafeError(error, "load").error` (the canonical pattern used by my-decisions/work-breakdown). Baseline, scanner and rules untouched. | `governance:scan:strict` 0 new after; scan:auth, a77 20/20, ci-governance-check, recurrence, feature-preservation pass; owner-activation tests 155/155. | LOCAL fixed; CI pending |
| CI-753-02 / -03 | `src/__tests__/isolation/route-gate-matrix.db.test.ts` and `unwrapped-route-anonymous.db.test.ts` unconditionally wrote a summary file to a sandbox-only scratchpad path (ENOENT on GitHub runners, before the security assertions ran). Both were this programme's own investigation leftovers. | Reproduced: the write raises ENOENT where the directory is absent. | Removed the two unconditional writes; the optional `MATRIX_OUT` mechanism remains. No fake directory in CI. | Both tests ran on a freshly migrated disposable DB: 4/4 pass, so the real assertions (no gate break, no anonymous pass, no hostile-input 5xx, correct classification) executed and held. | LOCAL fixed; CI pending |
| HA-05 | `financial-execution-guard.service.ts` re-read the delegate with `is_active = true` only (no `suspended_at`/`offboarded_at`) and performed no business-eligibility check; it also passes `allowedTaskTypes: []` and a null task type. | Reproduced (3 failing tests before the fix): a suspended delegate, an offboarded delegate and a delegate whose whole-business assignment was withdrawn each started a financial action successfully. | The membership read now excludes suspended/offboarded rows under the existing `FOR SHARE` lock, and the canonical `assertBusinessEligibility` (the assignment-path rule) is applied inside the execution transaction (`DELEGATE_NOT_ACTIVE_MEMBER`, `DELEGATE_NOT_ELIGIBLE_FOR_BUSINESS`). | 4 new real-PostgreSQL tests: each refusal leaves the action unchanged and the restored authority succeeds (positive control); a racing suspension from a separate connection is serialised behind the lock; negative control = lock removed -> that test fails. 23/23 in the file. | LOCAL fixed for membership standing and business eligibility. **Task-type restriction: NOT changed — see ambiguity below.** CI pending |

HA-05 task-type ambiguity (documented, no policy invented): `allowedTaskTypes` is free text set per member (`member-authority.service`); no canonical task-type identifier exists for direct finance/budget actions (they carry `kind`/recommendation codes, not task types), and `approval-resolution.service.ts:255` deliberately passes an empty list ("task-type limits are irrelevant here"). Planned finance work that becomes a delegated task carries `taskType` (default `process_correction`) and IS restricted at assignment. Whether a member restricted to named task types may directly execute a financial action, and under which identifier, is an owner policy decision. **Merge blocker until decided.**

| ID | Evidence / affected source | Reproduction | Correction | Tests and negative control | Status |
|---|---|---|---|---|---|
| HA-06 | `owner-finance/verification.service.ts` read the action, checked independence/policy, created the verification and emitted the audit event as separate, non-transactional operations; `owner-budget/action-link.service.ts` `verifyBudgetOutcome` took participant and eligibility decisions before its transaction; `hasEligibleIndependentVerifier` counted suspended/offboarded members as eligible. | Reproduced on disposable PostgreSQL with deterministic interleaving (a separate connection holds the uncommitted change): finance verification proceeded against a concurrently cancelled action, a concurrently suspended verifier, and a concurrently hardened mandatory-independence policy; a failed mandatory audit write left a verification row with no audit event; a suspended member blocked a sole operator; budget verification proceeded with a concurrently suspended verifier. (The budget audit-failure case already rolled back — recorded as an existing control.) | Finance: one transaction taking the action row lock, the verifier-membership `FOR SHARE` lock and the policy-row `FOR SHARE` lock (order: action, membership, policy — the guard's order), re-reading status/completer/participants/eligibility inside it, and writing the verification and its audit event on the same transaction. Budget: the same locks and reads now inside the existing transaction. Eligibility counts only active, non-suspended, non-offboarded members. Advisory re-diagnosis and learning stay after commit (no transaction held across them). No blanket one-verification-per-action rule; repeated observations remain legitimate history. | 7 new real-PostgreSQL tests (5 finance, 2 budget) incl. 3 concurrent-writer waits, audit-failure rollback with a restored-store control, 3 competing submissions plus a later observation (4 rows, 4 audit events, no deadlock within 30 s); the failing-before-fix runs are the negative controls. Affected directories 3,919/3,919. | LOCAL fixed. Not covered: a mandatory policy row that is INSERTED concurrently (no row to lock; the verification is ordered before it — documented); CI pending |

| ID | Evidence / affected source | Reproduction | Correction | Tests and negative control | Status |
|---|---|---|---|---|---|
| HA-07 | `owner-finance/learning-bridge.service.ts`: the outcome signal was saved, then candidate creation/backlink failures were swallowed silently; a retry returned early because the signal existed, and `reconcileMissingFinanceLearningSignals` selected only verifications WITHOUT a signal. No other recovery mechanism exists (searched: the only callers are the bridge, the internal reconcile route and the scheduler handler; `effectiveness.service` states a null-candidate signal is never counted). | Reproduced (6 failing tests before the fix): a retry after a candidate-creation failure stayed unlinked; reconciliation found 0 gaps for a signal with no candidate; an interrupted backlink was not re-linked; concurrent recovery of a partial record produced no candidate. | One `ensureLearningCandidate` transaction under a per-verification advisory lock: re-reads the signal, re-links an EXISTING candidate for the same workspace/action/verification (no duplicate), else creates the candidate with its audit entry; candidate, audit entry and backlink commit together. An existing unlinked signal is resumed (reported `skipped` with reason `recovered`, since no new signal is created). Reconciliation now selects both gaps (no signal; signal with no candidate). A failed link is audited (error class only, no financial values) instead of silent. No schema change, no parallel learning system; classification, provenance, the human-promotion gate and cancelled-action exclusion are untouched (a rejected/ineligible outcome still produces a REJECTED candidate that is linked, never promoted). | 8 new real-PostgreSQL tests (retry completes, reconcile completes, interrupted backlink re-links without duplicate, 3 concurrent reconcilers + a retry = 1 candidate, complete record untouched, cancelled action not recovered, SELF_ATTESTED provenance preserved and unpromoted, other-workspace record untouched, lock-wait proof). Negative controls: existing-candidate reuse removed -> duplicate test fails; advisory lock removed -> lock-wait test fails. 3,927 tests in owner-finance/owner-mode/owner-budget pass. | LOCAL fixed; CI pending. Not yet exercised: a crash between the signal write and the candidate stage in a live process (covered by the equivalent persisted partial state). |

### Reconciliation of the remaining hostile-audit findings (HA-01..HA-15) against candidate `0dff759e` plus this batch — nothing below is marked fixed on inspection alone

| ID | Subject (owner's description) | Disposition | Status by environment |
|---|---|---|---|
| HA-01 | Next.js production security correction | Candidate B `49e4f80f` (unpublished, minimal, P0). Not in this candidate. | LOCAL evidence; CI/INTEGRATED/PRODUCTION: open |
| HA-02 | Hardcoded diagnostic credential and retired endpoint | A-01 correction prepared; Production containment (firewall rule, F09 410 contract) is not a code deployment; hotfix NO-GO for deployment. | LOCAL; PRODUCTION: contained by firewall only, open |
| HA-03 | Permanent shared Preview isolation | Finance-branch overrides in place; finance-branch `AUTH_SECRET` exposed once (accepted for source review only; rotation needs a no-exposure mechanism); general Preview `DATABASE_URL`/shared `AUTH_SECRET` unchanged. | open |
| HA-04 | Explicit whole-business and location eligibility; atomic multi-package planning | Addressed in the candidate (membership business scopes, canonical `assertBusinessEligibility`, atomic plan) — covered by the A-06/A-08 suites (full local regression 43,098 passed). This batch adds execution-time enforcement (HA-05). Not yet independently re-derived by a second reviewer. | LOCAL; CI pending; PRODUCTION open |
| HA-05 | Direct financial execution authority | Standing + business eligibility fixed and tested; task-type restriction is an owner policy decision (see above). | LOCAL partly; **merge blocker** |
| HA-06 | Financial verification consistency | Fixed and tested (finance and budget). | LOCAL; CI pending |
| HA-07 | Incomplete finance learning recovery | Fixed and tested. | LOCAL; CI pending |
| HA-08 | MembershipBusinessScope migration, runtime-role privileges | Migration `20261223000000` applies 216->217 and fresh 217/217; runtime-role proof 43/43 on the 217 schema (CI sequence replicated locally). Production application is a separate, unauthorized batch. | LOCAL; CI pending; PRODUCTION not authorized |
| HA-09 / HA-10 | Human proof reviewer cannot reject/dispute AI-prechecked evidence; missing planning, work-breakdown and finalization controls in the UI | Product-acceptance blockers, unchanged by this batch. Governed route and browser UI acceptance still required; no transition checks to be removed. | open |
| HA-11 | Migration predecessor checksum binding, chain validation, required-object verification | Present in the candidate (`migration-batch.mjs` hardening; successor manifest binds the Gate 2 manifest sha256; 23 successor tests; negative controls recorded). Gate 2 manifest byte-unchanged. | LOCAL; CI pending; PRODUCTION not authorized |
| HA-12 | Supported patched Node.js and Undici | Undici patch `e799568a` and Node 24.24.0 CI package `8bf93899` prepared, separate and unpublished. | open |
| HA-13 / HA-14 / HA-15 | Skipped/quarantined/expected-failure/unexecuted tests; six outstanding browser specs and test-process shutdown warnings; fail-closed release prerequisites | Open. Browser specs 06, 08, 10, 55, 56, 60 unresolved; the earlier stale-date diagnosis for spec 08 is WITHDRAWN (the experiment refuted it). | open |

### Browser spec 08 (budget EMERGENCY) — investigation record, 2026-12-24 (OPEN; nothing changed to make it pass)

- The earlier "stale budget period date" diagnosis is **withdrawn**: moving the seeded period to December 2026 still produced STABILIZE.
- The seed (`scripts/seed-e2e-owner.ts`) records a committed payroll obligation of 420,000 due in 5 days against a statutory reserve of 50,000, with `cashOnHand` only and **no bank balance**. Independently calculated reference cases through `classifyBudgetMode` (OPERATIONAL data confidence, the same obligation and reserve):

  | Case | Total liquid funds | Free cash after obligations | Reserve breached | Mode |
  |---|---|---|---|---|
  | cash in hand 30,000, bank balance unknown | unknown | not computable | not claimed | STABILIZE |
  | cash 30,000 + bank 0 | 30,000 | -440,000 | yes | EMERGENCY |
  | cash 30,000 + bank 570,000 | 600,000 | +130,000 | no | STABILIZE |

- Finding: the classifier now (since the 4–5 October 2026 changes "require complete liquidity for offensive Budget modes" and "unify liquid-funds semantics") refuses to claim a cash shortfall while the bank balance is unknown, so the seed's cash-in-hand-only position correctly abstains. Spec 08 asserts EMERGENCY from a position the product now deliberately treats as incomplete. The classifier's behaviour is consistent with the owner's liquidity rule, so it was NOT altered; EMERGENCY was not downgraded to pass.
- Proposed correction (not made in this batch, fixture-only, needs the spec/seed change to be reviewed): seed a known bank balance (bankBalance 0 reproduces the intended cash-risk) and keep the EMERGENCY assertion. Status of this correction: PROPOSED; confirmation by running spec 08 on a seeded browser database remains required. Specs 06, 08, 10, 55, 56 and 60 stay OPEN.

### Open gap recorded by HA-05 (not fixed in this batch)

`assignAction` (financial assignment) does not check business eligibility, so a person can be assigned an action that the execution guard will then refuse (no eligible business scope). The guard is the safe side; the assignment-time check is a separate usability/consistency correction and stays open.

### Affected browser journeys for this batch (2026-12-24) — NOT EXECUTED to completion; recorded as a limitation, not as a pass

`clean-owner-first-run-journey.spec.ts` and `low-literacy-support-flow.spec.ts` (the specs that visit `/owner/start-here`, the only UI file touched, and only on its load-error branch) were attempted on a fresh loopback database with a local dev server. Both stop in the shared helper `tests/browser/first-run-helpers.ts:39` before reaching any page this batch changed: the helper waits for `/reset-password?…setup=1` (query string), while the product redirects to `/reset-password#token=…&setup=1` (hash; `src/app/verify-email/page.tsx:66`). Neither file is in this batch's diff and the verify-email path has no change since main, so this is pre-existing helper/product drift (classification: regression-test/baseline defect), not caused by this batch. It is a newly identified item alongside specs 06/08/10/55/56/60 and stays OPEN; it was not fixed here (no broad browser changes in this batch). The start-here error branch itself is covered by the governance unsafe-error-render scan (0 new) and by `toOperatorSafeError` unit coverage; it has no browser evidence.
