# OpsIQ commercial upgrade and revenue realignment (2026-12-06)

Status: PLAN ONLY. Nothing here is implemented, merged, deployed or approved. R48 minimum mode, RELEASE_HOLD, the first-touch pause, zero additional expenditure and customer-data boundaries are unchanged. OpsIQ only: FirstTry Evidence (PRs #739, #742, the FirstTry release branches) is excluded from every count and plan item below.

Evidence classes as in the evidence record. Sources: SOURCE = origin/main read at 2026-12-06 (`git show`/`git grep`, re-verified by me where marked); MARKET = public pages read by research, vendor-published figures flagged.

## 1. Current truth

| Question | Answer | Evidence |
|---|---|---|
| What exists in main | 124 pages, about 504 API routes, 261 Prisma models, about 2,209 test files (not re-run here; CI on the three open PR heads is green) | SOURCE |
| What a real owner can complete today (on main) | signup (beta-gated) -> first-run (money only) -> CSV-text or manual intake -> per-domain diagnosis (finance, cashflow, sales, operations, SOP, marketing, strategy, recovery) -> decision card -> owner tasks -> proof submit/review -> outcome chain -> learning oversight page | SOURCE (UI+API+DB paths read) |
| Nature of execution | Advisory and tracking. The owner does the work and records status and proof. Nothing drafts or sends customer messages; QuickBooks is read-only | SOURCE |
| Exists only as domain code | `owner-briefing-engine.ts` (mock data, no persistence), `customer-comms.ts` (AI-draft approval rules), `customer-profitability.ts`: none has a non-test importer | SOURCE, re-verified |
| In draft branches | #636 (Intuit/legal pages), #720 (Paddle record), #723 (agency feedback link and events), #741 (contact routing, open not draft); none merged | PR state |
| Available to real customers now | The production line, not main. Production is a release branch 115 commits behind main (34 `fix` commits not in it). One sampled defect is confirmed still in production: the engagement report route and generator are byte-identical to their pre-fix state (the fix returns 500 -> working). Other sampled fixes touch files that differ, so their production status is UNVERIFIED | SOURCE, git blob comparison |
| Demonstrable with synthetic data | Public stateless calculators (`/tools/*`, `/agency`, `/value`). No owner-facing demo workspace; the archetype seed route returns 403 in production | SOURCE, re-verified |
| Requires real customer data | Everything in the owner loop; there is no sample-data mode | SOURCE |
| What customers can purchase | Nothing. Paywall dormant (`PRODUCTION_PAYMENT_GATE_ENABLED=NO`), `PUBLIC_PRICE_DISPLAY = null`, RELEASE_BLOCKERS lists three open blockers (price, enforcement-ON acceptance, Paddle live approval) | SOURCE, re-verified |
| Demonstrated willingness to pay for OpsIQ | None. 10 users, 0 genuine; 4 beta requests, 0 genuine; 0 subscriptions; 0 genuine replies in either mailbox; historical cohort 5 evaluable cold emails, 0 replies; both 12-05 posts reached 1 to 48 impressions; the 11-20 launch produced vendor solicitations only | Neon read-only 12-06, Content Desk, mailboxes |

## 2. Commercial deadlock audit (no boundary is removed or bypassed here)

| # | Blocker | Circularity | Class | Resolution path |
|---|---|---|---|---|
| 1 | R48 `PRODUCT_DEVELOPMENT_FREEZE` | No product change, so nothing new to show or test | Owner mode, legitimate | Narrow exception, section 5, owner approval |
| 2 | RELEASE_HOLD | Even the upgrade cannot reach any real user; 34 verified fixes stay out; production carries known defects | Owner boundary | Scoped lift for one named release candidate, exact-SHA, owner approval; not a blanket lift |
| 3 | Gate Zero (text not located in repository, Content Desk or my context; treated as owner's rule that substantial investment needs customer discovery/validation) | Customers evaluate only a better product; a better product needs investment; investment needs customers | Owner gate | Synthetic exception (section 5); validation still required beyond it |
| 4 | First-touch pause plus L2/L5 suspended; recorded broken stage = `PROSPECT_SUPPLY` | No supply of qualified people, so no conversations | Owner policy | Owner-sent warm and partner routes, section 6; no change to R48 |
| 5 | No purchasable offer: price unapproved, Paddle live unapproved, paywall dormant | Cannot take payment; Paddle review needs the contracting identity and a live site naming the seller | External/owner | A written purchase commitment does not need billing; billing follows the first commitment |
| 6 | QuickBooks production blocked (jurisdiction, recovery, erasure, processors) | The obvious data source is unavailable | Provider/legal | Manual export route (CSV from the customer's own accounting tool), no OAuth |
| 7 | Contact routing and legal copy waiting on #741/#636, both held | Real data needs the correct privacy and support routes in front of customers | Owner hold | Include them in the scoped release candidate |
| 8 | Product surface sprawl (two decision stacks, three dead domain files, Paddle plus Stripe paths) | Effort goes into modules no owner reaches | Internal | Discontinue/defer list, section 8 |

## 3. Candidate workflows (demand evidence is competitor demand only; demand for OpsIQ is 0)

| Rank | Candidate | Buyer | Problem | Current alternatives and published prices | Economic cost | Evidence | OpsIQ reuse | Missing | Refusal reasons |
|---|---|---|---|---|---|---|---|---|---|
| 1 | A. Late-payment cash recovery | Owner or their bookkeeper, service firms 2-50 staff | Overdue invoices every month | Xero/QBO reminders included; Paidnice $69-$279; Satago GBP 45-200; Chaser $259-$1,169; Float $105-$265 | 59% of US small businesses have invoices 30+ days overdue, $17.7K average (QuickBooks, Jul 2026); invoices paid 8.5 days late (Xero Q2 2026); UK 86 hours a year chasing (DBT, Jul 2025) | HIGH for the pain, HIGH competitor demand; LOW differentiation at the chasing step | cashflow metrics (DSO, receivables, overdue), decision card, tasks, proof, outcome chain, QBO aged-receivables parser | customer-level aging intake, exception ranking by cash impact, reminder draft | Built-ins are free and "good enough"; reminders get ignored; a $19-$99 solo launch reported $0 MRR after a week |
| 2 | B. Client/project profitability | Agency/consultancy owner | Scope creep, unbilled time | Productive $10-$29/user, Scoro $17-$57/user, Harvest $9-$14, Teamwork $9.99+ | 57% lose $1-5K a month to unbilled work (Ignition, vendor survey) | MED-HIGH, vendor sources | retainer/hourly-rate public tools (stateless), customer-profitability (unwired) | hours data, per-client margin persistence | Staff resist time tracking; per-seat suites already own it |
| 3 | D. Follow-through | Owner/leadership | Actions not done | Ninety $12-$16/user, Bloom $299+ flat | none independent | MED | tasks, proof, review (implemented) | team assignment UX with real staff users | Free task tools; EOS buyers already follow a method |
| 4 | C. Weekly exceptions briefing | Accountant more than owner | Owners do not look at numbers | Fathom $59+, Syft, Databox $89+ | indirect | MED-LOW | briefing engine (mock, unwired) | scheduler to owner, real data | Owners do not pay for insight; accountants buy for client books |
| 5 | F. Delegation/SOP | Owners with 10+ staff | Owner bottleneck | SweetProcess $99, Trainual about $249 | vendor stats only | MED-LOW | SOP intelligence | delegation drafting | Free docs tools; slow payoff |
| 6 | E. Decision log with outcome verification | Owner | none evidenced | spreadsheet/Notion | none | LOW | the whole architecture | no demonstrated market | no category exists |

Selection: **A, as a narrow wedge, not a generic chaser**: "which overdue invoices threaten next month's cash, what to do about them, and did it work", ending in proof of payment and a measured outcome. Reasons: best-evidenced quantified pain; data every QuickBooks/Xero user can export in a minute (A/R aging CSV, no OAuth, no Intuit production keys); it exercises the Decision -> Execution -> Proof -> Outcome -> Learning architecture end to end; $49 sits below every dedicated chaser. Honest risks: contested category; reminders alone do not differentiate; no demand for OpsIQ exists; the 12-06 market evidence says first customers in this space came from accountant and marketplace channels, which are unavailable (QuickBooks marketplace blocked) or outreach-restricted. B is the fallback if A fails its Day 30 gate. E is a feature inside A, not a product.

## 4. The selected workflow (reuses the existing architecture; no new standalone app)

1. **Input**: owner uploads the A/R aging export (customer, invoice buckets) through the existing owner intake (CSV text) or manual entry. *New*: customer-level aging parse.
2. **Problem identification**: overdue exposure, DSO, concentration by customer, cash effect on the next period. *Reuse*: owner-cashflow metrics and diagnosis. *New*: exception ranking by cash impact.
3. **Evidence-backed recommendation and decision preparation**: top three customers to act on, with the figures behind each. *Reuse*: owner decision card (owner-spine).
4. **Owner approval**: *Reuse*: approvals route.
5. **Approved execution coordination**: a drafted reminder per customer for the owner to send from their own address; OpsIQ never sends. *New*: reminder draft (pure function), reusing the unwired `customer-comms.ts` approval rules.
6. **Completion verification / proof**: owner records payment received and date. *Reuse*: task proof submit/review.
7. **Outcome and workload value**: cash recovered, days-to-pay change, minutes spent; time saved is labelled an estimate until the owner confirms it. *Reuse*: outcome chain and contracts.
8. **Learning**: *Reuse*: finance learning bridge (needs four deterministic records; not relied on for the demo).

New functionality total: customer-level aging parse, exception ranking, reminder draft, synthetic fixtures. Everything else is existing. Effort estimate (UNVERIFIED): about 3 to 5 engineering days for the synthetic demo; the real-data path adds wiring, tests and the release candidate.

## 5. Gate Zero: bounded exception proposal (NOT implemented; needs explicit owner approval)

Scope: reversible, isolated, synthetic-data product demonstration of the section 4 workflow only. Retains Gate Zero for everything else (real-data path, QuickBooks, billing, payments, expansion, new modules).
- Isolation: branch from main; one demo route group with no database, no auth, no billing, no network egress, no storage (mirrors the existing `commercial-public-acquisition` test pattern); build-time flag default OFF in production; `noindex`, not linked from navigation.
- Data: synthetic fixtures only, labelled "synthetic illustration" on every screen; no customer data, no QuickBooks, no AI provider.
- Cost: $0 additional; no new service, subscription or paid tool. Preview deployment only if no new quota or charge applies (UNVERIFIED; otherwise run locally and capture screenshots).
- Acceptance: the seven steps complete in under five minutes; every number reproducible from fixtures with unit tests; guard test fails if db/auth/billing/network/storage code appears; `npx tsc --noEmit`, `npx prisma validate`, `npm run build`, affected `vitest`, `npm run lint` clean; accessibility pass; hostile review of copy (no claims of results, no financial-advice wording).
- Safety: no merge, no deploy, no production data, no permission or scheduled-prompt change; deletion of the branch fully reverses it.
- Exit: the demo is shown only to people the owner contacts personally; findings go into the evidence record.

## 6. Acquisition audit and parallel plan

Outcomes to date (OpsIQ only): qualified prospects 0, evaluations 0, commitments 0. Posts, directory submissions, emails sent, visits, internal tests and synthetic users are not counted. Historical routes: cold email (5 evaluable, 0 replies, now paused by owner policy); editorial pitch (Business Spotlight open, no reply; GrowthFolks declined); two social posts (1-48 impressions); launch listing (vendor solicitations only); `/agency` diagnostic (no measured use); inbound mailboxes (0 genuine).

Authorised channels that could produce conversations, ranked by probability, all zero-cost and consent-respecting:
1. Owner's warm contacts, messaged by the owner personally from their own account, one at a time (the existing warm message; no cold prospecting; no OpsIQ sender identity used).
2. Replies to the existing discovery posts and the `contact.us@` inbox (monitored daily; owner checks native social inboxes).
3. Candidate additions needing owner approval, not enabled: (a) owner-led conversations with a few bookkeepers or accountants the owner already knows, since the market evidence shows accountants are the scaled channel; (b) owner-led, disclosed, help-first answers in public small-business communities by the owner personally. Neither changes R48 or the cold-prospecting prohibition; decision requested at Day 7 as already instructed.

Counting rule: a conversation counts only with a named person, their stated recurring problem and an agreed next step; an evaluation only with an agreed written scope and success measure; a purchase commitment only with a written statement at a stated price and date; a paying customer only with a verified payment.

## 7. Roadmap with stop/go gates

| Milestone | Customer value | Acquisition/monetisation link | Dependency | Acceptance | Gate |
|---|---|---|---|---|---|
| M0 owner approves the section 5 exception (or declines) | none yet | unlocks a demonstrable product | owner decision | recorded approval | G0 |
| M1 synthetic cash-recovery demo (section 4) | shows the whole loop | gives the owner something concrete to show in conversations | G0 | section 5 acceptance list | G1: owner reviews demo; stop if the loop is not clearly better than "email the customer yourself" |
| M2 qualified conversations from channels in section 6 | real problems recorded | the only source of demand evidence | none (runs now) | named person, problem, next step | G2: at least 3 qualified conversations and at least 1 agreeing to a demo |
| M3 evaluation scope with one real owner: their A/R aging export, a 14-day agreed measure (cash recovered, days overdue, minutes spent) | measurable value | first evaluation | G2, privacy-safe handling instructions (no more data than the aging summary), release candidate decision | written evaluation agreement | G3 |
| M4 scoped release candidate: main plus the customer-level intake, #741 routing, #636 legal copy, the 34 fixes; exact-SHA owner approval; release-hold lift limited to this candidate | real data can be handled | required for M3 on real data | owner approval; CI green on exact head | deployment evidence, rollback runbook | G3 |
| M5 purchase commitment: written commitment at a stated price conditional on the agreed result | revenue path | converts an evaluation | M3 result | signed/written commitment | G4 |
| M6 payment readiness: contracting identity, Paddle verification and product pre-assessment, price approval, enforcement-ON acceptance | lets the customer pay | monetisation | M5 | RELEASE_BLOCKERS cleared by reviewed commit | G5 first verified payment |

Calendar stops: Day 30 (2027-01-04): if fewer than 3 qualified conversations from authorised channels, change the candidate (to B) or the buyer before further engineering. Day 60 (2027-02-03): if no purchase commitment, stop-or-pivot decision for the owner.

## 8. Discontinue, defer, retain, accelerate

| Action | Items |
|---|---|
| Accelerate | M1 demo (if approved); owner-led conversations; the scoped release candidate |
| Retain | the Decision -> Execution -> Proof -> Outcome architecture; cashflow diagnosis; CSV intake; owner tasks and proof; discovery monitoring; R48, release hold, zero spend |
| Defer | QuickBooks production activation; erasure operators and R2 backup (until a real customer requires them); Paddle live activation and price (until a commitment); Learning promotion UI; XLSX wiring; briefing scheduler |
| Discontinue (no further effort) | more public calculators; further social posts beyond the existing approved queue; directory submissions; further integration-readiness reports; Stripe duplicate path (flag for later cleanup); duplicate documentation |
| Essential engineering | customer-level aging parse; exception ranking; reminder draft; synthetic fixtures; guard tests; scoped release candidate with the 34 fixes |
| Optional engineering | briefing engine wiring; client-profitability wiring (fallback candidate B); demo-to-real data switch |

## 9. Owner approvals required (nothing proceeds without them)
1. Approve or decline the section 5 synthetic-demo exception.
2. Day 7: choose among the section 6 zero-cost additions, or none.
3. Later, per gate: scoped release-hold lift for a named release candidate; evaluation agreement terms; price; Paddle steps (existing checklist items).
