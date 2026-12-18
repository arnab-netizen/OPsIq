# Stage 7 — consolidated owner approval package (preparation only)

Prepared 2026-12-08 on `claude/r6-integration-candidate`. **Nothing here is executed, merged, deployed, migrated, provisioned or accepted.** RELEASE_HOLD stays in force. No invariant is proven by this document; no stage is closed.

## 1. Identity and baseline

| Item | Value |
|---|---|
| Verified green baseline | `990cf7f0` (LANE_B 47988454114 passed) |
| Run 47998839237 at `8d2409e1` | **success** |
| Evidence head for this package | `f201297e`: LANE_B run 48011277195 **success** (completed 2026-12-08T08:02Z). Later commits on the branch are documentation only |
| `origin/main` | `934ed3e9` (2026-12-03); the R6 branch is 89 commits ahead of it |
| Authorised evidence subject today | D-18 `closure_subject_sha` = `0c06fe43…`; it is **not** a deployment candidate (D-1) |

## 2. Owner decisions recorded (present-day, not reconstructed)

| Id | Decision | State |
|---|---|---|
| D-1 | An explicitly authorised exact deployment candidate SHA is required | issued; recorded in `deferred_amendments` A1; text amendment applied with the transition |
| D-2 | Exact migration inventory, disposable upgrade proof, compatibility verification, verified recovery | issued; A2; satisfied by section 4 for the preparation half, hosted half pending |
| D-3 | Actual deployed-environment fail-closed configuration acceptance (a local preflight exit code is not evidence) | issued; A2; procedure in section 7 |
| D-4 | Retain `ci` | applied 2026-09-01 |
| D-19 | Evidence-subject transition prepared, **not activated** | section 8 |

No invariant waivers. Stage 7 contract and S7-I3 `executable_evidence` text are unchanged until the amendment is applied with the transition.

## 3. Production identity (read-only metadata, 2026-12-08; credentials never read)

Correction: an earlier draft of this section read ledger and privilege facts from the disposable restore-proof Neon branch (the MCP default). They were re-queried on the production branch and the values match.

| Item | Confirmed value | Source |
|---|---|---|
| Vercel Production deployment | `dpl_CMkKGnPaWFzR2HYZNxNDWfHeKqw6`, built from `c807a485` (a `release/*` commit; **not** on `main`) | Vercel MCP |
| Neon project / branch | `patient-lake-61323111` ("OPSIQ NEW") / production branch `br-purple-boat-ayjn6zl6` (a second branch, `br-odd-wind-ayut9bkh`, is the disposable restore proof) | Neon MCP |
| Database / endpoint | `neondb` / `ep-empty-sky-ay1e6c27` (the owner pins the direct, non-pooler host as `expected_database_host`) | Neon MCP |
| Effective runtime role | `opsiq_app` (no superuser, no bypassRLS), pooled | SQL on the production branch |
| Ledger | 193 finished, 0 unfinished; newest `20261119140000_subscription_stripe_subscription_created_at`; anchor count 193, sha256 `633630d1ea76f700f26ec986ba14a98b09b8f1135bde695381478d045411305d` | SQL |
| `audit_events` | 1,520 rows; `opsiq_app` currently holds SELECT, INSERT, **UPDATE, DELETE** | `has_table_privilege` |
| `outcome_learning_facts` | does not exist | SQL |
| `OPSIQ_REQUIRE_RUNTIME_ROLE` value | **unverified** (value not read) | n/a |

Production-only commits: `c807a485` and 20 other `release/*` commits are ancestors of the R6 branch but not of `main` (`934ed3e9`). They reach `main` only through PR-B (the full R6 tree), which therefore also preserves the FirstTry website separation. PR-A carries none of them and is never deployed.

## 4. The five pending migrations and the two-merge plan (existing tooling, scanner not bypassed)

| Migration | Scanner | Path |
|---|---|---|
| `20261206000000_finance_verification_separation_of_duty` | was FAIL (CHECK on an existing table must be NOT VALID); **fixed** (`NOT VALID`; enforced for new rows) | MAIN_BATCH |
| `20261206010000_engagement_experiments` | PASS | MAIN_BATCH |
| `20261206020000_proof_process_task_link` | PASS | MAIN_BATCH |
| `20261207010000_outcome_learning_facts` | PASS | MAIN_BATCH |
| `20261207010001_outcome_learning_facts_guards` | FAIL by design (functions, triggers, dollar quoting) | **MAIN, `migration_name` = this, sole pending migration** |

`MAIN_BATCH` refuses any extra pending migration (`PENDING_SET_MISMATCH`) and `MAIN` refuses more than one, so the two paths cannot share a merge. Two merges remain necessary. They are made safe by construction:

* **PR-A is schema / migration / release tooling only** (no operational R6 code). Base `934ed3e9` (current `main`), head `1f561c021c622b0e429e9bf61789d78823587984` (local, **not pushed**, no PR). Exact **9** changed files (an earlier "10" wrongly counted `.claude/deployment_preflight_report.json`, a build-regenerated working-tree file that is not in the commit; remote diff vs `934ed3e9` read back = 9): `.claude/production-migration-batches/2026-12-08-r6-governed-learning-additive.json`; `docs/opsiq/ci/PRODUCTION_BATCH_MIGRATION_RUNBOOK.md`; the four additive `prisma/migrations/2026120*/migration.sql` files (`20261206000000`, `20261206010000`, `20261206020000`, `20261207010000`); `prisma/schema.prisma`; `src/__tests__/deployment/migration-batch-gates.test.ts`; `src/lib/prisma-workspace-enforcement.ts`. All changes are additive (new tables, new nullable columns, a `NOT VALID` CHECK); no learning service, route, UI or guard is included.
* **PR-B** = the full R6 tree on top of `M1` (adds the guards migration, learning services, the append-only triggers and all runtime guards). Its tree must equal the R6 code tree (D-1, section 8).

**Intermediate-state safety (M1 merged and migrated, PR-B not yet merged):**
1. *No intermediate deployment.* `vercel.json` sets `git.deploymentEnabled.main=false` and `scripts/vercel-ignore-build.mjs`; deployments only come from `release/*` or the deploy hook; `redeploy_after_migration=NO` for the batch. Nothing deploys M1.
2. *No unguarded learning reachability.* PR-A contains no operational learning code, so nothing can write the new tables. The new tables are inert until PR-B.
3. *Old-runtime compatibility.* Production's running build (`c807a485`) predates these migrations; every change is additive (new tables, nullable columns, NOT VALID CHECK, no drops/renames, no NOT NULL without default), so the old runtime reads and writes as before. The disposable upgrade proof confirms the schema applies cleanly under the old table set.
4. *Final guard coverage.* The guards migration is applied via MAIN as the sole pending migration after M2 is merged; the CI release gate refuses a production build while any migration is unapplied (`PRODUCTION MIGRATION REQUIRED`), so M2 cannot be deployed before its guards migration is applied.
5. *Exact-SHA acceptance.* Each merge and each migration run is approved at its own named SHA (section 6).

**PR-A verification (local, fresh database `opsiq_pra`, ran in a separate worktree at the exact head):** `npx tsc --noEmit` clean; `npx prisma validate` valid; additive scan PASS on the four files; `npm run build` exit 0 (Next 16.4.5 Turbopack); `lint:ratchet` `LINT_RATCHET_PASS` (0 changed-file errors, warnings 825 vs baseline 871); `migration-batch-gates`, `migration-additive-scan`, `migration-release-signal`, `production-migration-release-gate` = 4 files / 258 tests passed. Full local suite at the exact head (db `opsiq_pra`): 2026 files passed, 3 failed, 4 skipped; 42,641 tests passed, 5 failed, 1 expected failure, 93 skipped. The 3 failing files (`admin-operability-db`, `customer-access.db`, `capacity-alerts.db`) fail identically (6 tests) when the same files run on the unmodified base `934ed3e9` against the same local database, so they are local-database-state failures (leftover rows from the full run), not caused by PR-A; remote LANE_B (`workflow_dispatch`, `use_neon_secrets=false`, fresh throwaway database) run 48119523239 at exactly `1f561c02…`: **success**, 446 files passed / 4 skipped, 3690 tests passed, 1 expected failure, 90 skipped, 0 failed; `capacity-alerts.db` (8) and `customer-access.db` (7) pass in it. The local failures are therefore not PR-A defects; the evidence is the clean-database run, not the baseline comparison. LANE_B is not `ci.yml` (PR-only; not run). **Not yet remote CI**: `ci.yml` runs only on `pull_request`, and no PR may be opened without approval (section 17).

Manifest: `.claude/production-migration-batches/2026-12-08-r6-governed-learning-additive.json` (4 migrations, anchor above, per-file sha256, derived `creates`, `rollbackSql`).

**Disposable upgrade proof (D-2), local PostgreSQL 16:** 193 migrations applied → 4 additive applied → guards applied → manifest `rollbackSql` run in reverse → all five re-applied. **Not proven:** a production-sized rehearsal and Neon branch behaviour (section 13).

**Hazard:** the unmerged `20261206000000` text changed, so any database that applied the old text must be recreated. Production never applied it.

## 5. Append-only audit privilege cutover (corrected)

Correction: `RUNTIME_APPEND_ONLY_TABLES` is **absent** from `main` `934ed3e9`, from production `c807a485` and from PR-A (`1f561c02…`; PR-A does not change `role-topology.ts`); it exists only in the full R6 candidate (PR-B). The earlier statement that the first migration establishes append-only audit privileges was **unsupported**.

Corrected sequence. The reconcile gate runs automatically after every MAIN/MAIN_BATCH migration (standing authorisation 2026-11-18) using the code at `expected_main_sha`:
* After PR-A/`M1` (gate 2): the reconcile runs the **old** topology. It grants `opsiq_app` access to the new tables but leaves `audit_events` SELECT/INSERT/UPDATE/DELETE unchanged. No append-only effect is claimed or expected at gate 2.
* After PR-B/`M2` (gate 4): the reconcile runs the R6 topology and is the **first** point at which `opsiq_app` loses UPDATE/DELETE on `audit_events`. Production's runtime identity is already `opsiq_app`, so no `DATABASE_URL` change or extra deployment is needed.
* Verification at that point with the actual runtime identity: `has_table_privilege('opsiq_app','public.audit_events', …)` UPDATE/DELETE = false, SELECT/INSERT = true, plus `opsiq-role-cutover.ts verify --phase post` and `probe`. Rehearsal on the disposable branch (R6 topology): U/D true/true → false/false, `ROLE_TOPOLOGY_VERIFY=PASS`.
* Compatibility: no runtime code path updates or deletes `audit_events` except the erasure group role. Emergency widening (owner-authorised): restore `OLD_RUNTIME_URL`.

## 6. Exact-SHA sequence (per-gate owner approvals; production execution is not authorised by this document)

Ordering conflict resolved: the deployment candidate cannot be an unknown future SHA. Instead:
* **D-1 candidate rule (named now, bound later):** the candidate is the final merge `M2` **iff** `git diff --exit-code <R6 code head> M2 -- . ':!docs' ':!.claude'` is empty (tree equality of all code and migrations at the named R6 code head `f201297e…`/its successor documented in section 1). The owner then confirms `M2` in writing at gate 3; no SHA is authorised before it exists.
* **D-19 is activated only after the M2 deployment is READY** (section 8), never earlier.

Gates (each a separate explicit written approval at an exact SHA; nothing executes before):
0. Push of `claude/r6-pr-a-schema-release` (head `1f561c02`): **done** (Gate 0 accepted); LANE_B success. Gate 1A: PR #743 opened for verification only.
1. Approve merging PR-A (#743) at its exact CI-green head → `M1`.
2. `Migrate Production Database`, `mode=MAIN_BATCH`, `confirm="MIGRATE PRODUCTION BATCH"`, `batch_id=2026-12-08-r6-governed-learning-additive`, `expected_main_sha=M1`, `expected_database_host=<owner-pinned direct host>`, `redeploy_after_migration=NO`; approval of `production-operator` **includes the automatic runtime-role reconcile**, which at this gate has no append-only effect (section 5). Precondition: a fresh Neon snapshot (section 13).
3. Approve PR-B at its exact CI-green head, with the tree-equality check above → `M2`.
4. Same workflow, `mode=MAIN`, `confirm="MIGRATE PRODUCTION"`, `migration_name=20261207010001_outcome_learning_facts_guards`, **no `expected_main_sha` input is enforced in MAIN mode** (it is enforced for MAIN_BATCH only); MAIN's identity control is the dispatch-identity guard: the job fails unless the checked-out HEAD equals `GITHUB_SHA`, the SHA the run was dispatched on. The owner therefore dispatches from `main` only when `main` HEAD is exactly the authorised `M2` and verifies `M2` in the run's first log lines before approving `production-operator`; `redeploy_after_migration=NO`; the reconcile now applies the append-only topology (section 5).
5. Set `AI_BOUNDARY_ATTESTED_SHA=M2` (section 9), then **one** production deployment of `M2` (deploy hook, `RUNTIME_ROLE_RECONCILED=true` satisfied by step 4). Minimum deployments: none for PR-A/M1, exactly one for M2. No second deployment for the privilege change.
6. Post-deploy: smoke, privilege proof with `opsiq_app`, log observation for `42501`, hosted acceptance (section 7), then D-19 (section 8).

## 7. D-3 and hosted acceptance (existing tooling)

`/api/health`, `/api/readiness`, `/api/startup`, `/api/internal/build-info` and `scripts/production-smoke.mjs <BASE_URL>` exist; none of them proves fail-closed behaviour by itself. Acceptance requires, on a **non-production deployment of the candidate SHA**, removal of one REQUIRED variable at a time and observation that `/api/readiness` returns not-ready and the unsafe operation is refused; then the same smoke on production, read-only, with the `production-smoke` environment. Required set (D-3's list) comes from `scripts/deployment-preflight.mjs`; the live check is a new capture lane under `stage7-capture` (owner authorises per invariant, gap G-4). Production is not modified by the fail-closed test.

## 8. D-19 transition proposal (inactive)

Subject becomes the **final merged release identity `M2`** only after: both merges and both migrations are done; `M2` satisfies the D-1 tree-equality rule; LANE_B and main integration are green at `M2`; the Vercel deployment of `M2` is READY and `AI_BOUNDARY_ATTESTED_SHA=M2`. Until then D-18 `0c06fe43` stays authoritative. The activation is one owner-authorised commit changing `closure_subject_sha` and lineage in the contract and ledger; it does not carry D-18's artifacts forward.

## 9. AI_BOUNDARY_ATTESTED_SHA (not provisioned)

`runtimeMatchesBoundaryAttestation` returns NONE only when the running build's `VERCEL_GIT_COMMIT_SHA` (or `GITHUB_SHA`) equals `AI_BOUNDARY_ATTESTED_SHA` and the audit chain verifies. Procedure against the final reviewed runtime `M2`: (1) CI at `M2` passes `ai-mutation-boundary.test.ts` and `outcome-learning-fact.db.test.ts`; (2) the owner approves setting the Vercel Production variable `AI_BOUNDARY_ATTESTED_SHA=M2` **before** the M2 deployment is built (Vercel env writes are owner-approved; no secret value is involved); (3) after deployment `/api/internal/build-info` must show `M2`. Any later commit is automatically unattested. Operations before attestation, or without provenance, stay UNKNOWN. A static test is evidence for that commit only.

## 10. Signing key and protected environments (G-1…G-8, live metadata, names only)

| Gap | Actual state | Needed |
|---|---|---|
| G-1 | `proof_artifacts` still free strings | follow-up wiring; no invariant closes without an ACCEPTED artifact |
| G-2 | `EVIDENCE_SIGNING_KEY` **is** provisioned (environment secret, 2026-09-01) | none (rotation is separate) |
| G-3 | `stage7-evidence-signing` has a branch policy only: **no required reviewers; admins can bypass** | **Preparation done, not applied** (section 10a) |
| G-4 | capture, control-plane, owner-attestation and trusted-verifier workflows exist; 9 artifacts | owner authorises captures for the invariants with none |
| G-5 | `EVIDENCE_OWNER_LOGINS` not verifiable from repository secrets (variable/secret not listed) | `EVIDENCE_OWNER_LOGINS` is **not a repository or environment variable** (only `GSC_*` variables exist; environment has none): it must be created; owner confirms the allowlist value (section 10a) |
| G-6 | A1 (D-1), A2 (D-2, D-3) issued, not applied | applied with the transition |
| G-7 | runtime-log retention ~1 h: LANE_C capture must be synchronous with the observation | operational constraint, not a decision |
| G-8 | `main` **is** in the environment's branch policy | none |

### 10a. Evidence-signing environment hardening (prepared, not executed)

Live state: `stage7-evidence-signing` (id 21009232197) has a custom branch policy only; `can_admins_bypass=true`; no required reviewers; secret `EVIDENCE_SIGNING_KEY` present. Existing tooling can perform it: Composio `GITHUB_CREATE_OR_UPDATE_AN_ENVIRONMENT` (PUT) with `reviewers=[{"id":238303885,"type":"User"}]`, `prevent_self_review=false` (sole owner cannot self-review otherwise), `deployment_branch_policy.custom_branch_policies=true`; environment PUT does not delete secrets or branch policies. Admin bypass is **not** a parameter of the available tool schema, so disabling it needs the GitHub UI or `gh api` with admin scope (owner-only unless approved). Verification after approval: GET the environment (reviewer present, `can_admins_bypass=false`, branch policy intact) and confirm the secret name is still listed. Owner-only: choosing the allowlist value for `EVIDENCE_OWNER_LOGINS` and (if Composio cannot) the bypass toggle. Not executed: repository settings are unchanged until the owner approves.

`production-operator` and `production-smoke` require reviewer `arnab-netizen` (`prevent_self_review=false`, admin bypass off). Credentials were never read or exposed.

## 11. The sixteen invariants — evidence today vs. needed

| Inv | Lane | Today (CI/internal only, subject `0c06fe43`) | Needed |
|---|---|---|---|
| I1 | C | PASS | recapture at the D-19 subject against the D-1 candidate |
| I2 | C | PASS | recapture; D-2 proof is the preparation above |
| I3 | C | none | D-3 hosted fail-closed capture |
| I4 | C | **FAIL** | production auth probe at the new subject |
| I5 | C | **FAIL** | boundary probe at the new subject |
| I6–I9 | F | none | real pilot activity by the owner (Finance workflow) |
| I10 | C+E | C FAIL, E PASS (simulation) | LANE_C recapture after the privilege cutover |
| I11 | E | PASS, target `ci` | recapture at the new subject |
| I12 | E | PASS | recapture |
| I13–I15 | F | none | owner's unaided cycle, feedback, outcome with baseline |
| I16 | OWNER | none | owner issues `FACTORY_STAGE_7_ACCEPTED`; only the owner can |

None of this is hosted-environment or real-owner evidence. I4, I5 and I10(C) record failures that must be understood, not waived.

## 12. Private-owner operational acceptance (existing Finance workflow)

Owner-run, in the production application: finance snapshot → diagnosis → governed action (owner approval) → completion by the owner or delegate → independent verification (separation of duty is enforced; the reviewer must differ from the completer and the verifier) → learning candidate → human review → 30-day observation → admission → promotion; the next diagnosis consumes only admitted, promoted, independent outcomes after `MIN_SAMPLE` (3). A single real cycle gives I6–I9 and I13–I15 inputs; it cannot satisfy the sample minimum for influence.

## 13. Recovery — four distinct classes (target corrected)

| Class | Instrument | Not covered by it |
|---|---|---|
| Application | Vercel rollback to the **current** Production deployment `dpl_CMkKGnPaWFzR2HYZNxNDWfHeKqw6` (`c807a485`). The September D-18 deployment is **not** the rollback target | database state, grants |
| Database | Neon restore. **Verified facts:** retention window 21,600 s (**6 hours**, plan `launch_v3`); the only manual snapshot is `snap-calm-wind-ayw5rdka` (2026-11-22, stale); **no snapshot schedule**. A restore from a point inside 6 h is the only recovery that does not need a new snapshot. Manifest `rollbackSql` is **documentation only** | privilege, config |
| Runtime configuration | restore the previous Vercel env set (`DATABASE_URL`, `OPSIQ_REQUIRE_RUNTIME_ROLE`, `AI_BOUNDARY_ATTESTED_SHA`) and redeploy | database content |
| Privilege | re-run reconcile; to widen (emergency) restore `OLD_RUNTIME_URL`; keep owner credential staged | schema, data |

**Restore feasibility:** a disposable branch (`br-odd-wind-ayut9bkh`) exists and was created from production, which shows branch creation works; a **point-in-time restore of the production branch was not performed** (it would be destructive). Needs owner approval before gate 2: (a) a fresh manual snapshot immediately before the batch migration (Neon `create_snapshot`, non-destructive, small cost) and (b) a restore rehearsal onto a new branch from that snapshot, recording row counts. Until (a) is done, recovery depends on the 6 h window, so gates 2 and 4 must each run within 6 h of their pre-migration recovery point. `OLD_RUNTIME_URL` alone is configuration recovery only.

## 14. Verification added in this package (reproduced defects only)

* Latest approving reviewer's independence was not re-checked under the promotion lock: a conflicted APPROVED review landing after the pre-lock reconcile was **promoted** (reproduced, `promoted=true`). Fixed: the check runs on the transaction client.
* Review audit was written after the transaction and failures were swallowed. Fixed: review and audit entry commit together; a failing audit rolls the decision back.
* `migration-batch-gates` failed 6 tests on the unmodified branch HEAD (fixture coupled to the live tree). Fixed.
* `EngagementExperiment` and `OutcomeLearningFact` were missing from the workspace-enforcement registry. Registered.

## 15. Commercial and Stage 8 records

* Metricool brand 7085178, provider evidence read 2026-12-08: post `456807198` (due 11:00 IST) **PUBLISHED** on LinkedIn (`urn:li:share:7535938925194940418`); `455156878`, `455156926`, `455662664` also PUBLISHED; `455656841` is PENDING for 2026-12-09 11:00 IST. A published post is not a customer outcome. Day 7 stays 2026-12-12. Cold email stays prohibited; FirstTry stays separate.
* Paddle sandbox evidence is preserved (hosted checkout, captured payment, approved refund replayed through the signed webhook in `paddle-hosted-checkout-refund-replay.db.test.ts`). Sandbox payments are not live billing.
* Stage 8 functionality is unchanged; no deletion or replacement was made.

## 16. Unresolved owner decisions

1. Authorise the deployment candidate SHA (D-1) and, when ready, activate D-19.
2. Approve the redefined two-merge plan (section 4: PR-A schema/migration/tooling-only) and gate 0 (push of the PR-A branch).
3. Add required reviewers to `stage7-evidence-signing` (G-3); confirm `EVIDENCE_OWNER_LOGINS` (G-5).
4. Authorise captures per invariant. I4/I5/I10(C) root cause is known (section 17); re-provisioning the acceptance owner account is an owner approval.
5. `AI_BOUNDARY_ATTESTED_SHA` provisioning at `M2`.
6. Apply or hold `audit_events` privilege cutover and runtime-role switch (section 6, step 6).
7. Stage 8: the original contract text is not in the repository; its functionality is preserved; ratification remains the owner's.
8. Final pricing and RB4 stay open and do not block this package.

## 17. Finalisation record (2026-12-08) — I4/I5/I10, invariants, first approval

**I4/I5/I10(C) — cause not yet determined (no waiver, no assumption).** Observed: on 2026-09-06 against `dpl_8owYgFhBFFwCPUfs2LMHBeQdGzgm`, the I10 probe logged `owner_login_failed: HTTP 401` for the secret-held acceptance account while the same deployment's unknown-user and wrong-password probes correctly returned 401 (I4 artifact). Run logs have expired (>90 days) and the account email is a repository secret, so the account could not be located by read-only SQL (no user matches accept/stage7/probe). Candidate causes, all unexcluded: stale/rotated `PRODUCTION_ACCEPTANCE_PASSWORD`; wrong `PRODUCTION_ACCEPTANCE_EMAIL`; account absent, inactive or without a hash; login-rate limiting; a login-route behaviour change. Determination needs one owner-approved, read-only check of that account's existence/`is_active`/hash presence via the existing inspector (`scripts/inspect-acceptance-fixture-operator-target.ts` pattern) or a fresh probe run; no reset is performed or implied. LANE_C is recaptured at the D-19 subject after the privilege cutover. Until then I4, I5 and I10 stay FAIL/none.

**I4/I5/I10(C) — additional engineering finding, 2026-12-17 (the 2026-09-06 cause is still not determined; no waiver).** All three probes authenticate with one request, `POST /api/auth/login`, and require HTTP 200 plus a `user` object and a session cookie (`scripts/stage7-probes/s7-i4-auth-check.mjs` lines 156-199; `s7-i5-boundary-check.mjs`, `s7-i10-audit-check-lane-c.mjs` `getOwnerSession`); none handles a second factor (`grep -ci mfa scripts/stage7-probes/*.mjs` = 0). Current main's login route (`src/app/api/auth/login/route.ts`, "mfa_check") answers an account with an active TOTP or passkey factor with HTTP 200 `{ mfaRequired: true, challenge, methods }` and NO session cookie. Consequence once Gate 2 applies `user_mfa`/`user_passkeys` and the owner enrolls a factor (privileged finance actions require assurance, so the genuine pilot owner is expected to enrol): the probes would record `login_response_has_user` / `session_cookie_absent` failures even with correct credentials. Therefore two independent conditions can fail these probes: (a) the acceptance account's existence, credentials and state in production (the 2026-09-06 HTTP 401; owner-only read-only check, not performed), and (b) the probes' lack of an MFA path against a factor-enrolled account. Owner decision needed before D-19 capture: either the acceptance account stays factor-free (which contradicts using the pilot owner) or the probe contract is extended with a challenge-redeem step (`POST /api/auth/mfa/verify`) under the existing control-plane parity test. Neither change has been made.

**Preserved unchanged:** the sixteen invariants S7-I1…I16, the five closure conditions, the `closure_subject_sha` D-18 `0c06fe43` until D-19, and all Stage 8 functionality. No invariant is proven by this document; nothing is self-accepted.

**PR-A remote evidence:** Gate 0 is complete: branch pushed, remote SHA `1f561c02…` read back, 9-file diff confirmed, LANE_B run 48119523239 success (section 4). Gate 1A: PR #743 opened at that head against unchanged base `934ed3e9`; required status check `branch-protection`; no merge without separate exact-SHA approval.

**Genuine owner-only actions** (everything else was prepared with existing tooling): (1) approve the merge gate and later gates 2–6; (2) approve a pre-migration Neon snapshot and restore rehearsal; (3) disable admin bypass on `stage7-evidence-signing` if Composio cannot, and choose `EVIDENCE_OWNER_LOGINS`; (4) approve acceptance-account re-provisioning; (5) set `AI_BOUNDARY_ATTESTED_SHA` and pin `expected_database_host`; (6) name the D-1 candidate at gate 3.

**Next approval required:** gate 1 — written merge approval for PR #743 at exact head `1f561c021c622b0e429e9bf61789d78823587984`, after all blocking checks pass. Merging does not migrate, deploy or change grants.

## 18. Gate 1A finding — PR #743 blocking CI failure (no SHA change made)

PR #743 (head `1f561c02…`, base `934ed3e9` unchanged) job **DB Verification** failed in the PR-only dedicated-database step: `qbo-erasure.db.test.ts` "every table with a soft-link-looking column is handled or explicitly reviewed" received `["engagement_experiments","outcome_learning_facts"]`. The main-suite step (446 files / 3703 tests) passed. Root cause: this guard runs only on a dedicated database, so LANE_B (run 48119523239) did not exercise it; both new tables carry soft-link-looking columns (`engagement_id`, `linked_*_id`, fact `…source…_id`) and neither is in `HANDLED_TABLES` or `REVIEWED_NOT_HANDLED`. `git grep engagement_experiments HEAD -- src` is empty, so the **full R6 candidate (PR-B) has the same defect**. Closing it needs a human classification (add both to `REVIEWED_NOT_HANDLED` with the residue-scan reasoning, or handle them in erasure) — a one-file test change that alters the PR-A head and therefore requires renewed owner approval of the new exact SHA. Not done.

Also recorded for Gate 1A: the branch push produced a Vercel **preview** build (`dpl_GajvJEbBnpZHV9piMTCRbLsZ3XXz`, READY, target null, no production alias; project SSO protection covers all previews; the build runs only `prisma generate` + `next build`, no migration). Preview-scoped `DATABASE_URL` entries exist and their target database could not be verified (values are sensitive and were not read) — owner to confirm they do not point at production. Acceptance-account DISCOVER run 48135953264 is dispatched from `main` at `934ed3e9` and waits on the `production-operator` approval; no result yet.

### 18a. Targeted correction (prepared locally; successor head not pushed, authorised SHA `1f561c02…` unchanged on the remote)

* **Contract investigated.** `residueScan` (`qbo-erasure.service.ts`) visits every public table, every uuid/text/varchar/json(b)/array column except `id` and the workspace column, scoped to the erased workspace; a hit in any table outside `HANDLED_TABLES` is an `UNREGISTERED_REFERENCE` blocker and approval is refused (`BLOCKERS_PRESENT`). Both tables are human-authored (`engagement_experiments`: owner experiment document and links; `outcome_learning_facts`: append-only human attestations), so erasing them by id would silently destroy human records; they are classified in `REVIEWED_NOT_HANDLED` (the guard assertion is unchanged) and stay inside residue verification.
* **Proof (dedicated non-superuser DB, `opsiq_erasure_test`, schema owner without superuser):** per table — linked reference blocks, embedded reference blocks (row retained, nothing erased); unrelated row neither blocks nor is destroyed; another workspace's rows (linked and embedded) neither block nor are touched; plus a test that neither table is in `HANDLED_TABLES` and `residueScan` returns hits for both. `qbo-erasure.db.test.ts`: 36/36 pass locally in both the PR-A tree and the full R6 tree (the R6 guards migration additionally requires `evidence_ref` = `proof:<uuid>`, which the seed now satisfies); `tsc` clean; `lint:ratchet` pass.
* **Successor (local only):** PR-A branch commit `9abafc9e78e1d766b0393f3db4e1d698a21c9bb3`, one changed file, `src/__tests__/privacy-erasure/qbo-erasure.db.test.ts`. The same change is carried into the R6 candidate for PR-B. The previous SHA authorisation does not authorise merging the successor.
* **Preview isolation: NOT established — push held.** Vercel Preview `DATABASE_URL` is a generic encrypted variable (id `WJBO7pxx…`, last updated 2026-09-12, flagged `readable-secret`) plus four branch-scoped sensitive ones. The host cannot be read without decrypting a credential, which is not permitted; metadata gives no host. The repository has no runtime preview-database guard (the existing control is the manual check in `PUBLIC_BETA_SEA_RUNBOOK.md`/`RUNTIME_ROLE_CUTOVER.md`: compare hostnames, Preview must not equal Production). Owner action: confirm the Preview `DATABASE_URL` host differs from `ep-empty-sky-ay1e6c27…` (or repoint it to a disposable Neon branch). Until then no further push to the PR-A branch, because every push builds a Preview.
* **Acceptance diagnostic:** run 48135953264 was dispatched with `mode=DISCOVER`; only the DISCOVER step (`PGOPTIONS=-c default_transaction_read_only=on`, read-only inspector) runs for that mode; APPLY and the provisioner `--apply` steps are gated on `mode == 'APPLY'`. It is waiting on the `production-operator` approval; no result yet; no reset.

### 18b. Successor verified (PR #743)

* **New exact head:** `e6f1df056d1630106ad38b866d41f9d71d0aff10` (parent chain: `1f561c02…` → `9abafc9e…` → this). Base `934ed3e9` unchanged. Previous SHA authorisation does **not** authorise merging this head.
* **Complete diff vs base (12 files):** the original nine, plus `src/__tests__/privacy-erasure/qbo-erasure.db.test.ts` (two tables classified reviewed-not-handled + hostile residue-scan tests), `src/__tests__/deployment/vercel-release-hold-freeze.test.ts` (asserts exactly the keys `main` and `claude/r6-pr-a-schema-release`, both `false`), and `vercel.json` (one added key `"claude/r6-pr-a-schema-release": false` under the existing `git.deploymentEnabled`; `main=false`, `ignoreCommand`, cron unchanged). The key persists on `main` after merge, harmless and covered by the test; it can be removed in a later reviewed change.
* **Why suppression is established:** `git.deploymentEnabled` is evaluated from the incoming commit's own `vercel.json` (the existing freeze test records this was verified on non-production branches on 2026-11-25), so it applies to the commit that introduces it. Empirically confirmed: Vercel lists **no deployment** for `e6f1df05…` and the only deployment on the branch remains the earlier Preview `dpl_GajvJEbBnpZHV9piMTCRbLsZ3XXz` (`1f561c02`).
* **Evidence:** dedicated non-superuser erasure proof 36/36; Vercel/cron/env-contract/batch-gate tests 93/93; `tsc`, `lint:ratchet` clean; LANE_B run 48173165694 success; PR run 48173163666 success; required check `branch-protection` success; PR mergeable `clean`.

## 19. M1 merge record and Main Integration repair path (2026-12-10)

* **M1 = `08482e1c100b3d3d3436d7ae340eddd50b488754`** — PR #743 merged at its exact authorised head `e6f1df05…` over base `934ed3e9…`. No Vercel deployment exists for M1. Production `_prisma_migrations` re-read after the merge: 193 rows, sha256 `633630d1…305d`, 0 unfinished — **no migration occurred**. RELEASE_HOLD intact. Gate 2 not executed.
* **Main Integration run 48410351364 at M1: FAILED (classification: configuration defect + implementation defect, pre-existing; last green 2026-09-20).** (1) `main-integration.yml` sets `OPSIQ_DB_TARGET=ci` with no `DATABASE_URL`; the datasource guard refuses `prisma generate` (reproduced locally: "OPSIQ_DB_TARGET=ci requires DATABASE_URL to be set"; with the job's throwaway URL it generates). (2) Every `npm ci` retry loop exited with the status of the last `sleep`, so three failed installs reported success; the failure surfaced at `tsc`. Both instances fixed in R6 commits `0a67baa9` (13 files: 12 workflows + `workflow-validation.test.ts`) and `848d2b94` (`main-integration.yml`).
* **Fail-closed proof (executed, not static):** all 22 `npm ci` retry steps across the workflows were extracted and executed under a failing `npm` shim — each ran exactly 3 attempts, exited non-zero and never reached the following command; under a succeeding shim all 22 pass. actionlint v1.7.12: 6 findings at M1 and the same 6 on the fix (none introduced; one is `codecov/codecov-action@v3` in the always-run, `fail_ci_if_error:false` upload step of Main Integration — **unverified whether it can fail the job; not changed**, flagged for the repair PR decision).
* **Full Main Integration cannot be run on a branch** (its identity gate requires the `main` HEAD), so the complete workflow remains **unproven until post-merge**. Evidence available: install/generate step reproduced and fixed; tsc/prisma validate/build/lint:ratchet/workflow+deployment suites pass locally on the repair tree.
* **Permitted minimum path:** an isolated repair PR from `main` carrying only the two CI commits. Prepared **locally only** as `local/main-integration-repair-candidate` = `376c1934a7db45dec6fdb8b6c993fb1bcbb09c4e` (tree `45ae1086…`; parent M1; `git cherry-pick 0a67baa93 848d2b942` on M1; 13 files; ci-cd+workflows+deployment 53/53 files, 1484 tests pass on a clean migrated DB). **Not pushed, no PR opened** — a new branch needs your permission and its `vercel.json` must suppress its Git deployment first (only `main`, PR-A and the R6 branch are keyed). Then: exact-SHA CI, your exact-SHA merge approval, dispatch Main Integration at the new `main` HEAD, record result. PR-B must not be the vehicle (a red main gate is not buried in the R6 release); PR-B stays red-gated behind it.
* **Three `production-migration-release-gate.db.test.ts` failures (classification: environment defect, confirmed):** the local `opsiq_pra` database held 197 migrations vs 198 on disk (missing `20261207010001_outcome_learning_facts_guards`), so the gate correctly reported a pending migration. On a freshly created and fully migrated database the file passes 5/5.
* **Further R6 defect closed:** lint ratchet failed on PR-B ("Changed files have lint errors", 56 `no-explicit-any` in four controlled-learning files). Fixed in `a8a7b16d` (typed Prisma access; tsc 0; 389 learning tests pass; ratchet `changed_file_lint_errors` 0). `npm run build` exit 0 on the R6 tree.
* **LANE_B:** run 48464602894 at `848d2b94` **success**; run 48480138902 at `6a1b66e5` (code tip `a8a7b16d`, includes the lint-ratchet fix) **success** (LANE_B job success; LANE_A skipped by design). Redundant run 48479909301 was dispatched in parallel with the push and tested `848d2b94` only. Resources at this checkpoint: disk 21% used / 55 GB free; memory ~15.5 GB available; context and token budget UNKNOWN (not exposed).

## 20. Gate 2 read-only preparation and `expected_main_sha` reconciliation (2026-12-10; nothing executed)

* **Authority and state.** Gate 2 (production `MAIN_BATCH`) is **not executed and not approved**. Production ledger last read: 193 rows, sha256 `633630d1…305d`, 0 unfinished. RELEASE_HOLD active.
* **`expected_main_sha` is the actual `main` HEAD at dispatch time — not M1.** `main` is currently `08482e1c` (M1). Isolated repair PR #744 (head `c57c3d6d`) will advance `main` when you approve its exact-SHA merge; the dispatch must then name that resulting HEAD, re-read from `origin/main` immediately before dispatch. M1 and the PR head are both invalid values after the merge.
* **Why Gate 2 does not wait for PR-B.** `main` (M1) already carries the batch manifest `.claude/production-migration-batches/2026-12-08-r6-governed-learning-additive.json` and four of the five R6 migrations (`20261206000000`, `20261206010000`, `20261206020000`, `20261207010000`). The fifth, `20261207010001_outcome_learning_facts_guards` (functions/triggers, so outside the additive-only scanner and outside the batch), exists only on the R6 branch and is applied by `MAIN` mode **after** PR-B merges. Append-only privilege on `audit_events` takes effect only at that second migration (section 5).
* **Execution-ready request (for your later approval, not for me to run):** `mode=MAIN_BATCH`, `confirm="MIGRATE PRODUCTION BATCH"`, `batch_id=2026-12-08-r6-governed-learning-additive`, `expected_main_sha=<main HEAD re-read at dispatch>`, `expected_database_host=<you confirm against the secret>`, `redeploy_after_migration=NO`; environment `production-operator` approval; automatic runtime-role reconcile afterwards. Preconditions still open: pre-migration Neon snapshot and restore rehearsal (needs your approval), 6 h retention window, rollback target deployment `dpl_CMkKGnPaWFzR2HYZNxNDWfHeKqw6`, Main Integration green on the post-#744 `main` HEAD.
* **Not done and not claimed:** no snapshot, no restore, no dispatch, no grant change, no account reset.

### 20a. Production-only commit preservation and independent-work exhaustion record (2026-12-10)

* **Production source preserved.** Production deployment `dpl_CMkKGnPaWFzR2HYZNxNDWfHeKqw6` was built from `c807a485` (`fix(firsttry-page): do not claim verified remediation or complete project coverage`), which is not on `main`. It **is an ancestor of the R6 candidate** (integrated deliberately by merge `a6d93dd1d`, "integrate production-side c807a485 into the R5 engineering line") and is also reachable at `origin/release/firsttry-3-0-0-page-status-2`; five `release/*` remote branches exist and none was modified. Merging PR-B will therefore carry the production source into `main`; until then it remains preserved on both branches. FirstTry remains a separate product (no FirstTry code edited this session).
* **Gate 2 cost preparation: UNKNOWN.** The repository holds no Neon pricing; snapshot/branch cost depends on the plan and storage and is not exposed to this session, so no figure is stated. The only exact items known: retention window 6 h, one existing snapshot `snap-calm-wind-ayw5rdka` (2026-11-22), no snapshot schedule. The owner must confirm cost before approving a pre-migration snapshot.
* **Database safety observation.** The shell inherited a `DATABASE_URL` pointing at a remote Neon host (`ep-empty-dream-…`, not the production endpoint). It was never used: every engineering test this session ran with an explicit loopback URL, and the repository guard refuses non-loopback test databases. The rule is now persisted in `CLAUDE.md`.
* **Independent authorised work remaining when this record was written:** none that can proceed — PR #744 checks (GitHub-hosted, in progress), the exact-SHA merge and Gate 2 (owner-only), secure team invitation (original requirement, **not complete, not discarded**; new feature phase blocked by rule 10 until `main` CI is green; its email delivery is an outward communication), and the Day 7 commercial measurement (due 2026-12-12; existing Growth Recovery Watch routine and a Day 7 reminder are scheduled and listed active).

### 20b. Gate 2 cost and recovery preparation — evidenced estimate (2026-12-10; read-only; nothing created, restored or changed)

Sources: Neon MCP metadata (`describe_project`, `list_branches`, `list_snapshots`) read 2026-12-10; Neon documentation (`neon.com/docs/introduction/plans` FAQ "How is storage charged for snapshots?", `neon.com/faqs/free-plan-limits-and-quotas`, `neon.com/docs/introduction/usage-calculations`, `neon.com/docs/guides/backup-restore`).

* **Plan and facts.** Project `patient-lake-61323111`, subscription `launch_v3`, Postgres 18, region aws-us-east-2, endpoint autoscaling 0.25–8 CU, history retention 21,600 s (6 h; documented Launch window is 7 days, so this is a project setting, not a plan ceiling — changing it is a mutation and an owner decision). Production branch `br-purple-boat-ayjn6zl6` logical size **84,967,424 B (≈0.085 GB)**. One manual snapshot exists (`snap-calm-wind-ayw5rdka`, full_size 84,721,664 B); manual-snapshot limit on paid plans is 100. One archived disposable branch `br-odd-wind-ayut9bkh` (53 MB, prior restore proof).
* **Rates (documented, Launch):** compute $0.106/CU-hour; storage $0.35/GB-month (root and child); **snapshot storage $0.09/GB-month**; public transfer free to 500 GB/month.
* **Pre-migration snapshot:** ≈0.085 GB × $0.09 ≈ **$0.008/month** (full_size for a manual snapshot). Negligible; delete after the recovery window if the owner wishes.
* **Restore rehearsal (restore snapshot into a NEW disposable branch, verify, delete):** child-branch storage ≈0.085 GB × $0.35 ≈ $0.03/month pro rata; compute only while an endpoint is attached, at ≥0.25 CU. **Bounded maximum:** 8 CU (the endpoint ceiling) × 1 h × $0.106 = **$0.85 per rehearsal-hour**; expected 0.25–1 CU ≈ $0.03–$0.11/hour. **Total bounded exposure for snapshot + one 1-hour rehearsal ≲ $0.90 plus ≲ $0.04/month until deleted.** Not exact billing: Neon's invoiced rounding and per-project minimums were not verifiable from this session (the consumption API is available to Launch plans but was not queried because no spend is proposed).
* **Gate 2 migration itself** runs against the existing production endpoint (already billed compute); additive DDL on an ~85 MB database — no storage step-change expected beyond new empty tables/indexes.
* **Recovery options (documented):** (1) snapshot restore to a new branch (`neon snapshots restore <id> --name <branch>`), non-destructive and verifiable; (2) in-place restore to the primary branch (`--target-branch main --finalize`) — **destructive of post-snapshot writes, owner-only**; (3) point-in-time within the 6 h history window. Pre-existing rollback target for the application: deployment `dpl_CMkKGnPaWFzR2HYZNxNDWfHeKqw6`.
* **Genuine limits:** the ledger-anchored migration is additive and guarded by the exact-SHA gate, so rollback of schema is "restore to snapshot" not "down-migrate"; creating the snapshot, the rehearsal branch and any restore each need your approval. Any figure above for Neon invoicing is an estimate from published rates, not a quote.

### 20c. Interim commercial measurement (read-only, 2026-12-10; the 2026-12-12 Day 7 checkpoint is not displaced)

Vercel Web Analytics, project `o-ps-iq`, production, daily 2026-12-03..12-10 (12-10 partial): visitors 18, 9, 14, 8, 7, 8, 7, 2; pageviews 25, 9, 15, 8, 11, 8, 7, 2. Referrers with non-zero traffic: facebook.com (2 visitors 12-04, 4 visitors / 9 views 12-08), m.facebook.com (2 visitors / 3 views 12-04), g2.com (1 visitor 12-08, 1 visitor 12-09), vercel.com (1 visitor 12-03); the rest is direct/unknown. Metricool: no scheduled (unpublished) posts 2026-12-10..12-14. **Not measured / not claimed:** registrations, activations, replies or customers (no data in this read); visitors can include the owner, bots and vendor traffic, so none of this is an acquisition outcome. No outreach, spend or cold email occurred.

### 20d. PR #744 CI result and exact-SHA merge request (2026-12-10 08:31Z)

GitHub Actions run 48497786803 at head `c57c3d6d3efae33e36a3c456819bbff48ecaedec` completed `success`: branch-protection (required), DB Verification (throwaway Postgres), build-and-test (20.x), Classify change risk, actionlint. PR #744 is open, mergeable, mergeable_state `clean`, base `main` = `08482e1c100b3d3d3436d7ae340eddd50b488754` (unchanged). Evidence level: CI_PROVEN on the branch only; it does not repair the failed main gate (Main Integration run 48410351364 at M1) until the merge and a post-merge Main Integration run on the resulting main HEAD pass.

**Owner decision requested (not self-authorised, not merged):** exact-SHA merge of PR #744 at `c57c3d6d3efae33e36a3c456819bbff48ecaedec` into `main`. Scope: 12 workflows (fail-closed `npm ci` retry; throwaway `DATABASE_URL` in main-integration job), `workflow-validation.test.ts`, `vercel.json` (branch deployment suppression) and its freeze test. Authorisation lapses if the PR head advances. After merge: dispatch Main Integration on the actual resulting main HEAD and record the result; Gate 2 `expected_main_sha` is that HEAD at dispatch time.

### 20e. PR #744 merged and post-merge Main Integration (2026-12-10)

Owner exact-SHA authorisation honoured: head `c57c3d6d3efae33e36a3c456819bbff48ecaedec`, base `08482e1c100b3d3d3436d7ae340eddd50b488754` revalidated immediately before merge (mergeable clean, 5 check runs success, `vercel.json` suppression present). Merge via REST with `sha` binding; resulting `main` = `2be0d3c28e94c8deec2694eda6db7b625d3a8aa3`, tree `19d849cf57dbdf0c8d729b69d32508804285ea78`. Main Integration dispatched on that HEAD: run 48528920337 (result recorded below when complete). `main` was merged forward into the R6 candidate (`6cfdc836a`); the only conflicts were `vercel.json` and its freeze test, resolved as the union of all four suppression keys; tsc 0; deployment+ci-cd+workflows 53 files / 1484 passed / 9 skipped. Gate 2 `expected_main_sha` remains the main HEAD at dispatch time.

### 20f. Main Integration failure, root causes, PR #745 and merge-forward (2026-12-11)

- Main Integration run 48528920337 at main `2be0d3c2` FAILED (5 tests, 2 files). Defect 1: `pg_dump` 18 against a PostgreSQL 16 service (restore-database-portability); the main-integration job had no matching client install. Defect 2: `admin-operability-db` assumed first-page placement of its workspaces.
- Repair: PR #745 (head `e6775db7`) reuses the LANE_B PG16 client step with fail-closed major match and the mandatory restore-proof env in `main-integration.yml`, and traverses `listWorkspacesForAdmin` pages in the test. Production pagination, tenant isolation and the identity gate are unchanged. PR CI run 48628703675 success (5/5 checks).
- Local full suite (Main-Integration-style, `--maxWorkers 1`, quarantine excluded, seeded DB with 308 workspaces): 2027 files passed, 2 files failed, 42645 tests passed. Both failures are in files #745 does not touch and are explained: `idempotency.test.ts` expiry assertion off by 1 ms (clock-boundary flake; passes on rerun); `beta-requests-rbac.test.ts` fails only on the local seeded DB, which held 111 `beta_requests` rows leaked by earlier killed runs (list is `createdAt asc`, paginated), passes on a clean DB. Neither was hidden or skipped. **Latent follow-ups (separate root-cause class, not in #745):** make the idempotency expiry assertion tolerant of a 1 ms boundary; make the beta-requests test traverse pages.
- Merge: PR #745 merged at exact head `e6775db7`; main = `e3b8d5da88efb7003a01b2746064b2e65eb647ff`, tree `7c94d503ad66fd35d0b1b68048ec173c076e3b00`. Main Integration dispatched at that SHA: run 48773448354 (result pending at time of writing).
- R6 merge-forward: main merged into `claude/r6-integration-candidate` (`6b6eb85c2`); conflicts only in `vercel.json` and the freeze test, resolved to the union of all five suppression keys (main, main-integration-repair, main-integration-repair-2, r6-pr-a-schema-release, r6-integration-candidate). Production source `c807a485` and main are ancestors. Local on the integrated tree: tsc 0, prisma validate ok, build 0, deployment/ci-cd/workflows tests 53 files 1484 passed. DB verification (LANE_B) on the final R6 SHA is still to be dispatched; prior CI is not claimed for this tree.
- Gate 2 remains blocked until Main Integration passes; RELEASE_HOLD active; no migration, snapshot, restore or deployment performed.

### 20g. Main Integration PASSED — Gate 2 execution-ready approval request (2026-12-11 12:30Z; nothing executed)

**Evidence.** Main Integration run 48773448354 on main `e3b8d5da88efb7003a01b2746064b2e65eb647ff` (tree `7c94d503…`): success (classify, Full DB Integration Suite, summary). Job log: `pg_dump 16.16 | psql 16.16 | server_major=16` (fail-closed client/server major match passed); blocking suite 2029 files passed, 4 skipped; 42,621 tests passed, 1 expected fail, 128 skipped; restore-portability ran with the mandatory-proof env. DB verification (LANE_B, throwaway PG16) run 48774842638 on R6 `7a8dd274bbf2f82db456a7909fde839084199a74`: success. Evidence level: CI_PROVEN (GitHub-hosted, synthetic DB) — not HOSTED_PROVEN, not real-owner evidence. `main` re-read at 12:30Z is still `e3b8d5da`; `expected_main_sha` must be re-read at the moment you approve/dispatch.

**What Gate 2 does.** `MAIN_BATCH` applies four additive migrations (`20261206000000`, `20261206010000`, `20261206020000`, `20261207010000`) present on main, anchored to the 193-row production ledger (sha256 `633630d1…305d`). The guards migration `20261207010001_outcome_learning_facts_guards` is not on main and is applied later by `MAIN` mode after PR-B merges; audit_events append-only privilege takes effect only then.

**Exact dispatch inputs (workflow `migrate-production.yml`, ref `main`):** `mode=MAIN_BATCH`; `confirm=MIGRATE PRODUCTION BATCH`; `batch_id=2026-12-08-r6-governed-learning-additive`; `expected_main_sha=<main HEAD at dispatch; currently e3b8d5da88efb7003a01b2746064b2e65eb647ff>`; `expected_database_host=ep-empty-sky-ay1e6c27.c-5.us-east-2.aws.neon.tech` (you must confirm against the production secret); `redeploy_after_migration=NO`; environment `production-operator` approval.

**Recovery procedure (each step needs your separate approval):** (1) create pre-migration Neon snapshot of production branch `br-purple-boat-ayjn6zl6` (~0.085 GB); (2) restore snapshot into a NEW disposable branch, verify ledger/row counts, delete it (bounded rehearsal ≲ 1 h); (3) dispatch Gate 2; (4) post-migration verification (ledger 197 rows, runtime-role reconcile); (5) rollback = restore snapshot to a new branch and repoint, application rollback target `dpl_CMkKGnPaWFzR2HYZNxNDWfHeKqw6`; in-place restore is destructive and owner-only. Window: Neon history retention is 6 h, so execute steps 1–4 in one session. Cost (estimate, section 20b): ≲ $0.90 plus ≲ $0.04/month until the snapshot and rehearsal branch are deleted.

**Owner decisions requested (none self-authorised):** approve snapshot creation; approve restore rehearsal; approve `production-operator` run at the then-current main SHA; confirm database host. Not done: no snapshot, restore, migration, deploy, grant or credential change. RELEASE_HOLD active.

### 20h. Day 7 commercial checkpoint (2026-12-12; read-only)

* **Vercel web analytics (production, project `o-ps-iq`, 2026-12-05..12-12):** daily visitors 14, 8, 7, 12, 8, 6, 10, 2 (partial day) = 67 visitor-days; pageviews 15, 8, 11, 18, 8, 6, 10, 2 = 78. Referrers: direct/unknown 59 visitors, facebook.com 4, g2.com 3, google.com 2. Visitor-days are not unique people; no per-visitor attribution exists.
* **Metricool (brand 7085178, total-content metrics, 2026-12-05..12-12):** the response carries no column headers; read in requested order (Instagram, Facebook, LinkedIn): LinkedIn 5 posts (12-05:1, 12-07:2, 12-08:1, 12-09:1), Facebook 2 (12-05, 12-08), Instagram 0 reported (null/0). Column mapping is inferred, not confirmed.
* **Outcomes:** signups, trials, paid conversions, revenue and customer outcomes were **not measured in this checkpoint** (no read of the application database or Stripe/Paddle was made) and are UNKNOWN. A published post and a page view are activity, not customer outcomes. No cold email sent; FirstTry untouched; nothing spent; no post created or scheduled by this checkpoint.
* **Repo/CI recheck:** main `e3b8d5da` unchanged; Main Integration 48773448354 green; PR #744/#745 merged; no new failures. Owner-only blockers unchanged (Gate 2 approvals, PR-B merge).

**20h addendum (2026-12-13, read-only production counts; not customer acquisition evidence).** users 10 (0 created in the last 14 days, includes internal/test accounts), beta requests 4 (0 in 14 days), workspaces 10, billing accounts 0 → no revenue, no pilot commitment and no new registration is recorded in the last 14 days. The earlier 67 visitor-days / 78 pageviews remain traffic only; signup, activation, evaluation and revenue outcomes stay at 0 recorded. 18 December milestone is therefore not evidenced by data; outreach and spend remain owner-controlled.

## 21. Consolidated pending-migration and compatibility package (updated 2026-12-13; prepared only — nothing executed)

**Scope and order.** Gate 2 `MAIN_BATCH` first (section 20g: `20261206000000`, `20261206010000`, `20261206020000`, `20261207010000`; guards `20261207010001` only after PR-B merges), then these sixteen on `claude/r6-integration-candidate`, strictly in lexicographic order. Branch CI (LANE_B, throwaway PG16, **not** hosted evidence) proved 1–12 across runs 49006818226 … 49043296642; migrations 13 and 14 and the amended 13 are CI_PROVEN on the branch by LANE_B 49118175979 (candidate-7); migrations 15–16 are LOCAL_PROVEN only until candidate-9's LANE_B.

**Read-only production facts (2026-12-13, branch `br-purple-boat-ayjn6zl6`, SELECT only):** ledger 193 applied, 0 unfinished, last `20261119140000_subscription_stripe_subscription_created_at`; none of the new tables exist; `delegated_tasks` has 1 row and no `amount_cents` column yet; `work_orders` 0 rows; `sessions` 209 rows; 10 memberships. Not yet verified (needs the owner-approved rehearsal): runtime-role grants on new tables, and `statement_timeout`/lock behaviour under load.

| # | Migration | Change | Data / lock risk on the facts above |
|---|---|---|---|
| 1 | 20261212010000_workspace_invitations | new table | none |
| 2 | 20261212020000_user_mfa | new tables | none |
| 3 | 20261212030000_workspace_locations | new tables + nullable `delegated_tasks.location_id` | none |
| 4 | 20261212040000_delegated_task_authority_inputs | nullable columns (incl. `amount_cents INTEGER`) on `delegated_tasks` | 1-row table |
| 5 | 20261212050000_user_passkeys | new tables | none |
| 6 | 20261212060000_scim_tokens | new table | none |
| 7 | ~~20261212070000_delegated_task_amount_bigint~~ (folded 2026-12-16 into 20261212040000: column now created as BIGINT) | none | n/a - no standalone migration |
| 8 | 20261212080000_passkey_challenge_binding | new columns | none |
| 9 | 20261212090000_location_business_link | nullable FK column | none |
| 10 | 20261212100000_workspace_sso | new tables | none |
| 11 | ~~20261212110000_sso_identity_binding~~ (folded 2026-12-16 into 20261212100000) | none | n/a - no standalone migration |
| 12 | 20261212120000_delegated_task_process_link | nullable link columns + unique over NULLs | none |
| 13 | 20261212130000_delegated_task_work_packages | 2 defaulted columns on `delegated_tasks`; **replaces** unique (ws, key) with (ws, key, package); `work_orders.plan`/`plan_hash` (nullable) | index swap on 1 row; new key is strictly weaker so no row can violate it. **This file was amended after its first local apply (plan columns added); the local DB needed a manual ALTER, a fresh database applies it cleanly.** |
| 14 | 20261212140000_org_units | new tables `org_units`, `org_unit_members` | none; solopreneur workspaces create no rows |
| 15 | 20261213150000_approval_amount | `owner_approval_requests.amount_cents BIGINT NULL` + non-negative CHECK | additive; existing rows NULL (no declared exposure); small table |
| 16 | 20261213160000_session_mfa_method | `sessions.mfa_method TEXT NULL` + CHECK (totp/passkey) | additive; existing 209 rows NULL (treated as not passkey-assured); rewrite-free on PG11+ |

**Compatibility with the deployed build (reasoned, then to be proven by rehearsal).** Prisma selects only the columns in its own schema, so extra columns/tables are invisible to the deployed build; added columns are nullable or defaulted; the only non-additive items are the INTEGER→BIGINT widening (read of a BIGINT through an INT-typed client is safe while values stay within INT range — currently guaranteed, see facts) and the unique-index swap (the deployed build never references `process_execution_task_key`). The new build must not be deployed before all sixteen are applied (it reads the new columns and tables); `redeploy_after_migration` stays `NO` until you approve the deploy separately. Proof to produce on approval: restore the snapshot to a disposable Neon branch, run `prisma migrate deploy` with the Gate 2 sequence + these sixteen, run the deployed build's read-only smoke tests against it, then delete the branch.

**Rollback and recovery point.** There are no down-migrations. The recovery point is the pre-migration Neon snapshot of the production branch (history retention is 6 h, so snapshot, rehearsal and execution must fit one window). Roll-forward is the default for 1–6 and 8–14; for 7 and 13 a forward fix is also possible because no data is destroyed (INTEGER values were never above INT range; the old unique key can be recreated only if no package rows with distinct keys exist). Application rollback target is the current deployment `dpl_CMkKGnPaWFzR2HYZNxNDWfHeKqw6`.

**Deployment sequencing and privileges.** (1) snapshot; (2) restore rehearsal on a disposable branch; (3) Gate 2 `MAIN_BATCH`; (4) these sixteen with the migration role (DDL); (5) verify the runtime role has the grants the new tables need (same default-privilege mechanism as earlier migrations; to be checked in the rehearsal); (6) separate approval for the deploy; (7) owner-run `scripts/backfill-session-token-hashes.sql` only after the hashing code is live (209 session rows today). Enforcement flags stay off: `PRIVILEGED_MFA_ENFORCE`, `PASSWORD_BREACH_CHECK` for production, `NEXT_PUBLIC_OPSIQ_ACCEPTANCE_NAV`.

**Owner decisions requested (none self-authorised):** approve snapshot creation; approve the restore rehearsal; approve `production-operator` runs at the then-current main SHA; confirm database host; approve the deploy separately. Not done: no snapshot, restore, migration, backfill, deploy, grant, secret or setting change.
