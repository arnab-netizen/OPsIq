# OpsIQ competitive upgrade package (2026-12-06)

Supersedes the "late-payment wedge" framing in `COMMERCIAL_UPGRADE_PLAN.md`. Evidence classes: SOURCE_VERIFIED, EXECUTED_TEST, DOC_COMPARISON (vendor or independent documentation, not measured by us), UNVERIFIED, BLOCKED. OpsIQ demand evidence remains **0**. Competitor demand is not OpsIQ demand.

Research limits: public web only, one pass per segment, G2/Capterra seen through excerpts, Trustpilot and Xero Central threads not retrieved, many "reviews" are competitor-authored blogs (marked V). Where independent evidence is thin it is stated.

## 1. Competitor research and complaint analysis (deliverables 1, 2)

**Receivables and cash segment** (V = vendor-authored, I = independent user voice)

| Product | What it does | Price (published) | Documented complaints / limits |
|---|---|---|---|
| QuickBooks Online | up to 3 reminders, one template; Cash Flow Planner (beta) with ML invoice-date prediction | bundled in $38–$340 plans | I: "turning reminders off on a specific invoice does not actually stop them", duplicate reminders; planner excludes manually entered transactions and multicurrency (older pages) |
| Xero | up to 5 reminders, one org-wide schedule; short-term cash flow with expected dates | bundled; forecast depth plan-gated | I: reminders sent for already-paid bills (bank-feed lag), emails land in spam; dashboard cannot set dates on part-paid or credit-noted invoices (Xero Central) |
| Chaser | per-customer schedules, dispute flag, promise-to-pay, forecast "Due vs Predicted" | $259 / $779 / $1,169 per month (US); forecast only top tier | I (G2): forecast "a little black box and hard to reconcile"; pricing high; Xero expected-date sync fails on part payment, prepayment, credit note (Chaser help) |
| Upflow | collection queue, portal, promise-to-pay | quote, revenue-banded | I (G2): earlier partial-payment gap, failed card payments marked processed; weak forecasting |
| Kolleno | per-invoice forecast with explanation row, promise-to-pay confidence | $650–$1,245 per user per month | I (G2): setup time-consuming; priced per user |
| Paidnice, Satago | reminders, late fees, credit reports | $69–$279; £45–£200 | mostly V evidence; few independent reviews |
| Float, Fathom | 13-week forecast; monthly three-way forecast | £99–£295; $59 per company | Fathom monthly only (V); priced for advisers |

Independent pain evidence (not OpsIQ demand): QuickBooks Jul 2026 (59% of US small businesses have invoices 30+ days overdue), Xero Q2 2026 (8.5 days late), UK DBT Jul 2025 (86 hours a year chasing).

**Client profitability and owner-operations segment**

| Product | Where profitability lives | Price | Limits |
|---|---|---|---|
| Productive, Scoro, Teamwork, Accelo, Kantata | inside PSA suites | $9–$57 per user, 3–5 seat minimums; Accelo, Kantata quote-only | I: setup "6+ months" to configure properly; Scoro ~2 months setup / ~13 months payback (V-ish roundup); Kantata "expensive for small businesses" |
| Harvest, Bonsai | profit reports on higher tiers | $9–$49 per user | I: Harvest repricing complaints ($80 to $1,900 per month quote, Reddit 2026) |
| QBO Plus/Advanced, Xero Projects | ledger project reports | $140+ ; top Xero plan only | Xero "reports transactions, not projects": no unbilled WIP or margin by stage (V-ish) |
| Ninety, Connecteam | EOS meetings/scorecards; staff operations | $12–$16 per user; $29 flat for 30 users | paid adoption shown by review volume |

Not covered by research (UNVERIFIED): HubSpot, Pipedrive, Asana, monday.com, ClickUp pricing, Odoo, Zoho One, SafetyCulture, Zapier, Make, n8n, Mosaic, Ignition, Moxo, Rocketlane, Toggl, Paymo.

**Decisive findings**
1. Profitability is not bought standalone by small firms; it is bought inside per-seat suites or through accountants (Fathom/Float, per client company). No profitability-only product priced for small firms was found.
2. No product bundles collections and client profitability. The bundle exists only as accountant advisory packages (one example at $1,150 per month, V).
3. Free and bundled tools (QBO/Xero reminders and planners) are "fine to start"; independent users name the gaps: one schedule for all customers, no pause on promise or dispute, reminders after payment, weak or untraceable forecasts, price step from $0 to $259+.
4. Weekly owner briefing and decision log: no independent evidence of paid adoption. Treat as features, not products.
5. Flat or per-firm pricing is the exception in this market (Connecteam flat); metering and per-seat repricing drew backlash (Harvest).

## 2. Feature parity matrix and capability/reuse audit (deliverables 3, 4)

| Capability | Competitors | OpsIQ today (origin/main 934ed3e93) | Class |
|---|---|---|---|
| Aggregate receivables diagnosis, working-capital pressure, A/R ageing buckets | QBO, Xero, Float | `owner-cashflow`, `owner-finance`, `owner-budget/working-capital-ageing.ts`; authenticated owner pages, DB-backed; 864 tests pass (non-DB) | existing, inaccessible to public/evaluators (no owner demo) |
| Invoice-level A/R (number, issue/due date, partial, credit, currency) | all collections tools | missing; only a `"partial"` status string; QuickBooks `parseAgedReceivables` returns buckets only | missing |
| Expected-collection estimate with traceable basis | Chaser, Kolleno (top tiers), QBO/Xero planners | missing before this branch; now in the synthetic demo (assumption-based, not validated) | demo only |
| Dispute / promise-to-pay / stop-on-paid reminders | Chaser, Paidnice, Upflow | missing; dispute handled in demo; reminders need a ledger sync | missing / blocked (QuickBooks production blocked) |
| Message sending, multi-channel | all collections tools | none; `customer-comms.ts` is a fail-closed gate with no consumer | unused core |
| Client profitability | Productive, Scoro, Harvest | `customer-profitability.ts` (pure, 81/81 tests with the other two) unused; staff-side consulting stack separate | unused core |
| Owner briefing | Ninety, Fathom reports | `owner-briefing-engine.ts` generic, mock generator, no consumer; owner-home/spine superseded it | unused, superseded |
| Decision, approval, task, proof, outcome loop | none found as a product | present and DB-backed; pure cores reusable (`delegated-task`, `proof`, `outcome-assessment`, `owner-outcome-policy`, `approval-threshold-policy`) | existing, strongest differentiator candidate (UNVERIFIED value) |
| Ledger integration QBO/Xero | all | QuickBooks sandbox-accepted, production BLOCKED; Xero none | blocked |
| CSV intake of A/R | Chaser, Kolleno | `parseCsv` exists; no A/R schema | missing (thin adapter) |
| Billing/purchase | all | dormant paywall, `PUBLIC_PRICE_DISPLAY = null`, nothing purchasable | missing, owner-gated |

Why the three engines are unused (git history cannot prove it; origin/main shows only squash-era commits): most probably never wired. `customer-comms` and `customer-profitability` were pure "guided execution" slices authored without a service or UI; the briefing engine takes a generic shape no owner module produces and was superseded by owner-home, owner-guidance and owner-spine. Decision: reuse comms gate and profitability (done in the demo); retire or rewire the briefing engine only if the offering needs it.

## 3. Prioritised improvements and selected segment (deliverables 5, 6)

Selection criteria applied: purchasing behaviour, recurring need, competition, free alternatives, complaints, switching cost, reusable capability, build effort, integration dependency, workload reduction, recurring revenue, acquisition feasibility.

| Rank | Improvement | Evidence | Reuse | Verdict |
|---|---|---|---|---|
| 1 | One weekly "where is the money" view joining receivables, a traceable cash estimate and client margin, ending in owner-approved actions | no product bundles them; each half is complained about in its own market | high | **selected** |
| 2 | Estimate that excludes disputed/stale/unconvertible items and shows its basis | Chaser "black box", Kolleno only at $650+ per user | new thin layer | include |
| 3 | Reminders that respect part payments, credit notes, disputes, promises | documented failures in Xero, Chaser, QBO | needs ledger sync | defer (blocked integration) |
| 4 | Flat per-firm price | per-seat repricing backlash | none | pricing hypothesis only |
| 5 | Weekly briefing, decision log as standalone | no paid evidence | n/a | do not build separately |

**Selected commercial offering (hypothesis, not demand):** a weekly cash-and-client-profit owner brief for 2–50 person service firms, delivered with owner approval, proof-checked actions and measured outcomes. Primary route to market: accountants, bookkeepers and fractional CFOs who already sell advisory (the only place the bundle is sold today). Not a stand-alone invoice chaser and not a stand-alone profitability tool.

## 4. Upgrade specification and task breakdown (deliverables 7, 8)

Implemented now (branch `claude/opsiq-synthetic-financial-demo`, `3883fc003`): `/preview/financial-performance`, flag `OPSIQ_SYNTHETIC_DEMO=1` (default off, 404), noindex, no DB/auth/billing/network/storage. Real: arithmetic, rules, approvals, task machine. Simulated: data, customers, staff, payments, outcomes. Never: sending, storing, connecting.

Next tasks, each separately authorised before real data:
1. T1 invoice-level A/R CSV schema + header aliasing + adapter to `WorkingCapitalLineItem` (reuses `parseCsv`); validation and formula-injection guard.
2. T2 promote the estimate from assumed rates to the business's own settled-invoice history; show measured error against actual receipts (this is the accuracy test; until then no accuracy claim).
3. T3 authenticated evaluation workspace on the existing owner loop with a "synthetic scenario" seed in non-production only; retain tenant isolation.
4. T4 weekly brief generation reusing `owner-guidance`/`owner-spine` (retire the unused briefing engine or adapt it).
5. T5 reminder drafts through `customer-comms` with owner-approved template; sending stays out of scope until a channel and consent model are approved.
6. T6 QuickBooks/Xero read-only import (blocked on Intuit eligibility and disconnect-lifecycle reconciliation).
7. T7 accountant multi-client view (only if partner interviews require it).

## 5. Comparative acceptance suite (deliverable 9)

Measured by us (EXECUTED_TEST, `src/__tests__/financial-performance-demo`, 32/32 pass, synthetic inputs only): partial payment, credit note, dispute exclusion, exact duplicate removal, same-number conflict kept and flagged, stale data excluded, missing due date and contact flagged, currency without ledger rate not converted, currency mismatch flagged, overpayment clamped, estimate never equals overdue total, ranges ordered, approval refused before owner decision, wrong role refused, duplicate event ignored, proof gate before completion, outcome separated from task completion and always labelled simulated, draft blocked until owner approval, no network call.

Documented for competitors (DOC_COMPARISON, not measured by us): Xero dashboard cannot set dates on part-paid or credit-noted invoices; Chaser expected-date sync fails on the same; Xero reminders do not pause on partial payment or query (V); QBO reminders keep sending after being disabled (I, Reddit); QBO planner excludes manual transactions; Kolleno shows per-row explanation at $650+ per user.

Not yet measured (UNVERIFIED, required before any superiority claim): setup time on a real ledger, time to first useful result, manual actions per week, estimate accuracy against real receipts, owner workload, reliability under real sync, integration cost, financial value. Method: same anonymised A/R export for 1 evaluating firm; time each tool from zero to first prioritised list; compare predicted vs actual receipts at 30 days; record manual actions and owner minutes weekly. Synthetic success proves arithmetic only.

Claimed advantages: PROVEN (arithmetic on listed edge cases, executed): none beyond handling the listed cases. UNVERIFIED: all superiority, time-to-value, accuracy, workload, price advantage.

## 6. Acquisition and monetisation plan (deliverable 10)

Partner routes ranked by judgement (no source gives conversion or hour data): (1) owner-sent personal asks to the owner's own accountant/bookkeeper plus introductions; (2) accounting podcast/newsletter guest forms; (3) practitioner-voice contributions on AccountingWEB (no pitch); (4) free private Xero/QBO developer account as credibility base; (5) hand-typed one-to-one outreach, compliance-sensitive (CAN-SPAM no B2B exception; PECR sole traders; CASL consent-first; LinkedIn bans automation); venues r/Bookkeeping, QB Community, Facebook groups and Finance Alliance ban promotion; store listings and Xero certification cost time and money (Xero Plus tier listed at A$245 per month, secondary source). Revenue-share norm up to 20% (ACCA), commissions need disclosure; prefer a client discount. No documented case of a tiny unlisted tool winning first customers through accountants. All routes except (1) and (4) need owner sign-off before any contact; none is started.

Day 30 gate: report four separate failure points rather than one verdict.
- Reach: genuine qualified people exposed to a specific description (target set by owner; 0 reached is an acquisition failure, not product rejection).
- Interest: replies or calls from qualified people.
- Evaluation: signed evaluation agreement and data shared under the data controls.
- Conversion and retention: paid or written purchase commitment; week-4 use.
Counts exclude competitor customers, synthetic tests, internal demos, impressions, clicks, directory listings and vendor solicitations.

Monetisation (hypotheses, none approved): flat per-firm monthly price between the free bundled tools and the $259 entry tier of dedicated collections tools; accountant-referred tier with a client discount instead of cash commission; no price shown anywhere until owner approval and Paddle product pre-assessment.

## 7. Governance: Gate Zero and one canonical policy (deliverable 11 part)

**Gate Zero wording: UNAVAILABLE.** Searched the repository (all files), the Content Desk store and the session context; no authoritative text found. Not searched: git history across all refs, the owner's Drive and Gmail (no authorisation given for that). Proposed to replace it with the following single policy; it takes effect only on owner approval.

| Class | Scope | Allowed without per-item approval | Controls | Cannot be used to block |
|---|---|---|---|---|
| A reversible research and synthetic development | public research, isolated branches, synthetic data | yes | no production data, no external contact, no cost, no secrets | B, C |
| B commercially necessary isolated implementation | features on isolated branches, flag default off, no production merge | yes once the owner has stated the commercial need | tests, security review of any new data path, no weakened gate | needing customers for a different offering |
| C real customer evaluation | real data from a named evaluator | written evaluator agreement, data scope, retention and deletion, redaction rules, owner approval per evaluator | tenant isolation, audit events, deletion on request | |
| D production release | merge/deploy, migrations, config | exact-SHA owner authorisation, green CI at that SHA, rollback plan, separate migration authority | unchanged from CLAUDE.md | |
| E significant investment or expansion | spend, new infrastructure, paid dependencies, new market | validated demand evidence (qualified evaluations or purchase commitments) and owner approval | zero-spend default | |

Rule: inability to obtain customers for one offering never blocks A or B work on a more competitive one. No class weakens authentication, tenant isolation, redaction, audit or the release hold.

## 8. Production reconciliation (deliverable, release)

Production is `c807a4854`; main is `934ed3e93`; merge-base `37370e28e`. Main has 115 commits (85 non-merge) not in production; production has 20 not on main: 11 are patch-equivalent OpsIQ agency commits already on main, 9 are FirstTry Evidence commits that exist only in production (32 `firsttry-evidence` paths; main has none). **Deploying main's tree as-is would remove the FirstTry site; any release must be a merge into the production line.** Classification (by subject and files; not tested): SECURITY 4, PRIVACY 3, CORRECTNESS 15 (2 already in production), CUSTOMER_EXPERIENCE 5 (2 in production), COMMERCIAL_LEGAL 2 (1 in production), FEATURE_OTHER 7, TEST_CI_DOCS 49. The earlier "34 missing fixes" figure is superseded by this individual classification: 17 SECURITY/PRIVACY/CORRECTNESS commits have the defect present or likely present in production.

| Class | Commit | Defect in production |
|---|---|---|
| SECURITY | 2822bc556 critical/high advisories (lockfile) | present |
| SECURITY | b60c18bc2 transitive advisories via overrides | present |
| SECURITY | 1748ad411 remove TLS cert-verification overrides | present |
| SECURITY | e7de7f6a9 cross-workspace read/write gaps (#704) | present |
| PRIVACY / CORRECTNESS | 4cb1e3586 engagement report 500 and internal-only recommendations visible to client readers | present |
| PRIVACY | 235fa903b runtime-error raw message handling (#688) | present |
| PRIVACY | 3625fceea daily-report sanitisation | absent (feature not in production) |
| CORRECTNESS | 411324741, b82e106c8, 9c2b32d95, 5e767e907, f4719168a (8 routes 500 on every authenticated request), a05ebc40a (webhook claim, needs migrations), c6b5756b5, 0944d7efe, 96a5ea5eb, 702df8eb3 (quota, needs migration), 66cec1850, 8f89c2cf5, d7e77920e | present or likely present |

Migrations on main only (all additive, none destructive, none applied by us; whether applied in production is UNKNOWN): `20261117120000_add_search_console_metrics`; `20261119120000_usage_event_quota_reservations` (required by 702df8eb3); `20261119130000_subscription_last_event_id` and `20261119140000_subscription_stripe_subscription_created_at` (required by a05ebc40a; code without them breaks subscription reads). No new required runtime env var.

Trial merge result: merge of main into production has 2 conflicts (one-line analytics import, one test file). Trial cherry-pick of 19 candidates: 14 clean, 4 conflict (96a5ea5eb, c6b5756b5 stack on the quota change; 0944d7efe and f4719168a conflict only in test/docs files).

**Smallest safe plan (recommended hybrid):** Stage 1, no migration: the clean security/privacy/correctness commits onto the production line (keeps FirstTry), exact-SHA authorisation, green CI at that SHA, rollback to `c807a4854`. Stage 2: migration-gated quota and webhook batch only after separate owner authority to run the three migrations on a verified backup. Skip 3625fceea. Not executed; RELEASE_HOLD stands. Note `vercel.json` disables Vercel auto-deploy of main, so release goes through the release workflow or a manual redeploy.

## 9. Path to a purchasable product (none activated)

| Element | State | Owner-gated dependency |
|---|---|---|
| Package and price | none; price display null | price approval, competitor-informed range above |
| Contracting identity and jurisdiction | undecided | account-holder item 1 |
| Merchant eligibility (Paddle) | rates and sole-trader verification confirmed from official source; product assessment pending (financial-advice, automated decisions about people, mass marketing clauses) | account-holder item 2, written pre-assessment |
| Payment, tax, invoicing | Paddle as merchant of record would handle; dormant paywall exists | live approval |
| Terms, support, cancellation, refunds | pages exist; routing `support@` approved | owner review of subscription terms |
| Data protection and deletion | privacy/support pages exist; Intuit deletion lifecycle needs reconciling before any Intuit data | before QuickBooks enablement |
| Onboarding | owner first-run exists; evaluator onboarding is task T3 | Gate class C |

## 9a. Reconciling existing instructions: proposed amendments (not applied)

Nothing below has been changed. R48 and other scheduled prompts are untouched; apply only on owner approval.
1. R48 minimum mode: add "Class A and B development under the canonical policy is not suspended by R48; R48 continues to restrict outbound acquisition, spend and production change."
2. Primary routine (`trig_01NBUC21…`) acquisition section: add "Report acquisition as four separate counts (reach, interest, evaluation, conversion); report zero reach as an acquisition failure."
3. Day 30 gate text: replace a single prospect-count threshold with the four-stage gate in section 6.
4. Add a Day 7 task: assess accountant/bookkeeper/fractional-CFO routes (route 1 and 4 first) and present zero-cost options for approval; no contact without approval.
5. Gate Zero references: replace by the canonical A–E policy once approved.

## 10. Explicit approvals required

1. Adopt the canonical A–E policy (replaces the unavailable Gate Zero text).
2. Enable `OPSIQ_SYNTHETIC_DEMO=1` anywhere beyond local use (that is a class D act) or share the demo with a real person (named evaluator, no data).
3. Merge the demo branch (class D).
4. Release Stage 1 at a named exact SHA; separate authority for any migration.
5. Any outbound contact to accountants or others (owner's personal route preferred); any price; Paddle pre-assessment; contracting identity; Intuit eligibility enquiry; native social inbox check (the four account-holder items stay unchanged).
6. Prompt amendments in section 9a.
7. Class C: the first real evaluator, with data scope and deletion terms.
