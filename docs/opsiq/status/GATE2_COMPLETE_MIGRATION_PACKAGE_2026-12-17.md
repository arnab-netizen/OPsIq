# Gate 2 complete pending-migration package — 2026-12-17 (PREPARATION ONLY; nothing executed or approved)

Main after PR #748: `4d3f0ed9126a22d3194d22cbfa55a6be6980926b` (merge of `7fd8b5f4209426b4255c10403bf7b11c24f9f97e` over `8e9ad2956221a230cb82e14745568dd87fdab98f`). RELEASE_HOLD active. No production migration, deployment, credential or grant change was made. Owner-only: Gate 2, backups/snapshots, privilege cutover, runtime-role switch.

## 1. Verified facts (read-only)
- **Production identity:** Neon project `patient-lake-61323111` ("OPSIQ NEW"), branch `br-purple-boat-ayjn6zl6`, database `neondb`; SELECT-only read on 2026-12-17 (credentials not read or printed).
- **Actual ledger:** 193 finished, 0 unfinished, 0 rolled back; newest `20261119140000_subscription_stripe_subscription_created_at`; ledger md5 anchor `74fc34dd70bc94acd6f699b4eab1e58d`.
- **Local chain on main:** 216 migrations. The first 193 (name|sha256 checksum) reproduce production's anchor exactly (`74fc34dd…` = `74fc34dd…`), so the production ledger is a checksum-identical prefix of main. **Pending set: exactly 23** (216 − 193), ordered below. Disposable fresh-deploy and upgrade-from-main proofs exist for the final two (see PR #748).

## 2. Ordered pending set (23)
| # | Migration | sha256 | Batch eligibility |
|---|---|---|---|
| 1 | `20261206000000_finance_verification_separation_of_duty` | `78a4516a3510…` | additive-only scan PASS |
| 2 | `20261206010000_engagement_experiments` | `0ab6bbb953cd…` | additive-only scan PASS |
| 3 | `20261206020000_proof_process_task_link` | `f71acd848bb0…` | additive-only scan PASS |
| 4 | `20261207010000_outcome_learning_facts` | `ab3a3487a146…` | additive-only scan PASS |
| 5 | `20261207010001_outcome_learning_facts_guards` | `b9bdc45dacaa…` | NOT additive-batch eligible: dollar-quoted functions/triggers |
| 6 | `20261212010000_workspace_invitations` | `7c6a2056a749…` | additive-only scan PASS |
| 7 | `20261212020000_user_mfa` | `82721d4c65ec…` | additive-only scan PASS |
| 8 | `20261212030000_workspace_locations` | `3918c76c1f8b…` | additive-only scan PASS |
| 9 | `20261212040000_delegated_task_authority_inputs` | `6184fbc11e43…` | additive-only scan PASS |
| 10 | `20261212050000_user_passkeys` | `eba53c09f0ff…` | additive-only scan PASS |
| 11 | `20261212060000_scim_tokens` | `d28e797e6095…` | additive-only scan PASS |
| 12 | `20261212080000_passkey_challenge_binding` | `283218c3d880…` | additive-only scan PASS |
| 13 | `20261212090000_location_business_link` | `614a16e8fb41…` | NOT additive-batch eligible: FK on existing table not NOT VALID |
| 14 | `20261212100000_workspace_sso` | `11ffe1491a19…` | additive-only scan PASS |
| 15 | `20261212120000_delegated_task_process_link` | `c0bc25e06461…` | additive-only scan PASS |
| 16 | `20261212130000_delegated_task_work_packages` | `7f5050ce5439…` | NOT additive-batch eligible: non-literal ARRAY default + DROP |
| 17 | `20261212140000_org_units` | `30b45077a841…` | NOT additive-batch eligible: non-literal ARRAY default + FK on existing table |
| 18 | `20261213150000_approval_amount` | `634e28a925cc…` | NOT additive-batch eligible: CHECK constraint on existing table not NOT VALID |
| 19 | `20261213160000_session_mfa_method` | `a4fb7cf5e69c…` | NOT additive-batch eligible: CHECK constraint on existing table not NOT VALID |
| 20 | `20261216000000_owner_daily_brief_preference` | `70bdedcde853…` | NOT additive-batch eligible: non-literal gen_random_uuid() default |
| 21 | `20261216010000_owner_read_tokens` | `7545fb3e0e91…` | additive-only scan PASS |
| 22 | `20261217000000_process_task_approval_binding` | `d924659bf15c…` | additive-only scan PASS |
| 23 | `20261217010000_governed_action_exposure` | `a7cc5509d9dc…` | additive-only scan PASS |

16 pass the additive-only scan; **7 do not** (the guards migration `20261207010001` and six later ones), as marked above.

## 3. Genuine dependency found (needs an owner-approved runbook decision, not a guess)
`docs/opsiq/ci/PRODUCTION_BATCH_MIGRATION_RUNBOOK.md`: `MAIN_BATCH` accepts at most 10 additive-only migrations; `MAIN` applies a migration only when it is the **sole** pending one. The 23 interleave 16 additive and 7 non-additive migrations in dependency order, so neither mode alone can apply the chain: a non-additive migration is never the sole pending one while later migrations remain, and a batch cannot skip over it. Existing acceptance requirement: every production migration is applied only through the existing gated workflow with ledger anchoring and post-batch verification. Options for the owner (none executed): (a) extend the manifest/scan to admit reviewed non-additive migrations with explicit per-migration rollback and verification (the existing manifest `rollbackSql`/`creates` mechanism), or (b) split into ordered contiguous manifests with each non-additive migration applied under MAIN after the preceding batch **and** once only it remains pending (requires staging the chain across successive merges, which changes what is on main). Recommended: (a), because the chain's order and checksums are already fixed and proven on disposable PostgreSQL.

## 4. Remaining prerequisites (all owner-only)
1. Fresh recovery point: the only manual Neon snapshot is stale (2026-11-22); history retention is 6 h; no schedule. A snapshot before the first dispatch and the manifest's recorded PITR coordinate are required.
2. Production-operator environment approval for `migrate-production.yml`; `expected_main_sha` = actual main HEAD at dispatch (currently `4d3f0ed9…`).
3. Privilege cutover (`audit_events`) and runtime-role switch (Stage 7 owner package section 6) after the schema is current; reconcile against the LATEST schema only after the chain is applied.
4. Pre-batch dependency check: production-sized rehearsal and Neon branch behaviour are NOT proven (Stage 7 package section 13).
5. Post-merge Main Integration and DB Verification (LANE_B, use_neon_secrets=false) on `4d3f0ed9…`: dispatched by the owner; not yet recorded.

## 5. Not claimed
PR #748 is CI_PROVEN and LOCAL_PROVEN only. Not hosted-proven, not real-business-proven, no bundle closed, Stage 7 unchanged (0/16 invariants proven).
