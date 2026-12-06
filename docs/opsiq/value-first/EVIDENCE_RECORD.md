# OpsIQ Value First V6.1/V6.2 — Canonical Evidence Record

Programme day 0 = 2026-12-05. Day 2 = 12-07, Day 7 = 12-12, Day 14 = 12-19, Day 30 = 2027-01-04, Day 60 = 2027-02-03.
Evidence classes: SOURCE_VERIFIED, EXECUTED_TEST, CI_VERIFIED, SANDBOX_VERIFIED, HOSTED_VERIFIED, CUSTOMER_VALIDATED, PAYMENT_VERIFIED, UNVERIFIED, BLOCKED.
Revision 3 (2026-12-05, after Day 0 execution corrections; §11 is new and supersedes any conflicting earlier line). Corrections to revision 1 are listed in §10; superseded statements are not kept as fact.

## 1. Production source identity (corrected)

| Item | Finding | Class |
|---|---|---|
| `origin/main` | `934ed3e9…` (equals the baseline) | SOURCE_VERIFIED |
| Serving deployment | `opsiq.solutions` requests in production logs are served by `dpl_5YfWaquMvdUCbesYVkdtsmWeczeq`, commit `79aa8439` (branch `release/firsttry-claims-correction`), target production, READY. The deployment's own alias list does not show the apex domain; the runtime logs do | HOSTED_VERIFIED |
| Relationship to main | merge-base `37370e28`. Production has 18 commits main lacks (FirstTry evidence pages, agency calculator suite, agency beta invitation). Main has 115 commits production lacks. 345 `src` files differ | SOURCE_VERIFIED |
| Blob identity | `qbo-sync-scheduling.ts`, `qbo-first-run-offer.ts`, `first-diagnosis.service.ts`, `OWNER_DECISIONS.md`, `AgencyDiagnosticClient.tsx` are identical in main and production (checked with `git rev-parse` on both commits) | SOURCE_VERIFIED |
| Differences that matter | production lacks main's versions of `scheduler/scheduler-producers.ts`, `infra/scheduler-handlers.ts`, `api/internal/cron/scheduler/route.ts`, the Paddle webhook route, notification routes, first-run actions/acceptance contract, and 4 migration files. Other QBO source files are identical | SOURCE_VERIFIED |
| Database vs code | Production DB (Neon project "OPSIQ NEW", read-only query of `_prisma_migrations`): 193 migrations finished, 0 unfinished, latest `20261119140000_subscription_stripe_subscription_created_at`. The DB is **ahead** of the deployed code by the 4 migrations production lacks. No incompatibility found; additive-migration compatibility is not proven | HOSTED_VERIFIED (migration state) |
| Feature gates (Vercel env, names only, values not read) | Production target has NO `QUICKBOOKS_*`, `OAUTH_TOKEN_ENCRYPTION_KEY`, `PADDLE_*`, `BILLING_PAYWALL_ENFORCEMENT`. Those exist only for Preview/branch targets. Production has `RESEND_API_KEY`, `CRON_SECRET`, `PUBLIC_BETA_ENABLED`, `PUBLIC_BETA_WORKSPACE_CAP`, Sentry. Production DB: `qbo_connections`=0, `plans`=0 | HOSTED_VERIFIED |
| Conclusion | QuickBooks source is included in the production release (inclusion), but QuickBooks is **not configured or enabled** there (configuration), no connection has ever been made in production (runtime), and no customer has used it (acceptance). Payments are dormant for the same reason | — |
| Cron | `vercel.json` in production and main: one daily cron `0 3 * * *`. PR #638 (`*/15`) is unmerged. Vercel plan is Pro per the Intuit pre-portal pack and PR #638 | SOURCE_VERIFIED |
| Release hold | not bypassed; nothing deployed or merged | — |

## 2. QuickBooks / Intuit

- `HISTORICAL_REAL_SANDBOX_ACCEPTANCE=PASS_RECORDED` — final section of `QBO_V1_SANDBOX_ACCEPTANCE_RUNBOOK.md`, real Intuit Sandbox run 2026-10-25, accepted head `bb4e52f5…`. Supersedes the older "BLOCKED_EXTERNAL" statement in `QBO_V1_ARCHITECTURE.md` §12 (that doc line is stale). Not re-run.
- `CURRENT_CANDIDATE_REGRESSION=EXECUTED_TEST` on main `934ed3e9`, isolated local PostgreSQL 16 (loopback, all 193 migrations applied, no remote DB): QuickBooks service + domain + erasure tests, 286 passed / 0 failed / 27 skipped (all 27 in `qbo-erasure.db.test.ts`, skipped by that suite's own gate; reason not investigated). `qbo-to-decision.db.test.ts` ran and passed. Broader run: billing + agency + owner-first-run + owner-finance, 417 files, 1507 tests passed, 0 failed.
- `PRODUCTION_QBO_ACCEPTANCE=UNVERIFIED` (not enabled, §1). Intuit production credentials/assessment status: UNVERIFIED. Intuit hosts are unreachable from this container; no authorised Intuit connector exists in this session. Needs the account holder's developer-portal view.
- Questionnaire basis already exists: PR #636 `docs/opsiq/product/INTUIT_PRODUCTION_PRE_PORTAL_EVIDENCE.md` (draft, refreshed 2026-11-15). It records CLAIM/EVIDENCE/STATUS rows, URLs, retention/erasure truth and open items. No duplicate was written. Items in it that need re-verification before submission: backup operation, Neon history window (still 21600s on the sandbox projects read here), erasure role in production, signed webhook path, processor-agreement requirements, app type declared as external commercial.
- Owner-only: portal login, app details, attestations, submission.

## 3. Recurring automation (lifecycle trace, SOURCE_VERIFIED)

Chain: changed evidence → durable reassessment → diagnosis → decision reconciliation → work preparation → approval → execution → proof → outcome.
- Webhook → `reactToQboWebhook` sets a coalesced pending marker and one idempotent scheduler task. A best-effort `after()` accelerator (50 s budget) usually finishes the sync; otherwise the task waits for the next cron drain. With the daily cron the worst case is about 24 hours, and retry backoffs (60/300/900 s) are stretched to days. PR #638 (`*/15`, includes email-retry spacing fix, 9 hostile DB tests) addresses cadence; not merged, not duplicated.
- Sync → materialization marks analysis out of date (`dependenciesChanged`) and **stops**. Tested behaviour: "sync alone never decides"; the owner must press the diagnosis button.
- Time-based reassessment exists (`due-reassessment.service.ts`, overdue open budget actions) with a commercial-capability check and per-day idempotency. It is not triggered by QuickBooks evidence.
- Missing connections (smallest set): (1) a changed/amended QuickBooks snapshot or moved dependency → a scheduler producer task (existing pattern in `scheduler-producers.ts`) → governed re-run or a "re-run needed" decision item with entitlement and stale-evidence checks; (2) delivery of an owner notification. A notification call alone is not recurring management. Not implemented (pre-Gate-Zero).
- Notification semantics: email status is `sent` at best, never `delivered`; only in-app is `delivered`. Delivery proof needs a provider webhook. Resend metrics since 11-20: 5 sent, 4 delivered, 1 permanent bounce, 0 opened.
- Claim allowed today: "owner is shown that analysis is out of date after a sync". Not allowed: proactive recurring management.

## 4. Acquisition and channel access matrix

Policy of 2026-11-20 stands. Genuine customers: 0.

| Channel | Access | Recruitment permission | Last actual publication/delivery | Reach evidence | Genuine responses | Next permitted activity | Executed |
|---|---|---|---|---|---|---|---|
| Metricool (brand `opsiq.solutions`, id 7085178; LinkedIn org, Facebook page, Instagram, YouTube connected) | VERIFIED, **FREE plan**; Gmail shows repeated "monthly post limit" warnings | Own pages only | Two posts scheduled: LinkedIn 12-07, Facebook 12-08 10:00 IST (PENDING). Earlier publication dates UNKNOWN | LinkedIn Resource #1 post: 2 impressions, 0 clicks (ledger) | 0 | Post as scheduled | **Edited both scheduled posts** to replace "invite-only free beta" with "free beta (sign-up is subject to capacity)" (production admission mode is `OPEN_BETA`; "invite-only" was inaccurate). Ids changed to 455156878 / 455156926. Nothing else changed. Not yet published |
| Vercel Web Analytics | VERIFIED via MCP. Plan is paid (Pro) but **UTM dimensions return 402** (needs Web Analytics Plus or Enterprise). Referrer breakdown works | n/a | n/a | 2026-11-20→12-05 referrers (visitors/pageviews): direct 112/155, facebook.com 19/22, google.com 10/17, m.facebook.com 10/11, producthunt.com 1/1 | n/a | UTM attribution from `beta_requests` only | read-only |
| First-party signup | production DB: `beta_requests` since 11-20 = **0**, `users` since 11-20 = **0** | OPEN_BETA with workspace cap | — | — | **0** | — | read-only counts |
| Gmail (`contactus@`) | VERIFIED | Replies and existing conversations only | Outbound editorial/guest-article pitches (ThingsOfBusiness, Business Spotlight, Scale Saathi, Upbase, GrowthFolks); 3 bounces | — | 0 buyer replies. The one reply (GrowthFolks) is a vendor pitch; an earlier out-of-office from a prospect | Reply only to genuine buyers | none this session |
| Resend | VERIFIED (MCP) | transactional | 5 sent / 4 delivered / 1 bounced since 11-20 | opens 0 | 0 | — | read-only |
| Product Hunt | 1 referral visitor | n/a | UNKNOWN launch state | 1 visitor | 0 | verify listing | not verified |
| Facebook referrals | 29 visitors (m.+www) from unattributed sources | own page | UNKNOWN | see above | 0 | — | — |
| LinkedIn / Instagram analytics, Google Search Console, directories (StartupStash listing confirmation pending in Gmail) | Metricool analytics tool available but not queried for post-level numbers; GSC not queried; directory confirmation not actioned | — | — | — | 0 | confirm StartupStash listing (owner click) | not executed |

Verdict: `ACQUISITION_NOT_YET_ESTABLISHED`. Permitted channels exist and are verified accessible; exposure is tiny and no qualified response exists. The free Metricool plan caps posting volume. No new tool, domain or list was bought or created. No cold outreach was sent. Not yet posted: a specific "tell me about one recurring cash/receivables task you manage" invitation, because the selected intervention is not chosen and the stated beta/QuickBooks capability must be accurate first (QuickBooks is not enabled in production). Drafting this invitation is the next step; publication would use the Metricool free quota.

## 5. Public customer journey (HOSTED_VERIFIED, read-only browser run)

- `/agency` loads without account, is pre-filled with a labelled worked example, and returns a prioritised issue. Example result: "Delivery margin is 45% … top clients logged 20% more hours than were scoped", with a weekly action and an optional beta CTA. Input validation messages appear for zero revenue and blank billable hours.
- Defect A: with the example values untouched the tool produces a confident-looking result, and production counts it as a completion; PR #723 splits example-vs-edited events (draft, unmerged, behind release hold).
- Observation B (not a confirmed defect): with revenue -5 and billable hours left blank from the previous step, the form reported only the billable-hours error. Two invalid fields, one message shown; whether revenue -5 is rejected on its own was not isolated.
- `/beta` states limits plainly (not lawyer-reviewed, no guaranteed outcomes, no billing). `GET /api/auth/beta-status` returns `{"enabled":true,"admissionMode":"OPEN_BETA"}`.
- Stranger journey: discover → free diagnostic → understand beta → sign up is possible. Not tested: actual signup submission (would create production records). Genuine interest evidence: none.
- Defect C: scheduled social copy said "invite-only" while admission is OPEN_BETA (fixed in the scheduler, §4).

## 6. Paddle / payment (reconciled with PR #720)

- PR #720 (`PADDLE_READINESS_AND_ACTIVATION.md`, draft, behind main) is the authoritative readiness record; no second document written. It records activation DEFERRED until genuine demand, production `PADDLE_*` absent (confirmed here for env names), plans empty (confirmed: `plans`=0), historical sandbox checkout verified from database evidence, full lifecycle not accepted, gaps G1–G4.
- Live seller verification: `PADDLE_LIVE_STATUS=UNVERIFIED`. `api.paddle.com` unreachable from the container and no Paddle connector or key exists in this session; `GET /verifications?verification_type=onboarding` not callable. Gmail contains only Paddle `[TEST]` emails. No approval invented. No price set. $49 remains unapproved.
- PAYMENT_VERIFIED: none. Collected revenue: $0.
- Owner-only: Paddle identity verification, eligibility answer for the founder's jurisdiction and for consulting services.

## 7. Legal

PR #636 (draft, `LEGAL_TEXT_CHANGE_REQUIRES_OWNER_REVIEW=YES`) holds the QuickBooks privacy/terms/support text. Terms and `/beta` state the text was not lawyer-reviewed; no evidence of qualified review. Contracting identity, jurisdiction, tax, processor-agreement terms: unconfirmed. No paid customer may be accepted until resolved.

## 8. Executed engineering evidence

Environment: loopback PostgreSQL 16 on 127.0.0.1:54329, throwaway data directory, `DATABASE_URL`/`TEST_DATABASE_URL`/`MIGRATION_DATABASE_URL` overridden so no remote database was used for tests. 193 migrations applied from zero.
- QuickBooks + privacy erasure: 286 passed, 0 failed, 27 skipped.
- QuickBooks domain/service + erasure files together: 34 files passed, 1 skipped, 402 tests passed.
- billing/agency/owner-first-run/owner-finance: 1507 passed, 0 failed.
- Not run: lint, `tsc`, build (no code changed); calculators suite beyond the agency tests; hosted behaviour of QuickBooks.

## 9. Status board

| Lane | Status |
|---|---|
| Engineering | Regression green on main; no confirmed financial/security defect; Observation B (single-error display) unisolated |
| Intuit production | UNVERIFIED; QuickBooks not enabled in production |
| Paddle payment readiness | UNVERIFIED live; dormant; sandbox lifecycle incomplete |
| Legal readiness | NOT_REVIEWED |
| Acquisition | NOT_YET_ESTABLISHED; scheduled posts corrected, not yet published |
| Genuine evaluations | 0 |
| Recurring automation | NOT_CONNECTED end to end (sync→stale flag only; daily cadence) |
| Actual execution | none |
| Measured workload reduction | none |
| Customer preference | none |
| Collected revenue | $0 |
| Repeat customer value | none |

## 10. Corrections to revision 1

1. "Main's QBO/commercial code is not shown to be deployed" → QuickBooks source is largely identical in production; the code is not enabled (no env, no connections). Production differs from main in scheduler, notifications, Paddle webhook and first-run files.
2. "Intuit sandbox acceptance BLOCKED_EXTERNAL" → historical real Sandbox acceptance PASS recorded 2026-10-25; the architecture-doc line is stale.
3. "UTM breakdown needs a paid tier not purchased" → the account is on a paid plan but UTM requires the separate Web Analytics Plus add-on (402 returned today). Referrer data is available.
4. "No production DB read attempted" → one read-only metadata and aggregate-count query was run via the Neon connector (migration state, counts only; no customer rows).
5. `.claude/active-state.json` remains stale (2026-10-24); not edited.

## 11. Revision 3 (Day 0 execution corrections)

### 11.1 Credential-exposure incident (Vercel env listing)
`CREDENTIAL_EXPOSURE_CONTAINMENT_UNVERIFIED`
- Cause: `filter_project_envs` returned 56 variables (54,515 chars); the harness saved the response to a local tool-result file. The tool is no longer used.
- Classification (names, types and targets only; no value printed or copied): 27 `sensitive` (the API returns no value), 19 `plain` (non-secret configuration such as feature flags, redirect/app URLs, `QUICKBOOKS_CLIENT_ID` and `PADDLE_PRICE_ID`, which are identifiers rather than secrets), 10 `encrypted` (Vercel-encrypted ciphertext, not decrypted). The 10 ciphertext entries are `NEXT_PUBLIC_APP_URL`, `QUICKBOOKS_*` (3), `BETA_REQUEST_NOTIFICATION_EMAIL`, `PUBLIC_BETA_ENABLED`, `PUBLIC_BETA_WORKSPACE_CAP`, `ALERT_FROM_EMAIL` and one Preview-target `DATABASE_URL`. No plaintext credential was found in the file.
- Containment done: the artifact was overwritten and deleted (`shred -u`). A scan of `/root/.claude`, `/home/user` and `/tmp` for distinctive fragments of every ciphertext value found only that file (and my own temporary needle file, also shredded). The session transcript stores only the tool's size-error message and the path, not the content.
- Not provable from here: copies retained by the connector, the model provider's request logs, or backups. That is why the status stays UNVERIFIED.
- Rotation: nothing in the file is a usable secret by itself. Vercel encrypted values cannot be read without Vercel's keys. No rotation is required on this evidence. A cautious optional step is to rotate the Preview `DATABASE_URL` credential; it needs the owner's Neon/Vercel access, is not urgent and is not requested.
- Nothing from the file was written to GitHub, this record, logs or chat.

### 11.2 Erasure tests and reconciled totals
- Dedicated database procedure from `.github/workflows/ci.yml` reproduced on the loopback instance: role `opsiq_schema_owner` (non-superuser, CREATEROLE), database `opsiq_erasure_test` owned by it, `GRANT opsiq_privacy_eraser … WITH ADMIN OPTION`, `OPSIQ_DB_TARGET=local npx prisma migrate deploy`, then `TEST_WITH_DB=true OPSIQ_DB_TARGET=local npx vitest run src/__tests__/privacy-erasure/qbo-erasure.db.test.ts`. The suite lives under `src/__tests__/`, not `src/tests/`. The safety gate was not touched.
- Isolation proof: connection reported `opsiq_erasure_test | 127.0.0.1 | 54329`, schema owner `rolsuper=false`; `DATABASE_URL` pointed only at that loopback instance and the other URL variables were unset.
- Result: **27 passed, 0 failed, 0 skipped.** The 27 are the full list previously skipped (revoke, provider 503, network failure, timeout, invalid_grant, hostile authorisation, drift, blockers, finance/cashflow amendments, least-privilege topology and others).
- Reconciliation, one union command on `opsiq_test` over seven path prefixes (131 unique files, 1909 passed, 0 failed, 27 skipped): services/quickbooks 262 + domain/quickbooks 116 + privacy-erasure/qbo* 24 (27 skipped: this suite's own gate, since this database is not the dedicated one) + billing 299 + agency 15 + owner-first-run 384 + owner-finance 809. Earlier figures: 286 = 262 + 24; 402 = 286 + 116 (both are subsets of the union, never added together); 1507 = 299 + 15 + 384 + 809 (the "417" was a count of describe suites, not files). `first-run-route-quickbooks-offered.test.ts` sits inside owner-first-run and is counted once. Non-overlapping total of distinct passing tests: 1909 + 27 = **1936 passed, 0 failed**. Not covered: the rest of the repository suite, lint, `tsc`, build.

### 11.3 Production migration compatibility
Four migrations are in the production database but not in the deployed release source: `20261117120000_add_search_console_metrics` (new table + unique/secondary index), `20261119120000_usage_event_quota_reservations` (two nullable columns, two indexes, one partial unique index on `reservation_id` where `reservation_entry='release'`), `20261119130000_subscription_last_event_id` (nullable column) and `20261119140000_subscription_stripe_subscription_created_at` (nullable column). Applied in production 2026-11-18 04:36 and 2026-11-22 14:43; the release was deployed 2026-12-03, so it has run on this combination since.
- Structure: all additive; no NOT NULL without default, no drops, no renames. The partial unique index constrains only rows that carry `reservation_entry='release'`, which the release code never writes. `search_console_metrics` grants: `opsiq_app` SELECT/INSERT/UPDATE/DELETE, `opsiq_gsc_ingestion` SELECT/INSERT/UPDATE, `opsiq_privacy_eraser` SELECT (read from production catalog). The release code never touches the table.
- Reproduction: release commit `79aa8439` in an isolated worktree with its own generated Prisma client, run against a database holding all 193 migrations: billing, capability-quota and owner-first-run suites, 42 files, 655 passed, 0 failed.
- Static: no raw SQL on `usage_events` or `subscriptions` in the release source.
- Production rows using the new columns: reserved usage rows 0, subscriptions with new columns 0 (aggregate counts only; not proof about history).
- Finding: **backward compatibility of the release code with the current schema is supported by structure, a reproduced test run and a production runtime period; it is not proven for paths the tests do not cover.** The reverse risk (main code on an older schema) does not apply to production while it runs the release. Production schema, permissions and deployment were not changed.

### 11.4 Existing agents and R48 minimum mode
- Primary `trig_01NBUC2…` ("Autonomous Growth Run v2", daily 09:00 IST, enabled, last run succeeded 2026-12-05 03:36Z) and watchdog `trig_01MGKkX…` (daily, read-only, last run succeeded 04:47Z) are in an owner-authorised **R48 MINIMUM MODE (2026-12-04)**: prospect research (L2), content creation (L4) and distribution-route work (L5) are suspended, with a product-development freeze and the first-touch pause. These agents are therefore not optimising for content volume now; they do mailbox/Metricool/Neon monitoring and passive editorial-reply tracking (Business Spotlight thread open; GrowthFolks declined 2026-12-03). The older "OpsIQ acquisition run" `trig_016a…` is disabled. Other enabled routines are FirstTry mailbox monitors and an unrelated morning briefing.
- Conflict: R48 (12-04) says do not send anything not already authorised; the V6.2 directive (12-05) tells this session to publish truthful discovery invitations. I did not edit, create or fire any trigger and changed no gate. The invitations below were published from this session under the V6.2 directive. **Owner decision needed: confirm that R48 should yield to V6.2 for discovery posts** (see §11.8). Drafts, scheduled posts, impressions and researched businesses are not counted as conversations.

### 11.5 Invitations (execution state)
| Item | State |
|---|---|
| LinkedIn org post "recurring management task" discovery questions, founder-disclosed, no QuickBooks claim, no savings claim, no confidential data requested, UTM-tagged diagnostic link | **PUBLISHED_VERIFIED** (Metricool provider status Published on read-back 2026-12-05 ~16:30 IST; scheduled 16:00 IST; urn:li:share:7534927317492715520; Metricool uuid 6130359169432898040) |
| Facebook page version of the same post | **PUBLISHED_VERIFIED** (provider status Published on read-back ~16:30 IST; scheduled 16:15 IST; post id 1260875377119282_122137482231476881; uuid -5194489999048751149) |
| Earlier posts (rate card 12-07 LinkedIn, capacity 12-08 Facebook) | SCHEDULED, corrected copy (§4) |
Published: both discovery posts confirmed by provider read-back (exact publication timestamps not exposed by the API; bounded by schedule and read-back time). Reach: analytics rows empty at ~30 min (not yet reported; no figure claimed). Reviews at ~24h (12-06 16:00 IST), ~72h (12-08) and Day 7 (12-12) via existing mechanisms; no reposts. Comments, impressions and clicks are not counted as qualified conversations without evidence. No cold outreach, new domain, list or subscription.
Genuine external responses: **0**. Qualified evaluation interest: 0.

### 11.6 Channel investigation results
| Channel | Result |
|---|---|
| LinkedIn (Metricool post analytics, 2026-09-25→12-05) | 20 posts listed. Reported impressions sum about 205 (19 posts report a value; 12-03 post not yet reported); 11 clicks across 5 posts; 1 reaction; 7 posts show 1 comment, comment authors not verified (may be the page itself). 0 evaluation conversations |
| Google Search Console (ingestion table, production aggregate) | 64 rows, 2026-10-27→12-02, **0 clicks, 85 impressions**, last fetch 2026-12-05 07:18Z. Ingestion is running |
| Instagram | brand connected (`opsiq.solutions`); post-level analytics not retrieved this session; no evidence of publication; unverified |
| Product Hunt | 1 referral visitor from producthunt.com; listing state not retrievable (Product Hunt not reachable from the container; no connector) |
| Directories | StartupStash: confirmation email of 2026-11-20 from hello@startupstash.com (inbox, unclicked; the link points to the same domain). Request origin matches the earlier pipeline step but is not proven; the token is 15 days old and may have expired; `startupstash.com` is blocked in this container so the destination could not be fetched. Free listing review "can take a few weeks". Other directory statuses: route ledger lives in the Content Desk store (not read here) |
| Editorial pitches | Business Spotlight thread 1a23b52890c9ec88 open, no reply; GrowthFolks declined; ThingsOfBusiness, Scale Saathi, Upbase pitches sent earlier, 3 bounce notices in the mailbox; no acceptance anywhere |
| Vercel Web Analytics | referrers only; UTM add-on not purchased |
| Blockers | Metricool free-plan post limit; no UTM breakdown; Product Hunt/StartupStash not reachable from container |

### 11.7 Pull requests (state at 2026-12-05, all draft, none merged)
| PR | State vs main | Outstanding |
|---|---|---|
| #636 Intuit evidence, QuickBooks privacy/terms/support | head `dbf1f6b8`, **conflicts** with main (`dirty`), 11 files | owner legal review of text; rebase; its own pack lists open items (backup service, Neon history window, erasure role in production, processor agreement); QuickBooks not enabled in production |
| #638 scheduler cadence `*/15` | `behind`, checks green (6 success), 5 files | owner authorisation of cadence; index follow-up noted in the PR; not needed for any demo |
| #720 Paddle readiness record | `behind`, checks green, 5 docs | held by release hold; sandbox lifecycle and live approval gaps G1–G4 |
| #723 agency feedback link and example-vs-edited events | head `fcd0845e`, **conflicts** (`dirty`), 8 files | rebase onto main, release hold; its events are readable only through Vercel analytics which cannot give per-event breakdowns here |
No duplicate implementations or documents were created.

### 11.8 Provider readiness and owner-only items
Paddle live: UNVERIFIED (no verification.read credential, host unreachable). A `verification.read` key would show status only; it cannot complete identity verification. Intuit production: UNVERIFIED; QuickBooks absent from production configuration. Owner-only list (shortest):
1. Intuit portal attestations and submission (needs login).
2. Paddle identity verification and a written eligibility answer; optionally a read-only key via the credential form.
3. Contracting identity, jurisdiction, tax; decide whether to pay for legal review.
4. Decide pricing (default withheld).
5. Confirm R48 yields to V6.2 for discovery posts (one word: yes/no).
6. Tap the StartupStash link if still valid (the sender and destination match; otherwise re-request the listing).
Do not infer from empty production tables (`beta_requests`, `users` since 11-20, `qbo_connections`, `plans` all zero) that none ever existed: only the 11-20-onward window and current rows were queried; earlier data was documented as owner test data.

### 11.9 Recurring automation
Not complete. Sync-to-stale-flag only; daily cadence; email `sent` not `delivered`.

## 12. Revision 4 (2026-12-05, after provider-verified publication)

### 12.1 Correction
My report at 4c6b295 listed "Product corrections: none needed". That was wrong. The example-versus-genuine diagnostic completion defect (PR #723) is outstanding; see 12.5.

### 12.2 Customer discovery (first response check at about 17:15 UTC on 2026-12-05, 22:45 IST)
Correction: rev 4 first said this was about 75 minutes after publication. Execution evidence (the shell clock at the preceding PR-state call, 17:14:40 UTC, and the 16:00/16:15 IST schedule) shows it was roughly 6 hours 45 minutes after publication. The conclusions below are unchanged.
Mailbox contact.us@: 0 genuine responses (5 threads in 2 days: Atlassian legal notices, a Google Workspace payment receipt, 2 newsletters). Resend inbound: none. Production beta_requests and users since 2026-12-05: 0. Metricool analytics for both posts: no rows yet. Comments and direct messages on LinkedIn and Facebook are not readable through the available Metricool tools; the native inboxes need a person to read them (limitation, not an assumption of silence). Genuine discovery conversations 0; qualified problems 0; agreed evaluations 0.

### 12.3 QuickBooks production readiness (PR #636), live read-only re-check
- Production holds no rows in any `qbo_*` table (0 connections). The erasure migration is applied and the erasure role exists; no dedicated operator logins exist. History retention and repository visibility are unchanged from the earlier pack. Zero current rows does not establish that Intuit data never existed (see 13.1).
- R2 backup: one run ever (workflow_dispatch 2026-11-17), FAILED at the preflight because all eight required secrets were empty. Restore rehearsal: 0 runs. Blocker is provisioning, not code. (Resolves the earlier UNKNOWN rows for role, migration, retention and backup state.)
- Branch state: #636 carries 13 commits and a 141-file three-dot diff (squash-merged copies of main work); a plain merge gives 10 conflicts. Only 3 commits are its own. Replayed onto current main (11 files, later 12): the support page, privacy deletion line and footer now use the shared contact constant, because main's canonical-contact test forbids support@opsiq.solutions (the unmodified PR would have failed CI). Verification: vitest non-DB, 37 files, 757/757 pass; tsc exit 0; eslint exit 0. Not pushed (branch outside the session branch; awaiting authorisation). A second local commit adds the answer sheet, also copied here as INTUIT_ASSESSMENT_ANSWER_SHEET.md. No attestation made; nothing submitted or enabled.

### 12.4 Payment readiness (PR #720), sandbox database re-read
New evidence after the #720 record: the Paddle sandbox database shows a renewal on 2026-11-22 (transaction.completed and subscription.updated, both processed; subscription still active, not cancelling). Webhook ledger is now: subscription.created, subscription.activated, transaction.completed x2, subscription.updated. Lifecycle acceptance is still INCOMPLETE: no cancellation, past_due, failed renewal, payment-method update or recovery has been observed against real Paddle. Completing those needs the Paddle sandbox dashboard or API, which the environment network policy blocks and for which no credential exists here (BLOCKED, precisely). No live payment or price change. #720 itself still describes only three events and should be refreshed when it is next pushed.

### 12.5 Public customer experience (PR #723)
Merge with main had 3 conflicts (agency-events.ts, AgencyDiagnosticClient.tsx, commercial-public-acquisition.test.tsx), a semantic collision between main's result-page invitation and #723's example/edited split plus feedback link. Resolved by keeping both: five event names, header/lower/result CTA locations, invitation and feedback link both rendered. Local commit 6e99e1ff1. Verification: vitest non-DB (agency, commercial-public-acquisition), 3 files, 28/28 pass; tsc exit 0; eslint exit 0. Not pushed. Narrow acceptance decision for the owner: accept #723 as the fix that lets the funnel distinguish an untouched example result from an edited one (edited is not proof of genuine data) and adds an optional feedback email link. Release hold preserved; nothing deployed.

### 12.6 Test-environment note
The shell inherits a non-loopback DATABASE_URL and TEST_WITH_DB. The test guard correctly refused. Non-DB suites were run with those variables unset. The guard was not weakened and no database was touched by tests.

### 12.7 StartupStash
One confirmation email, 2026-11-20, one-click link. Validity cannot be established (host blocked, 15 days old). Kept as an optional owner tap (checklist item 7).

### 12.8 Account-holder checklist
Rewritten (revision 3): seven items, each with action, destination, reason, and what it unlocks.

## 13. Revision 5 (2026-12-05, after the authorisation of the PR pushes)

### 13.1 Corrections accepted from review
- Zero current `qbo_*` rows does not prove historical absence of Intuit data: a 6-hour point-in-time window is all that can be inspected; provider logs, error-monitoring events, operator exports and earlier backups were not inventoried. The only non-primary database branch (created 2026-09-01) has no `qbo_*` tables (schema predates QuickBooks) but is a copy of production owner data as of that date; it is a privacy-deletion inventory item, not touched.
- No AI provider key does not prove no external transfers; the processor data-flow inventory for Intuit-derived content is not done.
- An installed erasure schema is not an operational erasure service (13.4).
- The answer sheet is rewritten as preparation only, "submission readiness: NOT READY", with negative and unresolved answers stated. It now lives only in PR #636 (the earlier copy in this directory is removed; commit history is not rewritten).

### 13.2 Pull requests: pushed, remote verified (no force, original heads preserved)
| PR | Original head | Pushed head | How | Result |
|---|---|---|---|---|
| #636 | dbf1f6b8d (preserved locally as `orig/pr636-dbf1f6b8d`, and remains the first parent) | 6bd1ffa9e | Merge commit with the original head as first parent and current main 934ed3e93 as second; tree = the tested reconciled tree (fast-forward). Later: docs-only answer-sheet commit, then a legal-copy fix | 12 files, +396/-4 (was a 141-file diff and mergeable=false); mergeable=true; draft |
| #723 | fcd0845e4 (preserved as `orig/pr723-fcd0845e4`) | 6e99e1ff1 | Merge of main into the branch (fast-forward) | 7 files, +179/-22; mergeable=true; draft |
| #720 | 777c30d5e | 4e628df23 | One docs commit (see 13.5) | draft; behind main |
Pre-push inspection: no conflict markers, no credential patterns, the only email address added is the authorised mailbox, the code tree pushed is the tested tree. Tests (non-DB; the DB variables were unset; guard unmodified): #636 37 files 757/757, later 30 files 649/649 for the legal-copy change; #723 3 files 28/28; `tsc` and `eslint` exit 0. CI at the pushed heads: lightweight checks success, DB verification skipped (by its classifier), `build-and-test (20.x)` in progress at the last read; this record is not updated to green until it completes.
New defect found and fixed during inspection: the #636 privacy text said deletion is run by "two members of our team"; no second operator exists and the service is not operational. The sentence now says the process is intended, requires separate request and approval, is not self-service, not instant and not yet in operation. It was never on main.

### 13.3 Backup and recovery
- Retention is kept at the current 6 hours. It is not to be changed until an independent encrypted backup, an integrity check, an isolated restore rehearsal and verification that a restored copy cannot invalidate a completed erasure all succeed. The existing design already has the anti-resurrection reconciliation for the last item. No production retention change was made.
- Why the eight backup values were unavailable (metadata only, no value read): the failed 2026-11-17 run resolved all eight as empty at the preflight step, both the four variables and the four secrets, in the `backup-write` environment. A repository-level value would also have resolved inside that environment job, so none existed at either level on that date. This shows only that nothing was available to that workflow on that date. It does not establish the current configuration, nor whether values were ever set elsewhere (for example under a different environment); whether anything has been set since cannot be read here (the secrets, variables and environments endpoints are refused by the access proxy). Re-dispatching would run a real production backup if the values now exist, which is not authorised, so it was not done.
- Minimum R2 requirements, from Cloudflare's published documentation: a Cloudflare account, an R2 subscription added through a dashboard checkout that needs a payment method on file even for the free allowance, a private bucket, a bucket-scoped read/write token, plus the repository's own requirements (two age public recipients, a separate manifest signing key, a backup database role). Free allowance: 10 GB-month storage, 1 million write operations and 10 million read operations per month, free egress. The production database is 34 MB, so 35 daily encrypted copies are far inside it: expected cost is $0, but there is no hard spending cap and the account holder must authorise adding a payment method. Permitted route: the owner provisions in two dashboards; I run and verify afterwards. I have purchased nothing and provisioned nothing.
- Structural conflict to resolve before QuickBooks is enabled: by design, whole-database backup is blocked while any `qbo_*` row exists. After the first connection no independent backup would run at all, and recovery would rest on the 6-hour window alone.
- Reconciling the existing deletion contract with Intuit: the design already models the Neon history window as time-bounded (it expires on its own; no restore or branch from a pre-erasure point during it) and completes global erasure only by later attestation; "0 seconds" is an owner target, not a structural requirement, and the Intuit wording I could retrieve this pass does not prescribe it (the live requirements page renders client-side and could not be read; the earlier recorded definition is unconfirmed). Resulting contract: database-complete first; globally complete after 6 hours plus attestation of the other domains; the privacy text must state that lag; the design's enablement gate, which still says 0 seconds, needs a one-line amendment by the owner before enablement. Not edited here.

### 13.4 Erasure operations (dual control)
Existing requirements (QBO_ERASURE_DESIGN.md): at least two named operator logins as members of the NOLOGIN erasure role, created by SQL not the console; approval by a person different from the requester; the operator connection string never in the hosting environment and used only from an operator machine; separate explicit owner authorisation per request. Current state: the role exists but its only member is the schema owner; no operator login exists. How it can be met with actual staffing: it cannot be met by one person without defeating the control. The owner needs a second genuinely independent human (an adviser or counsel is acceptable) with their own login, or QuickBooks stays disabled. I have not created, and will not create, any substitute operator. No erasure is needed until a first QuickBooks connection exists, so this is an enablement blocker, not a current exposure. Production QuickBooks stays disabled.

### 13.5 Payment readiness
The existing #720 record is updated (no new document): sandbox renewal on 2026-11-22 (second `transaction.completed` and `subscription.updated`; period rolled 2026-10-22 to 2026-11-22; next period end 2026-12-22; not cancelling) from database rows only. Cancellation, failed payment, payment-method update and recovery remain UNVERIFIED. The record also states that a read-only verification credential is not seller identity approval. No live payment, price or activation change. A second renewal is due about 2026-12-22 and can be read from the same database at that time.

### 13.6 Customer discovery
- Readable mechanisms found: Metricool per-post counters (impressions, reach, reactions, comments count, link clicks) and the mailbox. Not readable by any tool I hold: comment text, direct messages, the Metricool inbox. LinkedIn and Facebook notification emails have never reached `contact.us@` (only Metricool mail). Silence is therefore not assumed; checklist item 1 is a two-minute native-inbox check.
- Metricool analytics sync lags a day: the 5 December posts have no rows yet. Baseline from earlier posts: LinkedIn 1 to 48 impressions per post, Facebook reach 0 to 4 per post, no comments or link clicks. This points to a distribution limitation (very small audience), not rejection of the proposition; no inference about demand is drawn.
- Mailbox and Resend, re-checked at about 18:05 UTC: no genuine response. The only new item is an internal self-test from the release-day verification. Genuine conversations 0, qualified problems 0, agreed evaluations 0.
- A Metricool notice (October) said the free LinkedIn connection promotion would end; the 5 December post nonetheless published, so the connection works today. Not purchased.

### 13.7 Public-repository review
New documents contain no credentials, provider responses or customer data. The answer sheet states statuses without listing secret names, advisory counts or role-grant specifics. Earlier commits (including rev 4) remain in history unchanged; they hold no secret values and no history was rewritten. Repository visibility unchanged.

## 14. Revision 6 (2026-12-05): Intuit eligibility, backup architecture, live-site finding

### 14.1 Intuit eligibility (published sources read 2026-12-05; the founder's contracting jurisdiction is not recorded anywhere in the repository and is not assumed)
| Question | Evidence | Status |
|---|---|---|
| Terms version | Developer Terms of Service updated 12 Nov 2026: apply immediately to new developers, fully enforceable for current developers on 12 Dec 2026. Earlier extracts (14 Oct 2025 version, where the processor clause was cited as 12.2 in a 2 Nov 2026 support thread) are superseded; the equivalent clause in the 2026 text is 8.2(d). Section 12 of the 2026 text is indemnification | SOURCE (Intuit); earlier extracts not relied on |
| Eligibility under the Terms | s.4.1: the platform "is offered only in the Supported Territories"; Intuit may refuse enrollment and may suspend or terminate an account if the Developer Account Country (billing address country) or place of residence or establishment is outside them. s.17: Supported Territories are Australia, Canada (excluding Quebec), the United Kingdom and the United States, "together with any other jurisdiction in which Intuit makes the Intuit Developer Platform available from time to time". The contracting-party table has a "United States and ROW" row. Whether a given other country is currently available is not stated in the Terms | SOURCE (Intuit, primary). Replaces reliance on community answers, which are not treated as settling eligibility. Written confirmation still required for any jurisdiction outside the four |
| Fees under the Terms | s.5.1: Intuit may charge subscription, API-usage, data-access or revenue-share fees, changeable on 30 days' notice; Program Guides set fees. $0 at Builder per the FAQ | SOURCE |
| App Partner Program | Official FAQ (updated 2026-10-02): available to partners in the US, UK, Australia and Canada (excluding Quebec); location is the company address on the developer workspace. All apps are auto-enrolled at the Builder tier: no program fee, 500,000 CorePlus (data-out, including reports) calls per month, calls above that blocked. Platform service fees apply to all partners with production apps, listed or not | SOURCE (Intuit) |
| Production API access | Required for any app connected to a live QuickBooks company, listed or unlisted: the app assessment questionnaire, self-attested, then approval. Intuit support answers dated 2026-07-23 (UAE), 2026-10-08 (Israel), 2026-10-22 (Quebec) and 2026-11-12 (Spain) say production keys are not limited to the four Program regions. One answer dated 2026-08-25 (India) says the opposite and that a company in a supported country is needed | CONFLICTING community-support answers; no primary statement. Written confirmation required |
| Marketplace listing | Per the Israel answer, listing and the paid tiers (Silver, Gold, Platinum) need a company address in the US, UK, Australia or Canada (excluding Quebec) | SOURCE (support answer) |
| Fees for an unlisted commercial app at Builder | $0 program fee; no charge within the 500,000 CorePlus allowance. OpsIQ reads four reports per sync, far below it | SOURCE; no other fee found |
| Backup and recovery | No explicit backup or recovery requirement found in the published platform or security pages. They do state that an app "cannot export, save, or store QuickBooks data for any purpose other than the functional use of your app" and must not give third parties access to a customer's QuickBooks data. Whether encrypted operational backups and hosting providers fall within those clauses is not stated | UNVERIFIED; support question |
| Processor requirements | Processors are permitted with written agreements, not prohibited: Terms s.8.2(d) requires binding any processor receiving User Data to written data-protection obligations at least as restrictive as the Terms and enforcing them, and s.8.2(h) makes a processor's act or omission the developer's own. User Data is defined to include derived, aggregated or transformed data held by any processor. Also: no AI/ML training on User Data (s.3.1(e)); secure deletion on request or within 30 days of disconnect, including by third parties (s.8.2(f), subject to legally required record-keeping); GDPR transfer mechanism (s.8.5); the security-page clauses; annual security review | SOURCE; OpsIQ has not yet inventoried processors or concluded written agreements for Intuit-derived content |
Not established: whether the account holder's actual jurisdiction is eligible. Two decisions precede it: the jurisdiction and entity type used for the workspace address (checklist item 1), and truthful entry of that address. No company is to be created and no location misstated. No provider channel I can reach is authorised (the support ticket system needs the developer login), so the enquiry below is for the account holder to submit.

Support enquiry (draft; fill the bracket from the workspace address; no other personal detail needed):
"Our developer workspace address is in [jurisdiction]. We are building an external, commercial, unlisted app that reads four QuickBooks Online reports (read-only, accounting scope) and are not seeking Marketplace listing or a paid tier. 1) Can a workspace with this address complete the app assessment questionnaire and receive production keys at the Builder tier? Please confirm in writing that App Partner Program regions limit only paid tiers and listing, not production keys. 2) Please confirm the fees: our understanding is $0 at Builder within 500,000 CorePlus calls per month; are there any other fees, including for annual security review? 3) Our app would store imported report data and derived analyses in a managed PostgreSQL database. We are proposing encrypted operational backups of that database; they are not currently operational. Would encrypted backups be consistent with the requirement not to store QuickBooks data other than for functional use of the app, given the 30-day deletion requirement in the November 2026 Terms (s.8.2(f))? What retention and deletion timing do you accept for backups and database point-in-time history after a customer disconnects or asks for deletion? 4) Our hosting, database and error-monitoring providers would process this data on our behalf under written agreements (Terms s.8.2(d)). Please confirm that this arrangement is acceptable for production keys and say what documentation of those agreements you need. Category: production keys / app assessment."

### 14.2 Backup architecture conflict (no change made; gate, retention and the zero-history gate are untouched)
Established contradiction: the design (QBO_ERASURE_DESIGN.md) sets a 0-second history target and prohibits whole-database backup while QuickBooks is enabled, because Intuit-derived values also sit in `audit_events.payload`, snapshots, diagnoses, decisions and budgets, so a `qbo_*`-only exclusion is insufficient. Together these leave no recovery of any kind after the first connection. The owner has since retained the 6-hour window, which is the only recovery left.
| Alternative | Supported by existing architecture? | Non-Intuit owner data | Derived records and decisions | Erasure compliance | Recovery completeness |
|---|---|---|---|---|---|
| A. Option B as designed: gate on, no backup, Neon 6 h window | Yes, as implemented | Recoverable for 6 h only | Same | Strong: restore must re-run erasure; window expires | Complete for 6 h; nothing beyond; loss older than 6 h is unrecoverable |
| B. Allow whole-database R2 backups with QuickBooks data, with purge and ledger | Partly: ledger-gated R2 domain verdict, anti-resurrection reconcile and 7-day bucket lock decision exist; a purge-by-set for R2 does not (only for GitHub artifacts), and the gate would have to be changed | Recoverable | Recoverable | Weaker: every erasure needs a complete purge and fresh backup; 7-day lock leaves a window; needs Intuit's view on storage | Complete |
| C. Back up non-Intuit data only | No: needs a new table and field classification | Recoverable | Mixed rows lost or contaminated | Strong | Incomplete by design |
| D. Crypto-erasure | Evaluated and rejected for V1; revisit only if retention cannot be bounded; Intuit has not confirmed ciphertext counts as deleted | Recoverable | Plaintext derived values remain | Unproven | Complete |
| E. Keep QuickBooks disabled | Yes | The existing whole-database backup architecture is permitted to operate once R2 is provisioned. It has never succeeded and no restore has been rehearsed, so recovery is not established | Same | No Intuit data exists | NOT established: independent backup and restore acceptance remain outstanding general business-continuity requirements, with or without QuickBooks |
Assessment: only A and E exist without new engineering. E is the only option that leaves the existing backup architecture able to run without a conflict with deletion, and the manual route does not need QuickBooks. It does not itself provide recovery: that needs provisioning, a successful backup and a restore rehearsal, none of which has happened. B needs an owner decision, a gate change and Intuit's written view first, and the 35-day retention decision would now also need reconciling with the 30-day deletion term (s.8.2(f)). The 6-hour Neon window is retained; no gate, retention or purchase changes; no speculative architecture.

### 14.3 R2 provisioning and erasure (retained, no action taken)
No subscription, payment method, credential or backup dispatch. Free usage does not guarantee zero expenditure (no hard cap). The one non-primary production database branch (2026-09-01, owner data, no `qbo_*` tables) is recorded in the general privacy inventory; not deleted. Genuine dual control is unchanged: no operator logins, no substitutes. QuickBooks stays disabled.

### 14.4 Live-site footer (CORRECTED in section 15)
Superseded. `support@opsiq.solutions` is an owner-confirmed existing mailbox for support, not an invalid address; the earlier finding relied on an outdated test on main. See section 15.1.

### 14.5 Pull requests
CI read-back at about 18:20 UTC: #720 (head 4e628df23) all checks success; #636 (6bd1ffa9e) and #723 (6e99e1ff1) lightweight checks success, `build-and-test (20.x)` in progress (started 18:09 and 18:06 UTC). Final conclusions not yet recorded.

## 15. Revision 7 (2026-12-05): contact routing, support-mailbox evidence, Intuit terms, CI

### 15.1 Contact routing (correction)
Owner-approved responsibilities: `support@opsiq.solutions` is a separate existing mailbox for support (and, per open owner decision in PR #741, privacy requests and security reports); `contact.us@opsiq.solutions` is for commercial enquiries and the discovery invitations. Main's `src/lib/contact.ts` and its test (single mailbox) are outdated; PR #741 (head 987adf1e0, open, not draft, behind main, written elsewhere, not pushed to by me) establishes the purpose split. The production footer is unchanged and correct in using support@; nothing was changed or released.
Reconciliation by trial merge (no push): #723 (head 6e99e1ff1) merges cleanly with #741; its feedback link is a commercial/discovery conversation and stays on `CONTACT_EMAIL`. #636 (head 6bd1ffa9e) conflicts only in `PublicSiteFooter.tsx` (its Support link goes to `/support`, #741's goes to the support mailbox). Once #741 lands, #636 needs: the footer Support link resolved to one target, `/support` page and the QBO deletion line in `/privacy` switched from `CONTACT_EMAIL` to `SUPPORT_EMAIL`, and `support-and-qbo-legal-copy.test.tsx` updated to match. Held until #741 merges, to avoid a PR that depends on an unmerged PR and a fix-on-fix commit.

### 15.2 Support mailbox evidence (read-only, via the owner-created connection; metadata only)
- Incoming delivery: PROVEN. The 2026-12-03 controlled test (10:27Z, contact.us@ to support@) arrived in the inbox; the mailbox received about 45 other messages from 2026-09-18 to 2026-12-04, including a Google sign-in code on 12-03.
- Response capability: PROVEN ONCE. The 12-03 10:57Z reply from support@ via the connection delivered to contact.us@. Not repeated.
- Monitoring: NOT PROVEN, and the evidence points the other way. Nearly every message since 11-20 is still marked unread, including inbox items; no human reply to any external sender exists.
- Genuine interest: NONE. Every external message since 11-20 is unsolicited vendor promotion (directory and launch-board listing offers, upvote or traffic sellers, influencer and video sponsorship offers, SEO and security-scan cold outreach). No prospect enquiry, no reply to the 12-05 posts, no customer message. A second, cheaper route to detect genuine interest therefore exists (this mailbox) but contains none yet. Routing of replies to the posts is unverified.
- Implication: the footer's support address has a working inbox but no demonstrated reader. Support-mailbox monitoring is an account-holder item (checklist item 4).

### 15.3 Intuit
Terms version, eligibility, fees, processor and deletion findings are folded into section 14.1 above (corrected). Net: the 12 Nov 2026 Terms apply; eligibility is by Developer Account Country (billing address) within the Supported Territories or another jurisdiction Intuit has made available, and is not settled by community answers; processors are permitted with written agreements; secure deletion within 30 days of disconnect applies to User Data including derived data. No attestation made; production QuickBooks stays blocked pending jurisdiction, provider written confirmation, recovery, erasure, processor agreements and operational readiness. Sandbox acceptance and the integration are preserved; the manual validation route continues independently.

### 15.4 Pull requests and CI
At about 18:50 UTC: #720 run 47551827533 (4e628df23) success; #636 run 47551977874 (6bd1ffa9e) and #723 run 47551700763 (6e99e1ff1) still in progress in `build-and-test (20.x)`; actionlint and risk classification success; DB verification skipped. Final conclusions not yet available; none redispatched.

### 15.5 Paddle seller eligibility (published Paddle pages read 2026-12-05; research only, nothing activated, no price approved)
| Question | Evidence | Status |
|---|---|---|
| Seller country | Paddle help: works with software businesses anywhere except 28 listed unsupported countries and regions (for example Russia, Iran, Cuba, Syria, North Korea, Venezuela); list subject to change | SOURCE (Paddle). Your country is item 1 of the checklist |
| Individuals and sole traders | Account verification has three phases: domain review, business verification (not required for individuals or sole traders), identity verification, done by the individual (government ID and proof of address via Sumsub, sometimes a liveness video). Estimated manual review 5-7 business days domain, 1-3 identity | SOURCE (Paddle help; the individual-identity wording is quoted from secondary summaries of it) |
| Domain review | Live HTTPS site; product description; pricing page (screenshot acceptable); features; Terms, Refund and Privacy policies reachable by navigation; company name or sole-proprietor brand in the Terms, legal name preferred; each checkout domain approved separately; Sandbox needs no approval | SOURCE (Paddle help). Entity name in OpsIQ Terms is therefore a precondition (checklist item 1) |
| Required Terms wording | Sellers must state that Paddle.com is the Merchant of Record and handles customer service and returns (seller handbook) | SOURCE; not verified present in OpsIQ Terms |
| What may be sold | Software (B2B SaaS, consumer software, games). Prohibited includes pure consulting or advisory services unrelated to a software offering, coaching, and automated decision-making or categorisation of people. Paddle states it exercises judgment and may ask more | SOURCE. Risk: Paddle must be used only for the software subscription. Any hands-on consulting or manual-route service the founder delivers is a human service and cannot be sold through Paddle. OpsIQ does not categorise people |
| Fees | 5% plus 50 cents per checkout transaction, no standard monthly fee | SOURCE (Paddle official, confirmed by the owner in revision 8) |
Unresolved owner-only: country and contracting identity; identity verification; domain approval after the Terms name the seller; Paddle's own written confirmation is no longer needed for the "individual may sell" question, which Paddle's published rules answer, but is still advisable for the consulting-versus-software boundary. Live activation and pricing remain not approved.

## 16. Revision 8 (2026-12-05): approved routing, scheduled monitoring proof, Intuit reconciliation, Paddle product assessment, CI

### 16.1 Contact routing (owner-approved)
`contact.us@opsiq.solutions`: commercial enquiries and customer discovery. `support@opsiq.solutions`: customer support, privacy requests and security reports. Private GitHub vulnerability reporting retained. #741 stays unmerged under the release hold. The reconciliation requirements for #636 (footer Support target, `/support` and QBO deletion line to `SUPPORT_EMAIL`, legal-copy test) and #723 (clean merge; feedback link stays on `CONTACT_EMAIL`) are preserved and wait for #741.

### 16.2 Support-mailbox monitoring: already in place and proven by scheduled runs (no routine amended)
Revision 7 said nobody monitors `support@`; that conclusion was about a human reader and is corrected. The primary routine (`trig_01NBUC21ofxWcK7D2oATU1JS`, daily 09:00 IST, prompt last updated 2026-12-04T20:06:11Z) already carries the read-only support@ scan (R48 amendment A and minimum-mode M2b: Composio account alias `support-opsiq`, `GMAIL_FETCH_EMAILS` with `include_spam_trash`, paged to completion, checkpoint, de-duplication by provider message id, classes including PRIVACY_REQUEST and SECURITY_REPORT, a HIGH owner-action item per restricted message, push only for exceptions, no send, reply, label, delete or connection change). The watchdog (`trig_01MGKkXDib2aU5CYLR8GDeXn`, prompt last updated 2026-12-04T20:06:53Z) already verifies that coverage (W3 MAILBOX_COVERAGE). Both have the Composio connector attached.
Scheduled-run proof read from the Content Desk: `support-scan-20261204T033700Z-k7q2m9` and `support-scan-20261205T033631Z-1349322504`, each `SUPPORT_MAILBOX_ACCESS=VERIFIED`; the second `SPAM_SCAN_support=COMPLETE`; checkpoint `channels/support-scan-checkpoint` v3, `scans_completed=2`, `last_successful_scan_utc=2026-12-05T03:37:06Z`, updated 03:38:33Z; watchdog `watch-2026-12-05` recorded the coverage (noting the checkpoint timestamp's issuance was not independently verified). So scheduled monitoring of support@ is PROVEN for two scheduled runs. Continuous monitoring is not claimed: it is a daily scan; next run 2026-12-06 03:36Z. No amendment was necessary, so none was made and no prompt backup was needed; the two `updated_at` values above identify the live versions for drift detection. The scans classified every external message as solicitation or system: no genuine enquiry, privacy request or security report exists in either mailbox.
Observed side issue (not changed): the 12-05 watchdog recorded OPERATIONAL_HEALTH FAILED_VALIDATION; its codes were not read here.

### 16.3 Intuit: reconciliation items before any future enablement (production stays blocked; nothing implemented, no gate weakened)
Applicable terms: the OpsIQ developer account already exists (sandbox accepted 2026-10-25), so it is a current developer: the 14 Oct 2025 terms apply until 12 Dec 2026 and the 12 Nov 2026 terms are fully enforceable from that date (immediately for a new developer). Both texts were obtained; the processor requirement (written agreement, enforced) is in both.
1. Disconnect lifecycle: the existing design revokes at Intuit and deletes token ciphertext but retains imported QuickBooks financial history. The 2026 terms (s.8.2(f)) require secure deletion on user request or within 30 days of disconnect, subject to legally required record-keeping. The lifecycle must be reconciled (deletion on disconnect or request, or a documented lawful basis) before enablement.
2. Backups: any future backup that contains Intuit User Data, including derived data, must meet the same deletion deadline. The existing R2 design (7-day lock, 35-day retention) backs up data that excludes Intuit data (the gate fails closed when any `qbo_*` row exists), so its retention is not an automatic breach and is not classified as one. Option B in section 14.2 (backups containing Intuit data) is the only place the 30-day term constrains retention.

### 16.4 Paddle product-specific eligibility (assessment from the actual source; Paddle decides; no live activation, no price approval)
Paddle's prohibited categories read in full (AUP, last updated 13 April 2026). OpsIQ functionality as built (SOURCE_VERIFIED from the repository, not Paddle's judgement):
| Paddle restriction | What OpsIQ actually does | Assessment |
|---|---|---|
| Trading and financial services/advice: regulated financial products, investment or financial advice including trading signals, credit advice | Operational decision-support for a business owner. Includes cash-flow, finance and budget diagnostics, a ranking of action kinds (preserve cash, reduce debt, hiring and so on) and a risk-adjusted score. Terms state it is not financial, legal, accounting or tax advice. It offers no regulated product, trading signal or investment recommendation | Not clearly prohibited, but Paddle may read cash and debt prioritisation as financial advice. UNRESOLVED; Paddle's judgement. The product description must state all of it |
| Content generation: automated decision-making or categorization of people | Business-level human-execution factors (owner bottlenecking, key-person dependency, follow-through, communication, resistance to change) used to adjust recommendations. No scoring of named individuals was found in the factor model; no diagnosis of any person | Probably outside the category but not certain; it must be disclosed, not hidden. UNRESOLVED |
| Advertising and marketing: automated social media marketing, mass marketing | A marketing module records campaigns, spend, leads and conversions and produces recommendations. No code that posts, sends or automates marketing was found (only internal fetches). OpsIQ's own growth routines are internal, not a product feature | Not within the automated-marketing prohibition on the evidence read |
| Human services unrelated to software | The product is software. Any hands-on consulting or manual-route service delivered by the founder is a human service and may not be sold through Paddle | Boundary stated; keep separate |
Position: neither eligible nor prohibited is assumed. The honest route is to submit the complete, unaltered functional description and, because two rows are ambiguous, to ask Paddle in writing for a pre-assessment of that description. Descriptions and capabilities are not to be altered to obtain approval. Domain review accepts a pricing screenshot where public pricing is unavailable. The #720 readiness document is not touched here, to keep its accepted CI head intact; the assessment lives in this record until the next material #720 change.

### 16.5 CI (read back at about 18:40 UTC)
#723 run 47551700763 (6e99e1ff1): completed, success. #720 run 47551827533 (4e628df23): success (accepted). #636 run 47551977874 (6bd1ffa9e): `build-and-test (20.x)` still in progress. Nothing redispatched, merged or deployed.

### 16.6 Discovery (24-hour review not yet due)
Due about 2026-12-06 10:30 UTC; the primary's next support@ scan is 2026-12-06 03:36Z. Interim read at about 18:40 UTC on 12-05: `contact.us@` last two days holds only Atlassian privacy-ticket notifications (the FirstTry workstream) and a newsletter; `support@` only vendor promotion. Genuine customer conversations: 0. Native social inbox evidence remains UNAVAILABLE to me, so no inference of silence is drawn.

## 17. Revision 9 (2026-12-05): final CI, FAILED_VALIDATION diagnosis, Day 0 engineering closed

### 17.1 Final CI on the exact heads (read back 19:24 UTC; CI_VERIFIED, all `completed / success`)
| PR | Run | Exact head | Completed |
|---|---|---|---|
| #636 | 47551977874 | 6bd1ffa9efd4c90cdae8491570b2e764dcba00fa | 2026-12-05T18:40:43Z |
| #723 | 47551700763 | 6e99e1ff1db393240a9a997dd95be6721b02d5ec | 2026-12-05T18:36:21Z |
| #720 | 47551827533 | 4e628df238c2df8a4f7645d61f9b67e5c5a13b18 | 2026-12-05T18:08:23Z |
All three PRs remain drafts and unmerged; #741 unmerged under the release hold; the #636/#723 reconciliation dependencies on #741 (section 15.1, 16.1) are unchanged.

### 17.2 The 12-05 watchdog FAILED_VALIDATION (diagnosed from the stored evidence; not assumed)
- Codes: the watchdog's own deterministic run (35 checks, validator v5, sha256 verified) and the primary's recorded result agree on exactly one code, `V37_R16_CLAIM_OWNERSHIP_AND_FAILURE_EVIDENCE`, failure_count 1. The primary health fields show PASS with no codes for 12-01, 12-02 and 12-03, FAIL with the same single code on 12-04 and 12-05. No other code appears on any day.
- Cause: V37 is evaluated collection-wide over all R16 claims. One claim, `email:thebusinessspotlight-info:EDITORIAL-PITCH-1`, has history in which the owner field was overwritten on a retry (R46 to R47 on 12-03) instead of a `:retryN` claim with `supersedes`. The reconciliation event and the claim show one send, provider id read back, label SENT, no duplicate, owner authorisation recorded, claim unedited. The claim carries no ownership violation, and the future rule (new `:retryN` claims) was installed in both prompts on 12-04.
- Effect: none on mailbox coverage (reported by separate M2/W3 fields: both mailboxes scanned, checkpoint advanced), none on acquisition monitoring (NONE_VERIFIED reported truthfully), none on the other 34 validator checks (each passes independently; new codes would surface and notify). The only effect is that the headline health label stays FAILED_VALIDATION while the claim exists.
- No demonstrated defect needing correction. The only way to clear the label is a claim-specific exception in the validator pin, which is a validator change that was explicitly not authorised; nothing changed. The 12-05 primary run recorded `MINIMUM_MODE_ACCEPTANCE:PASS`.

### 17.3 Closure and what stays open
Closed: Day 0 engineering investigations (production identity, QBO erasure tests, PR reconciliation and CI, backup diagnosis, support-mailbox monitoring, FAILED_VALIDATION). Open: commercial validation (genuine customer conversations: none so far), the 24-hour review due about 2026-12-06 10:30 UTC, the 72-hour review about 2026-12-08, Day 7 on 2026-12-12; Intuit and Paddle account-specific questions (checklist items 1 to 3); QuickBooks production activation blocked.


## 18. Revision 10 (2026-12-06, 03:55 UTC): scheduled-operation evidence and production movement
- V37 stays a documented historical control violation. Validator, evidence and health label untouched. The 12-06 primary run (03:36Z) recorded `claims_changed: 0`; no new claim-ownership event was seen. Its validator result and the watchdog's 12-06 record are verified when the watchdog completes.
- Third scheduled support@ scan, `support-scan-20261206T033700Z-1536126526`: access VERIFIED, spam scan COMPLETE, `scans_completed=3`, scan boundary tool-issued (`COMPOSIO_SEARCH_TOOLS`), 1 new message (vendor solicitation), 0 restricted items. This also resolves the earlier caveat that checkpoint issuance was unverified. `contact.us@` scan the same run: 0 enquiries, replies, opt-outs or bounces.
- Read-only production database measurement, same run: users 10 total, 0 non-excluded; beta requests 4 total, 0 non-excluded; subscriptions 0.
- Provider read-back: both 12-05 posts PUBLISHED; four existing approved posts pending for 12-07 to 12-09.
- Production movement (Vercel, read-only): two production deployments on 2026-12-05, `dpl_E1XcBN1j...` (17:25Z, branch `release/firsttry-3-0-0-page-status`) and `dpl_CMkKGnPa...` (18:13Z, `release/firsttry-3-0-0-page-status-2`, head `c807a4854`, FirstTry page wording fixes), pushed by the repository owner. That head is 115 commits behind and 20 ahead of main. Production remains on the release line and does not contain main, #636, #723 or #741, so the main release hold is intact. Production source identity in section 1 now points at that head; nothing of mine was deployed (my dev-branch and PR previews are non-production).
- Discovery: genuine conversations 0. The 24-hour review is due about 10:30 UTC today; 72-hour about 12-08; Day 7 on 12-12 includes the explicit assessment of whether the current restrictions give a credible route to the required number of genuine conversations, with a zero-cost alternative for owner approval only if reach is insufficient.
