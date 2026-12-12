# FirstTry read-only reuse register (owner directive 2026-12-12)

Authority: permanent amendment to the existing OpsIQ programme; not a new project or roadmap. Governing text: `PERMANENT_PRODUCT_OBJECTIVE.md` section 4a and the matching paragraph in `CLAUDE.md`. This file is the single register of reconciled candidates; do not restate the rules elsewhere.

## Boundaries (binding)
- Source studied: `Firsttry-Solutions/Firsttry` (public), **read-only** (shallow clone in a scratch directory; never committed, pushed or modified).
- No change to FirstTry. No bridge repository. No merging of the products. No cross-product runtime, build or package dependency. FirstTry stays separate and preserved.
- **Licence:** FirstTry is under FSAL 1.0 (source-available; commercial use, derivative works and redistribution need written permission from "FirstTry Technologies"). Commit history shows the owner account as author, but the copyright holder's identity and any permission are **unverified**. Therefore: patterns, designs and test ideas only; independently written OpsIQ code; **no verbatim code or text copied** until the owner records written licence clearance here.
- Every candidate is reconciled against the latest OpsIQ source (`main` e3b8d5da / R6 branch), outstanding requirements and the schedule before any work. Prefer closing existing gaps; no scope additions.
- Implementation of an accepted candidate follows the normal rules (reuse-first, branch deployment suppression, one PR per root-cause class, owner exact-SHA merge).

## Reconciled candidates (FirstTry commit `55f1fbd`, 2026-12-11)

| # | FirstTry pattern | OpsIQ reconciliation (exact paths) | Disposition |
|---|---|---|---|
| 1 | Recursive canonical JSON, versioned hash (`atlassian/forge-app/src/shared/canonicalV2.ts`; array-replacer pitfall) | OpsIQ already has `src/services/integrity/hash.ts` (`canonicalStringify`, recursive) and the regression test `src/__tests__/integrity/replacer-allowlist-hash-sites.test.ts` pinning the same defect class; no array-replacer hash sites in `src/` or `scripts/` | **Already closed — unchanged.** Nothing to implement. |
| 2 | Tamper-evident ledger / hash chain; offline proof verification | OpsIQ has `src/services/audit-event-hash-chain-validator.ts`, `src/domain/remote-operations/offline-integrity.ts`, `src/services/privacy-erasure/erasure-ledger.ts` | **Already covered.** No import. |
| 3 | Enterprise trust/security pack (security overview, data flow, data classification, subprocessors, threat model, disclosure policy, security.txt, control mapping) | OpsIQ exposes only `src/app/privacy` and `src/app/terms`; no `public/.well-known/security.txt`, no subprocessor/data-flow/threat-model pages | **Genuine gap, held for owner decision.** Publishing is outward-facing (RELEASE_HOLD, deployment, public claims must be verified only), a DPA needs qualified counsel, and a contact address and sub-processor list are owner facts. Internal first step if approved: write an OpsIQ-specific data-flow and sub-processor inventory from actual code and env (independent text), then a trust page set. |
| 4 | Error-envelope architecture; run-scoped freeze lock; source-scan tests | OpsIQ already centralises errors, idempotency and route/policy scanners (`route-scanner`, `phase-i10-enforcement-scanner`) | **No gap evidenced.** Re-evaluate only if a concrete defect appears. |

## Open register actions
1. Owner: confirm copyright ownership/permission for FSAL material (or confirm patterns-only is sufficient).
2. Owner: decide whether to commission the trust pack (candidate 3), contact address, and counsel review.
3. Re-run this reconciliation only when FirstTry or the relevant OpsIQ requirement changes; keep this table deduplicated.
