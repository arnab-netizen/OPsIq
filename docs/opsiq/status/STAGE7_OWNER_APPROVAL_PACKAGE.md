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

## 3. Production state observed (read-only SQL, 2026-12-08)

Neon project `patient-lake-61323111` ("OPSIQ NEW"; the only project with a live compute and the 193-row ledger — **confirm against `expected_database_host` before any dispatch**):

* `_prisma_migrations`: 193 finished, 0 unfinished; newest `20261119140000_subscription_stripe_subscription_created_at`. The 2026-11-20 batch is therefore applied; the five R6 migrations are pending.
* Ledger anchor for the next batch: count 193, sha256 `633630d1ea76f700f26ec986ba14a98b09b8f1135bde695381478d045411305d` (ordered `name|checksum`, byte order; the workflow recomputes and refuses on mismatch).
* `opsiq_app` exists (no superuser/bypassRLS) but **holds SELECT, INSERT, UPDATE and DELETE on `audit_events`** (1,520 rows, no non-internal triggers). The append-only privilege cutover has not happened.
* `outcome_learning_facts` does not exist.
* Unverified (Vercel MCP disconnected): which role Vercel Production `DATABASE_URL` uses, and `OPSIQ_REQUIRE_RUNTIME_ROLE`.

## 4. The five pending migrations (existing tooling, scanner not bypassed)

| Migration | Scanner | Path |
|---|---|---|
| `20261206000000_finance_verification_separation_of_duty` | was FAIL (CHECK on an existing table must be NOT VALID); **fixed** in the unmerged file (`NOT VALID`, enforced for new rows, existing rows are NULL) | MAIN_BATCH |
| `20261206010000_engagement_experiments` | PASS | MAIN_BATCH |
| `20261206020000_proof_process_task_link` | PASS | MAIN_BATCH |
| `20261207010000_outcome_learning_facts` | PASS | MAIN_BATCH |
| `20261207010001_outcome_learning_facts_guards` | FAIL by design (functions, triggers, dollar quoting) | **MAIN mode, `migration_name` = this, as the sole pending migration** |

`MAIN_BATCH` refuses any extra pending migration (`PENDING_SET_MISMATCH`, `migration-batch.mjs:252`) and `MAIN` refuses more than one, so the two paths cannot share a merge. Therefore **two merges**:

* **PR-A** = this branch without `prisma/migrations/20261207010001_outcome_learning_facts_guards/` and without the two raw `UPDATE`/`DELETE … rejects.toThrow(/append-only/)` assertions in `src/__tests__/owner-mode/outcome-learning-fact.db.test.ts` (they test the trigger). Verified on a fresh database: that test file plus `production-migration-release-gate.db.test.ts` pass (15/15) on the PR-A tree.
* **PR-B** = restores that directory and those two assertions. Nothing else.

Manifest: `.claude/production-migration-batches/2026-12-08-r6-governed-learning-additive.json` (4 migrations, anchor above, per-file sha256, derived `creates`, `rollbackSql`). Its shape and file hashes are enforced by the existing `migration-batch-gates` suite.

**Disposable upgrade proof (D-2), local PostgreSQL 16:** 193 migrations applied (matching production's count) → 4 additive applied → guards applied (2 triggers present) → manifest `rollbackSql` run in reverse (tables and columns gone) → all five re-applied. No data was seeded; production touched-table row counts are captured by the workflow's recovery-point step. **Not proven:** a rehearsal on a production-sized copy, and Neon branch behaviour.

**Hazard:** editing the unmerged `20261206000000` changes its checksum. Any database that already applied the old text (the local test DB did, producing `APPLIED_MIGRATION_MODIFIED`) must be recreated. Production never applied it. Confirm that no Neon sandbox/staging database used by owner-visible work applied it.

## 5. Append-only audit runtime privilege cutover

Already implemented, not yet applied: `RUNTIME_APPEND_ONLY_TABLES = ["audit_events"]` in `role-topology.ts`; the reconcile revokes then re-grants exactly. No runtime code updates or deletes `audit_events` (the only writer is the erasure role in `qbo-erasure.service.ts`). **Rehearsal on the disposable DB:** before `UPDATE/DELETE = true/true`; after `apply --only-if-present --target local` → `SELECT/INSERT/UPDATE/DELETE = true/true/false/false`, new tables granted, `ROLE_TOPOLOGY_VERIFY=PASS`.
Applied by the existing gate: it runs automatically after every MAIN/MAIN_BATCH migration (standing authorisation 2026-11-18). If `DATABASE_URL` is still the owner role, the privilege change has **no runtime effect** until step 6 below (`RUNTIME_ROLE_CUTOVER.md` §6).

## 6. Exact-SHA sequence (to be executed only on written owner authorisation)

0. Owner names, in writing: the deployment candidate SHA (D-1) and the evidence subject (D-19).
1. PR-A: CI green at its exact head; owner authorises that exact SHA; merge → main SHA `M1`.
2. `Migrate Production Database` from `main`: `mode=MAIN_BATCH`, `confirm="MIGRATE PRODUCTION BATCH"`, `batch_id=2026-12-08-r6-governed-learning-additive`, `expected_main_sha=M1`, `expected_database_host=<owner-pinned direct host>`, `redeploy_after_migration=NO`; approve `production-operator`. The reconcile gate runs.
3. PR-B at its exact head; merge → `M2`.
4. Same workflow: `mode=MAIN`, `confirm="MIGRATE PRODUCTION"`, `migration_name=20261207010001_outcome_learning_facts_guards`, `expected_database_host` as above, `redeploy_after_migration=NO`.
5. AI attestation (section 9), then deploy `M2` once (deploy hook, `redeploy_after_migration=YES` on step 4 if the attestation is set first).
6. Runtime-role cutover and privilege proof per `RUNTIME_ROLE_CUTOVER.md` §6: `verify --phase pre`, `apply --dry-run`, `apply`, `probe`; then Vercel `DATABASE_URL` → `opsiq_app` pooled; `OPSIQ_REQUIRE_RUNTIME_ROLE=opsiq_app`; redeploy `M2`; smoke; observe logs for `42501`.
7. Hosted acceptance (section 7), then evidence capture at the named subject.

## 7. D-3 and hosted acceptance (existing tooling)

`/api/health`, `/api/readiness`, `/api/startup`, `/api/internal/build-info` and `scripts/production-smoke.mjs <BASE_URL>` exist; none of them proves fail-closed behaviour by itself. Acceptance requires, on a **non-production deployment of the candidate SHA**, removal of one REQUIRED variable at a time and observation that `/api/readiness` returns not-ready and the unsafe operation is refused; then the same smoke on production, read-only, with the `production-smoke` environment. Required set (D-3's list) comes from `scripts/deployment-preflight.mjs`; the live check is a new capture lane under `stage7-capture` (owner authorises per invariant, gap G-4). Production is not modified by the fail-closed test.

## 8. D-19 transition proposal (inactive)

Subject becomes the **final merged release identity** (`M2` or later) only when: both merges and migrations are done, the deployment candidate SHA equals it (D-1), LANE_B and main integration are green at it, and the Vercel deployment at it is READY. Until then D-18 stays authoritative. The proposal changes `closure_subject_sha` and lineage in the contract and ledger in one owner-authorised commit; it does not carry D-18's artifacts forward (each artifact is bound to its subject; the nine existing artifacts stay INTERNAL_ONLY at `0c06fe43`).

## 9. AI_BOUNDARY_ATTESTED_SHA (not provisioned)

Code (`runtimeMatchesBoundaryAttestation`) returns NONE only when the running build's `VERCEL_GIT_COMMIT_SHA` (or `GITHUB_SHA`) equals `AI_BOUNDARY_ATTESTED_SHA` **and** the audit chain verifies. Preparation: at the release SHA `M2`, CI must pass `ai-mutation-boundary.test.ts` and `outcome-learning-fact.db.test.ts`; the owner then records `AI_BOUNDARY_ATTESTED_SHA=M2` as a Vercel Production variable **before** the deployment of `M2` is built. Any later commit is automatically unattested (UNKNOWN). Operations before attestation, or without provenance, remain UNKNOWN. A static test is evidence for that commit only, never universal proof.

## 10. Signing key and protected environments (G-1…G-8, live metadata, names only)

| Gap | Actual state | Needed |
|---|---|---|
| G-1 | `proof_artifacts` still free strings | follow-up wiring; no invariant closes without an ACCEPTED artifact |
| G-2 | `EVIDENCE_SIGNING_KEY` **is** provisioned (environment secret, 2026-09-01) | none (rotation is separate) |
| G-3 | `stage7-evidence-signing` has a branch policy only: **no required reviewers; admins can bypass** | owner adds required reviewers and disables admin bypass |
| G-4 | capture, control-plane, owner-attestation and trusted-verifier workflows exist; 9 artifacts | owner authorises captures for the invariants with none |
| G-5 | `EVIDENCE_OWNER_LOGINS` not verifiable from repository secrets (variable/secret not listed) | owner confirms the allowlist |
| G-6 | A1 (D-1), A2 (D-2, D-3) issued, not applied | applied with the transition |
| G-7 | runtime-log retention ~1 h: LANE_C capture must be synchronous with the observation | operational constraint, not a decision |
| G-8 | `main` **is** in the environment's branch policy | none |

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

## 13. Recovery — four distinct classes

| Class | Instrument | Not covered by it |
|---|---|---|
| Application | Vercel rollback/redeploy of the previous READY deployment (`dpl_8owYgFhBFFwCPUfs2LMHBeQdGzgm` is the last D-18 deployment) | database state, grants |
| Database | Neon point-in-time restore / branch from the LSN recorded by the workflow's recovery point; manifest `rollbackSql` is **documentation only** and destroys any data written after migration | privilege and config |
| Runtime configuration | restore the previous Vercel env set (`DATABASE_URL`, `OPSIQ_REQUIRE_RUNTIME_ROLE`, `AI_BOUNDARY_ATTESTED_SHA`) and redeploy | database content |
| Privilege | re-run reconcile; to widen (emergency only, owner-authorised) restore `OLD_RUNTIME_URL` — this re-opens `UPDATE/DELETE` on `audit_events`; keep the owner credential staged until the observation window ends | schema, data |

`OLD_RUNTIME_URL` alone is configuration recovery, not database, application or privilege recovery.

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
2. Approve the two-merge migration plan (section 4) or specify another existing path.
3. Add required reviewers to `stage7-evidence-signing` (G-3); confirm `EVIDENCE_OWNER_LOGINS` (G-5).
4. Authorise captures per invariant; decide I4/I5/I10(C) investigations.
5. `AI_BOUNDARY_ATTESTED_SHA` provisioning at `M2`.
6. Apply or hold `audit_events` privilege cutover and runtime-role switch (section 6, step 6).
7. Stage 8: the original contract text is not in the repository; its functionality is preserved; ratification remains the owner's.
8. Final pricing and RB4 stay open and do not block this package.
