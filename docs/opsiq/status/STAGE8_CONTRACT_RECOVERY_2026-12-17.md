# Stage 8 contract recovery record — 2026-12-17

Purpose: recover the original Stage 8 contract as far as the repository allows, without inventing authority. Evidence level: **PARTIAL (reconstructed from repository records; not the owner's original text)**. Ratification remains the owner's.

## What the repository actually contains

| Source | What it says about Stage 8 | Status |
|---|---|---|
| `docs/opsiq/status/STAGE_2_TRUTH_AUDIT.md` ("Stages 8–12") | **Stage 8 — Real-Business Onboarding.** Entry gate: all 21 pilot gate items (O01–O21) pass; all Stage 3–7 work complete. Activities: seed a private workspace with real business data (not the demo seed); complete the owner onboarding flow; verify all 8 domain diagnostic cycles complete at least one full snapshot → diagnosis → action → verification round with real data. Stage 9 then requires "Stage 8 complete". | A planning document from the truth audit; not shown to be the owner's original contract. |
| `.claude/execution_state.json` (`active_state_archive_2026_12_10`) and `docs/opsiq/evidence/stage-7/README.md` | The label `STAGE_8_PRIVATE_OWNER_PRODUCTION_CLOSED` was asserted by an earlier session and **exists in no commit, ledger entry or bundle manifest**. The 2026-08-01 audit lists what evidence would be needed and is absent: production migration verification, owner bootstrap, authenticated owner flow, a governed owner mutation with its audit event, production readiness, scheduler execution. | The rule recorded there: an interactive-agent artifact is not valid Stage 8 or Stage 7 evidence. |
| Git history, PRs #266–#272 (2026-07-31/08-01) | Implementation of the private-owner path: private-owner seed audit-actor FK fix (#266), advisory lock + 12-invariant `CLEAN_FIRST_SEED` assertion (#267), `startup_status` scoped to the deployment and fail-closed without identity (#268), Vercel cron made deployable on the current plan (#269), prevention controls (#272). | Functionality only; no closure record. |
| `docs/opsiq/status/STAGE7_OWNER_APPROVAL_PACKAGE.md` §15/§17 | Stage 8 functionality is unchanged; no deletion or replacement; the original contract text is not in the repository; ratification is the owner's. | Consistent with this record. |

## What this record does and does not establish

* It recovers two consistent descriptions of the intent (real-business onboarding of a private owner; production evidence of bootstrap, authenticated flow, governed mutation with audit, readiness and scheduler execution). It does **not** establish the original contract text, its acceptance criteria wording, or an owner-approved definition.
* Stage 8 stays **NOT CLOSED**: no four-field evidence exists, and none of the six production evidence items above can exist before Gate 2, the privilege transition and the genuine owner pilot.
* No Stage 8 functionality was changed or replaced by this record; the permanent objective's rule that nothing is narrowed or silently redefined stands.

## Owner decision (minimum)

Provide or ratify the Stage 8 contract: either confirm that the "Real-Business Onboarding" definition above, combined with the six production evidence items, is the contract, or supply the original text. Until then it is carried as `UNVERIFIED` in the registers.
