# Owner-feature preservation baseline — proposed diff (DRY RUN, not accepted, baseline NOT regenerated)

Process: `PRESERVATION_CHANGE_PROCESS.md`. Candidate generated with
`node scripts/ux/generate-owner-feature-baseline.mjs --output <external path>` against local HEAD; the accepted
`OWNER_FEATURE_PRESERVATION_BASELINE.json` and the scanner are untouched. The verifier still reports the same 9
violations at this HEAD (3 method-level `/api/owner/approval`, 6 coarse capability-set), which is the intended
fail-closed state until the owner decides. Verifier unit tests: 33/33 pass.

## A. Access-sensitive entries (each needs an explicit owner decision)

| Entry | Original | Proposed | Callers | Authorization impact | Runtime proof | Owner status |
|---|---|---|---|---|---|---|
| GET `/api/owner/equipment`, `/processes`, `/sop-documents`, `/staff-training`, `/standing-instructions` (additive list handlers) | `OWNER_MANAGE` only (mutations) | + GET guarded by `OWNER_VIEW` + `requireWorkspace`; mutations still `OWNER_MANAGE` | owner pages for each module | Read-only; no read handler mutates; `OWNER_VIEW` is the narrower capability | `owner-read-route-capability-contract.test.ts` 5/5 (GET = exactly `owner:view`, mutations = `owner:manage`); `standing-instructions-route.db` tenant isolation; 195 owner route tests | **Conditionally approved** by owner (message 2); runtime DTO/tenant proof still being extended |
| POST `/api/owner/approval` | `CONSULTING_APPROVE` | `APPROVAL_REQUEST` (narrower; consulting approval is an unrelated authority) | owner approvals UI, `createApproval` | Principle accepted by owner. Service now also binds declared amount to the requester's own money cap (`assertWithinDelegatedAuthority`) | `approval-route-matrix.db.test.ts` 6/6 (owner/granted/expired/other-business/over-ceiling supervisors, requester, peer, stranger, suspended, offboarded, foreign workspace, unauthenticated, malformed/stale; privileged step-up; paywall 402) | Principle accepted; gate removal below withheld |
| GET + PATCH `/api/owner/approval` | `CONSULTING_APPROVE` | none at platform gate; authority decided in the service (workspace membership, supervisor chain, live grant, domain, business, ceiling, action binding) with authority-before-disclosure | approvals UI | **Owner approval WITHHELD** pending hostile review. Review result: service authority is now stronger than the old coarse gate (see commit 0e9955d78, b1badb1a2), with real-HTTP matrix proof | route matrix + `approval-hardening.db.test.ts` 18/18 (incl. concurrent authority/assignment changes, evidence-vs-decision race, privileged assurance, atomic signals, no re-presenting an approval for another action/business/amount) | **Awaiting owner decision** |

## B. Additive entries (no existing contract removed)

ownerPageRoutes +11 new / ~18 changed (apiCapabilityRequirements of `/owner`, `/owner/alerts`, `/owner/approvals`,
`/owner/automation`, `/owner/data`, `/owner/finance`, `/owner/first-run` gained entries); ownerApiRoutes +33 / ~6;
sidebarItems +8 / ~1; capabilityGates +6; ownerActions mutationEndpoints/source/status literals added for
process_execution (`/delegate`), tasks (`/reassign`), finance_actions (`/execute` + sources + status type),
operations_actions (equipment PATCH added; method list POST→POST,PATCH), strategy_actions (transfer-execution
sources), approvals (status literals PENDING/REJECTED observed), learning_actions (`/reassess`);
domainPackages/domainServices/businessContextPages/public/consulting/admin touched-route lists additive.
Nothing removed. Changed wording only: comingSoon "Integrations" blurb
(“Connect QuickBooks, HubSpot…” → “QuickBooks connects from My Business. More tools are coming.”) and the matching
sidebar item — the earlier note that a placeholder was *removed* is corrected: it is *reworded*; owner to confirm.

## C. Equipment PATCH
Independently verified: PATCH keeps `OWNER_MANAGE` (contract test), GET uses `OWNER_VIEW`.

## D. Approval process to adopt the baseline (owner-only)
1. Owner decides A (per row), confirms the comingSoon rewording.
2. In one explicit change: regenerate the baseline with the generator (no scanner/allowlist/suppression change), record
   the decision and exact SHA in the approval package, run the verifier + its 33 unit tests.
3. No remote push/CI is implied by this document.

## E. Exact owner decisions requested (re-verified 2026-12-16 at the final local HEAD; candidate baseline byte-identical to the one reviewed above — no contract difference introduced since)

1. Accept the five additive GET handlers (OWNER_VIEW) — conditionally approved already; evidence now complete: contract test 5/5, real-route read matrix (owner 200 / plain member 403 / unauthenticated 401-403 / tenant isolation) in `owner-only-actor-authority.db.test.ts` 9/9.
2. Accept `/api/owner/approval` POST capability `CONSULTING_APPROVE` -> `APPROVAL_REQUEST` (principle already approved).
3. Decide whether `/api/owner/approval` GET and PATCH may drop the platform gate `CONSULTING_APPROVE`. Justification: the service decides authority (active membership, owner / supervisor chain / live grant, delegable domain, business, zero-declared exposure, unchanged bound assignment) with authority-before-disclosure; the coarse consulting capability is unrelated to owner approvals and blocked legitimate delegated supervisors. Runtime proof: route matrix 6/6 + hardening 18/18. Alternative if not approved: keep `CONSULTING_APPROVE` on GET/PATCH, which would make delegated-supervisor approval unusable (restriction would be registered).
4. Confirm the reworded "Integrations" coming-soon blurb and its sidebar item (wording only).
5. Then, in one explicit product-change commit, regenerate the baseline with the generator (no scanner/allowlist/suppression change, no change to the accepted anchor beyond that regeneration), record the decision and exact SHA in the approval package, and run the verifier and its unit tests. Until then the preservation gate fails closed on the 9 known violations.

## Owner approval and regeneration record (2026-12-17)

The owner approved, in writing and naming each change: (1) five additive `OWNER_VIEW` GET handlers (equipment, processes, SOP documents, staff training, standing instructions); (2) `POST /api/owner/approval` `CONSULTING_APPROVE` -> `APPROVAL_REQUEST`; (3) `GET`/`PATCH /api/owner/approval` generic `CONSULTING_APPROVE` gate replaced by mandatory operation-specific authorization in the service/policy layer (not unrestricted access); (4) revised Integrations coming-soon wording with its sidebar item preserved.

Regenerated once with `node scripts/ux/generate-owner-feature-baseline.mjs` in the same PR as the product change (PRESERVATION_CHANGE_PROCESS.md step 4). `ACCEPTED_BASELINE_SHA` and the scanner are unchanged. Verifier: PASS; its unit tests: 33/33.

Semantic diff against the approved changes: every set is additive or an informational refresh, plus the four approved contract changes above. Two informational fields moved that are not on the approved list and are not checked by the verifier; they are disclosed, not silently accepted: `/owner/cashflow` `deepLinkedFrom` no longer lists the onboarding page (already on main via `1041e09a2`, "without Guided setup/Cashflow-page navigation"), and `/owner/automation` `businessContextBehavior` WORKSPACE_ONLY -> SHARED_ACTIVE_BUSINESS (branch commit `01933500a`, Automation page standing-instruction panel). Neither removes a route, API, capability, action or state.
