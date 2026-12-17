# Release-convergence decision package — 2026-12-17

Status: DECISION PACKAGE ONLY. Nothing here pushes, merges, migrates, deploys, changes RELEASE_HOLD, or changes credentials. Every item marked OWNER requires a written owner decision.

## 1. Verified checkpoint

| Item | Value |
|---|---|
| Candidate | PR #746, branch `claude/r6-integration-candidate`, base `main` |
| Verified SHA | `608ae9811de42765e2cc3708c5c85df5f549c19b` (tree `130a0f3c8b7f0ffbc1bee80871fa24e0e3b8f99e`) |
| CI evidence | run 49982174923: all jobs success incl. DB Verification and the mandatory runtime-proof, restore-proof, PostgreSQL 18 portability, QBO erasure, least-privilege role, GSC ingestion role and PgBouncer proofs. Only `RECOVERY_INFRA_ONLY` and `CI_GOVERNANCE` tier steps were skipped (not applicable to the change class). |
| Evidence level | CI_PROVEN for the branch. Not HOSTED_PROVEN, not REAL_OUTCOME_PROVEN. A branch pass does not repair a main gate. |

### Local commits after the verified SHA (all unpushed, none CI-verified)
| Commit | Class | Product effect |
|---|---|---|
| `b572cf774`, `692b2d71b` | state-only (`.claude/active-state.json`) | none; never CI-dispatched |
| `f05308698` | test-only: cash-lock waiter probe scoped to the test's own advisory-lock key (T3 flake root cause: probe matched any ungranted advisory lock in the shared DB) | none |
| `2c06edd90` | test-only: finance/budget action identity and creation invariants (governance test with negative control) | none |

An exact-SHA merge authorization at `608ae9811` excludes these four commits. OWNER decision D1: (a) merge at `608ae9811` and carry the test fixes as successor work, or (b) authorize one push of a later named SHA (no product code differs, so the CI-proven product behaviour is unchanged, but the SHA would need its own green CI). Recommendation: (a) when no separate CI spend is wanted; the T3 test is a load-sensitive test defect, not a product defect. State-only commits must not trigger CI.

## 2. Exact-SHA merge prerequisites (all must hold; none is satisfied by this document)
1. Owner written authorization naming the exact HEAD SHA.
2. All blocking checks green at that SHA (true for `608ae9811`; invalidated if PR HEAD advances).
3. PR cleanly mergeable at that SHA and branch protection satisfied.
4. Post-merge main CI and DB verification evidence recorded before any bundle is marked CLOSED (`pr_sha`, `merge_sha`, `main_integration_run`, `db_verification_run` in `REMAINING_STAGE_ACCEPTANCE.yaml`).

## 3. Migration and production-compatibility dependencies
- No production migration is authorized. Gate 2 migrations prepared on the branch stay unapplied until the owner authorizes them with `expected_main_sha` equal to main HEAD at dispatch time.
- Merge does not deploy; production deployment, promotion and RELEASE_HOLD removal are separate owner-only decisions.
- Compatibility rule: code merged ahead of Gate 2 must not require unapplied schema. OWNER decision D2: confirm the merge-before-migration ordering, or require migration before merge.
- PR #747 preview `dpl_D8pRy19u7BYcZEbXCrYXuewkcrzU`: database isolation confirmation required (OWNER blocker D3).
- Google OAuth credentials: owner-only (D4).

## 4. Readiness separation
- Integration readiness: engineering candidate is CI_PROVEN at `608ae9811`; merge awaits D1/D2 and the exact-SHA authorization.
- Production readiness: NOT established. Requires Gate 2, hosted verification, deployment authorization, RELEASE_HOLD decision, credential decisions, and the mandatory requirements in section 5 at their acceptance level.
- Full product completion: NOT established. Domains complete one at a time; this is sequencing, never scope reduction. Commercial baseline is zero genuine external users; no revenue or superiority claim is made without reproducible evidence.

## 5. Mandatory requirements still open (none deferred, none removed)
| Requirement | Actual status | Missing evidence / dependency | Completion condition |
|---|---|---|---|
| Interim restriction H01: delegated approvals trust only server facts | IMPLEMENTED, CI_PROVEN (`establishDelegableNonFinancialAction`, share-locked) | Monetary delegation not delivered; restriction is interim, not closure | Closed only when the four rows below are delivered |
| Authoritative per-action financial exposure | NOT_STARTED as authoritative data: `ProcessExecutionTask.costEstimate` and caller-declared `amountCents` exist but are not authoritative | Needs a server-recorded exposure per action; possible additive schema change = Gate 2/owner dependency (D5) | Exposure is derived/recorded server-side per action and consumed by every approval and execution path |
| Owner-defined monetary ceilings | PARTIAL: `authorityLimits.maxAmountCents` and `OwnerStandingInstruction.maxAmount` exist but ceilings are not honoured for delegated approvers (money is owner-reserved) | Owner decision on ceiling semantics and scope (D6) | Ceilings enforced at approval and execution with tests |
| Approval-to-execution binding | NOT_STARTED: no execution consumer reads an APPROVED `OwnerApprovalRequest`; `OwnerActionAssignment` carries no amount | Binding record (approval id, action id, exposure, ceiling snapshot) | Execution refuses without a matching, unconsumed, in-scope approval |
| Execution-time authority and financial revalidation | PARTIAL: `assertWithinDelegatedAuthority` at assignment/approval time only | Revalidate at execution against current membership, authority limits, exposure and cash position | Revalidation test matrix incl. revoked authority and changed exposure |
| Finance/budget identity and creation invariants | LOCAL_PROVEN (new): only two audited writers, server-generated `randomUUID()` ids, negative control; absence safety no longer rests on UUID uniqueness assumption alone | DB-level constraint (if wanted) would be an additive schema change = Gate 2 dependency | Test merged with the candidate; DB-level enforcement decided under D5 |
| T3 diagnosis-cash-lock stability | LOCAL_PROVEN fix (`f05308698`), unpushed | Rides with D1 | Green under the full parallel suite in the next authorized CI |

Classification for integration order: the exposure, ceiling, binding and revalidation rows are MANDATORY and not delivered. Whether they precede merge or ride controlled successor work is an owner decision (D7). Until delivered the H01 restriction stays in force (money remains owner-reserved), which is what keeps the current candidate safe to integrate; it must not be described as closed or as monetary delegation.

## 6. FirstTry isolation record
This is the OpsIQ session. Two FirstTry prompts were sent here by mistake and disregarded; all local artifacts were reversed (pre-existing read checkout `/home/user/firsttry-solutions/firsttry` back on `main` at `a8bf176`, clean). Residual: session read-scope entries for two FirstTry repositories remain and cannot be removed from here; they will not be used without separate explicit authorization. FirstTry wording commit `240ddbd78` stays local on `claude/firsttry-evidence-wording-correction`.

## 7. Owner decisions requested
D1 merge SHA scope; D2 merge/migration ordering; D3 PR #747 DB isolation; D4 Google OAuth credentials; D5 schema decision for authoritative exposure (and any DB-level identity constraint); D6 ceiling semantics; D7 whether exposure/ceiling/binding/revalidation precede integration.

## 8. Update after merge (2026-12-17, later)
- Integration: PR #746 merged at `8e9ad2956221a230cb82e14745568dd87fdab98f` (head `608ae9811`). Main Integration 50017656231 and DB Verification 50017722026 (LANE_B, disposable PostgreSQL) both success on that exact SHA; `bundle-r6-integration` is CLOSED in the acceptance ledger. This closes the integration bundle only.
- Financial requirements 1-10 of the 2026-12-17 directive are implemented and LOCAL_PROVEN on the unmerged local branch `claude/r6-successor-local` (see the restrictions-register row in `PERMANENT_PRODUCT_OBJECTIVE.md` section 7 for the exact delivered/open split). Not CI_PROVEN, not hosted-proven.
- Migration dependencies (Gate 2, owner-only, not applied anywhere but the disposable loopback database): `20261217000000_process_task_approval_binding`, `20261217010000_governed_action_exposure`.
- Owner exposure surface delivered locally (GET/POST `/api/owner/action-exposure`, finance-page and budget-page control; the budget control is mounted only on persisted budget execution tasks, never on advisory snapshot items).
- Minimum owner decisions now: (1) authorize a push of a named successor SHA (and the PR CI that follows) when ready to integrate this work; (2) Gate 2 for the two migrations when production application is wanted; D3/D4 remain open for production readiness.
