# OpsIQ Value First V6.1/V6.2 — Canonical Evidence Record

Programme day 0 = 2026-12-05. Day 2 = 12-07, Day 7 = 12-12, Day 14 = 12-19, Day 30 = 2027-01-04, Day 60 = 2027-02-03.
Evidence classes: SOURCE_VERIFIED, EXECUTED_TEST, CI_VERIFIED, SANDBOX_VERIFIED, HOSTED_VERIFIED, CUSTOMER_VALIDATED, PAYMENT_VERIFIED, UNVERIFIED, BLOCKED.
Entries state what was observed on 2026-12-05 and from where. Nothing here is a self-grade.

## 1. Baseline

| Item | Finding | Class |
|---|---|---|
| origin/main | `934ed3e93fc93595df6aa9818ca93f14b7607852` — equals the previously inspected baseline | SOURCE_VERIFIED (git) |
| Open PRs | 30+ listed. Relevant: #742/#739 FirstTry evidence (review only), #741 contact routing, #738 Reply-To, #723 agency feedback/diagnostic events, #720 Paddle readiness record (HOLD: not to merge while release hold stands), #636 QBO support/privacy/Intuit pre-portal evidence (DRAFT, owner legal review), #638 scheduler cron every 15 min (DO NOT MERGE). Remainder are dependency bumps | SOURCE_VERIFIED (gh api) |
| Hosted production | Latest production deployment `dpl_5YfWaquMvdUCbesYVkdtsmWeczeq` (READY) was built from branch `release/firsttry-claims-correction` @ `79aa8439`, not from main. A previous release branch commit message states production runs a narrow candidate built from `9ec797f3`, with main 115 commits ahead | HOSTED_VERIFIED for "what is deployed"; main's QBO/commercial code is **not** shown to be deployed |
| `vercel.json` cron | One cron: `/api/internal/cron/scheduler`, `0 3 * * *` (daily). #638 (15-min) is unmerged | SOURCE_VERIFIED |
| Production freeze / DB permissions | Not bypassed. Not re-verified: no production DB read was attempted | UNVERIFIED |
| `.claude/active-state.json` | Stale (last_updated 2026-10-24; Stage 7 text, main_sha `036c5269`). Not a reliable current-state source | SOURCE_VERIFIED |

## 2. Acquisition (critical path)

- Policy `docs/opsiq/acquisition/ACQUISITION_POLICY.md` (owner directive 2026-11-20) is ACTIVE: no new cold first touch from `opsiq.solutions`; `AUTONOMOUS_NEW_FIRST_TOUCH` paused. No new domain, subscription, purchased/scraped list, platform bypass.
- Ledger: all accounts and beta requests before 2026-11-20 are owner test data. **Genuine customers: 0.** Resource #1 LinkedIn post: 2 impressions, 0 clicks. Per-channel effect otherwise INSUFFICIENT DATA or UNKNOWN. UTM breakdown needs a paid Vercel tier (not purchased).
- Permitted routes exist on paper (inbound, organic, editorial, replies, permission-based referral, owner personal channel). **No evidence of any qualified response, evaluation or payment.** Verification of platform permissions for external communities has not been done (needs the owner's account access).
- Status: **ACQUISITION_NOT_YET_ESTABLISHED.** Not yet `ACQUISITION_BLOCKED`: permitted organic channels exist but have produced no measurable exposure. Re-classify by Day 7 (12-12) from the owner's channel analytics.

## 3. Intuit / QuickBooks

- Implementation present in `src/services/quickbooks/` (client, token manager, rate limiter, scheduling, sync, materialization, provenance, webhook, lifecycle) with DB tests incl. `qbo-to-decision.db.test.ts`. Not re-executed this session (no DB run authorised for this check). Class: SOURCE_VERIFIED only.
- Intuit sandbox acceptance: architecture doc says `BLOCKED_EXTERNAL` from the build environment; the directive records historical real sandbox acceptance. Not independently verified here. Intuit hosts (`oauth.platform.intuit.com`, `developer.intuit.com`) are unreachable from this container (proxy refusal, HTTP 000). **Production credential / assessment status: UNVERIFIED — needs the account holder's developer-portal view.**
- Chain finding (SOURCE_VERIFIED): sync materializes snapshots and flags analysis as out of date (`dependenciesChanged`); the test asserts that "sync alone never decides" and the owner must re-run the diagnosis. Notification service is referenced only by `/api/notifications` routes; **no QuickBooks or finance producer calls it.** So changed QuickBooks evidence → owner notification is **not connected**. The smallest missing link would be: after a materialization that supersedes a snapshot or moves a dependency → enqueue via the existing scheduler producers (`enqueueDueReassessmentScanTasks`) → existing notification service. Per V6.1 §10 not implemented before Gate Zero.
- Notification truth: the notification service marks email as `sent`, never `delivered` (SOURCE_VERIFIED); only IN_APP is "delivered". Provider delivery confirmation remains unproven.
- Rate limiting: realm-level limiter below Intuit's published caps with bounded 429 backoff (SOURCE_VERIFIED, `qbo-rate-limiter.ts`, tests exist). Intuit tier/usage visibility: UNVERIFIED.
- Daily cron means scheduled sync/reassessment cadence is at most daily; "proactive recurring management" may not be claimed.

## 4. Paddle / payment

- Live Paddle seller verification: **UNVERIFIED.** `api.paddle.com` is unreachable from this container and no Paddle key exists in this environment (env contains only database URLs). `GET /verifications?verification_type=onboarding` (needs `verification.read`) was not callable. Exact step for the account holder: Paddle dashboard → Checkout/Business verification status, or supply a read-only key through the environment credential form (never in chat).
- Repo: `COMMERCIAL_MINIMUM.md` states live approval `NOT_STARTED`; `RELEASE_BLOCKERS.json` open: RB4 (price, live product/price, Plan seed), Preview enforcement-ON acceptance, Paddle live approval. `PRODUCTION_PAYMENT_GATE_ENABLED=NO`, paywall OFF, price undecided. $49 remains unapproved.
- Reconciliation note: OWNER_DECISIONS.md and RELEASE_BLOCKERS.json agree. PR #720 (authoritative Paddle readiness record) is on HOLD and unmerged; its content has not been reconciled into main.
- Checkout, settlement, entitlements, cancellation/refund and fulfilment: code and sandbox tests exist (`paddle-*` tests); real Paddle sandbox E2E is BLOCKED_BY_EXECUTION_ENVIRONMENT. Class: SOURCE_VERIFIED. PAYMENT_VERIFIED: none.
- Sole-trader / individual eligibility and consulting-services eligibility must be confirmed with Paddle directly. Not assumed.

## 5. Legal

PR #636 (QuickBooks privacy/terms/support, DRAFT) awaits owner legal review. No evidence that qualified legal or tax review has occurred. Contracting identity, jurisdiction, tax registration and Intuit processor-agreement terms are unconfirmed. Paid customers must not be accepted until these are resolved.

## 6. Compliance boundaries restated (binding)

No raw customer QuickBooks data to Claude Code or any external AI; synthetic fixtures only. No formal benchmarking using Intuit platform/sandbox/data until the Intuit terms are reviewed and the activity is established as permitted. OpsIQ's own no-training-on-customer-financials rule is an OpsIQ policy.

## 7. Status board

| Lane | Status |
|---|---|
| Engineering | Baseline verified; no defect work started; recurring-automation gap identified (§3) |
| Intuit production | UNVERIFIED — owner portal check needed |
| Paddle payment readiness | UNVERIFIED / NOT_STARTED live; sandbox E2E BLOCKED |
| Legal readiness | NOT_REVIEWED |
| Acquisition | NOT_YET_ESTABLISHED; genuine customers 0 |
| Genuine evaluations | 0 |
| Recurring automation | NOT_CONNECTED end to end |
| Actual execution | none |
| Measured workload reduction | none (planning constants in `owner-workload-budget.ts` are estimates, not measurements) |
| Customer preference | none |
| Collected revenue | $0 |
| Repeat customer value | none |
| Disposition | pending (programme at day 0) |
