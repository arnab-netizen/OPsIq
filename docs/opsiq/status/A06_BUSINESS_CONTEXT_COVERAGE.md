# A-06 business-context integrity: mechanism, coverage matrix, open items

Branch `claude/a06-business-context` (worktree `/home/user/opsiq-a06`, base `origin/main` 74232da08). Local only. Not proposed for closure.

## Root cause
Business-scoped pages keep their data in page state. `BusinessContextSelector` leaves clearing and gating to each caller, so a switch left the previous business's rows on screen until the new fetch resolved (permanently if it failed), showed an incorrect empty state, and let forms keep using the live selector. Race guards (cancelled flags, generation counters) existed on some pages and protected only the late-response case, not the intermediate render.

## Shared mechanism (reuses `ActiveBusinessContext`; no new provider, no new dependency)
* `src/lib/business-scope/use-business-scoped-data.ts`: render-time scope check (data returned only for the scope it was fetched for, so no intermediate stale render), latest-generation and abort rejection of obsolete success and failure, no cross-scope cache or placeholder, scope key = workspace + business + location + query.
* `src/lib/business-scope/use-business-binding.ts`: an open form stays bound to the business it was opened for.
* `src/lib/business-scope/with-business-scope-reset.tsx`: safety net that remounts a page body per selected business. It discards open drafts on a switch (recorded limitation).

## Coverage matrix (25 selector pages + 5 other consumers)
Status: **HOOK** = on `useBusinessScopedData` with behavioural tests; **RESET** = remounted per business, structural guard plus one shared behavioural test, no page-specific switch test yet; **GUARDED** = own generation guard and page-specific tests, verified only by those existing tests, not yet moved onto the hook; **OPEN** = not audited.

| Page (under `src/app/(authenticated)/owner/`) | Status | Evidence |
|---|---|---|
| inventory | HOOK | `owner-inventory-business-scope.test.tsx` (3; all 3 fail against the original page), `owner-inventory-page.test.tsx` |
| wealth, goals, now, customers, root `page.tsx`, approvals, budget, data, manual-entry, home, onboarding, vendor, trust, intake, automation, priorities, start-here | RESET | guard test; `with-business-scope-reset.test.tsx`; full non-DB suite showed no failures on these pages. Initial-state empty flashes not yet audited per page. |
| cockpit | RESET | plus existing `owner-cockpit-business-switch-race` |
| sales, operations, execution | GUARDED + BOUND FORM | load race: `owner-<page>-business-switch-race.test.tsx`; snapshot form bound to its opening business: `owner-snapshot-form-binding.test.tsx` |
| finance | GUARDED (audited, no change) | load race test; snapshot form and drafts already keyed per business, reloads guarded by `activeBusinessIdRef` |
| strategy, recovery, marketing, cashflow | GUARDED + BOUND FORM | `*-page-empty-state-gating.test.tsx`; snapshot form bound (`owner-snapshot-form-binding.test.tsx`); recovery/marketing/cashflow stale post-mutation reload closed (`owner-mutation-reload-race.test.tsx`, fails 3/3 on the old pages) |
| tasks | GUARDED (audited, no change) | `owner-tasks-request-race.test.tsx`; read-only page, no business-bound mutation |
| procurement | SHARED HOOK (useBusinessScopedData + useBusinessBinding) | converted from a hand-rolled request counter: failed load shows an error with retry (never "no orders"), errors are business-tagged, create form bound to its opening business; 5 scope tests + 19 page tests |
| marketing/campaigns | SHARED HOOK (useBusinessScopedData + useBusinessBinding) | failed load is an error with retry; create AND edit bound to the opening business (the old page sent a PATCH with the live business id); 5 scope tests (4 fail on the old page) |
| outcomes (component `OwnerOutcomesView`) | GUARDED | `owner-outcome-timeline/business-switch-race` and `-frames` |
| first-run (component `FirstRunFlow`) | OPEN | creates a business and re-anchors mid-flow; needs a purpose-built guard |
| `src/app/(authenticated)/work/page.tsx` | record-bound | mutations use each record's own `businessId`; no selector dependency |

Why the 11 GUARDED pages were not remounted: a blanket remount broke 20 existing tests (restore of a per-business draft, single-fetch counts, empty-state gating). The guard test lists them as documented exceptions, which can only shrink.

## Mutation safety found so far
* inventory: the save used the live selector for the payload, so an item opened for A and saved after switching to B was sent with B's id. Fixed with a bound business; the form names the bound business; server-side validation was not changed or re-tested here.
* Not yet audited: every other business-dependent mutation (approvals, evidence upload, task/work, finance snapshot). The RESET pages discard an open draft on a switch rather than retargeting it.

## Evidence
* `src/__tests__/business-scope`: 21 tests. Reproduction of the original failure (legacy pattern renders A under B, and keeps A when B fails); scenarios 1 to 7, 9 and 17 from the owner brief plus Strict Mode, refresh, retry, idle; negative controls: removing the render-time check fails 3, removing generation/abort rejection fails 6.

## Not done (required before any closure proposal)
Scenarios 8, 10 to 16, 18 to 20 (cached wrong business, open approval dialog, in-flight mutation, logout/account change, revoked membership, multiple tabs, slow network, hydration, portfolio vs business, cross-tenant negative controls); migration of the GUARDED pages and per-page behavioural switch tests for RESET pages; cache-layer audit (sessionStorage and localStorage hold only the selected business id; no service worker, HTTP-cache or AI-context audit yet); Playwright browser acceptance on desktop and mobile; two-workspace PostgreSQL isolation tests (A-08 stays open and independent); currency and zero-versus-unknown presentation (A-03/A-04/A-05 remain separate); current benchmark evidence from QuickBooks, Xero, Shopify, Stripe and nontechnical-user validation; React/TanStack/OWASP documentation review was not performed from the web in this session.

## A-08 isolation evidence (status: OPEN, LOCAL_VERIFIED for the paths below only)
Harness: `src/__tests__/isolation/two-workspace-fixture.ts`. Real sessions, real policy from memberships and role assignments, real canonical enforcement, route handlers, services and PostgreSQL; only the cookie jar is stubbed. Fixture: W1 (businesses A, B; owner, manager scoped to site A, staff) and W2 (businesses C, D; owner), all records named by workspace. Disposable local PostgreSQL only.

| Path | Result |
|---|---|
| Own-business reads (inventory), both owners | positive control passes |
| Foreign business id on inventory list | returns no records |
| Foreign stock-item id, read and update | 404, record unchanged |
| Unauthenticated, expired session, deactivated membership | refused on the next request |
| **Create stock item / purchase order / marketing campaign with another workspace's or a nonexistent business id** | **REPRODUCED on the baseline** (2xx and a row written under the caller's workspace); fixed by `assertOwnerReferencesInWorkspace`; now refused 404 with nothing persisted |
| Foreign vendor id on stock item; foreign stock item on a PO line | same defect class on the baseline for the references; now refused; own references accepted |
| Vendor create | already protected (`getBusiness`); positive and negative controls pass |

Severity of the reproduced defect: integrity, not disclosure. The row lands in the caller's own workspace, the other workspace's data was not read or changed, and no other tenant can see it. A purchase order is a financial record carrying a foreign reference, so it was corrected. Baseline run (guards absent): 8 of the 11 behavioural tests in the two new files failed; after the fix 23/23 pass, plus 61/61 with the existing cross-tenant suites.

Findings that are not yet defects (owner clarification needed): owner-mode routes authorize by workspace and capability; the inventory, purchase-order and campaign services contain no business-level predicate. Business restriction by site scope exists only for delegated work (`assertBusinessEligibility`). A member of workspace W1 with the capability can therefore read and write every W1 business. Whether business-restricted members are an intended model on owner routes is unverified. The fixture's manager and staff identities carry the same role assignment as the owner, so it does not model real restricted staff provisioning; restricted-identity tests are NOT done. Observed, unconfirmed: a duplicate SKU create returned 500 rather than a conflict.

Not done for A-08: restricted-business and location-restricted identities, portfolio aggregation scope, learning and outcome scope, search, reports and exports, background jobs and internal service paths, other business-scoped create/update/delete paths (about 45 services persist a businessId; only 5 are covered), and the negative control run against every guard. A-08 remains open.

Ledger note: `docs/opsiq/status/MASTER_REMEDIATION_LEDGER.md` lives on the financial branch, which is deliberately unchanged here; the A-06 and A-08 entries must be updated when the branches are reconciled.

## A-08 owner decision applied: restricted members, route classification, results (status: OPEN)
Owner decision received: business- and location-restricted members must be enforced server-side on every applicable route; capability alone never grants every business; owner-only stays owner-only; no new authorization system; no staff-invitation or Owner Mode expansion.

**Canonical mechanisms found and reused (no parallel system):** `getSession` (cookie, DB session, revoked/expired denied); `getPolicyContext` (active `workspaceMembership` + `userRoleAssignment`); `getCapabilitiesForRole` in `src/policies/capability-check.ts` (self-serve owner = `admin_or_portfolio_manager` narrowed to `OWNER_SCOPED_CAPABILITIES`; invited members = `WORKSPACE_ROLE_OPERATIONAL_CAPABILITIES` submitter/approver; owner-granted `gep:` permissions); `isActiveWorkspaceOwner`; `assertDelegateMayExecute`; `assertBusinessEligibility` + `membershipLocationScope` (delegated work); `getBusiness`/`assertBusinessInWorkspace`; `resolveApproverEligibility`; `assertWithinDelegatedAuthority`.

**Route classification (source-derived, 565 route files; heuristic by declared capabilities, not a substitute for per-route review):**

| Class | Count | Evidence |
|---|---|---|
| Owner capability bundle only (OWNER_VIEW/MANAGE/ONBOARD) under `/api/owner` | 295 of 306 | swept: every exported method refuses every restricted identity (`owner-route-capability-sweep.db.test.ts`) |
| Other capability under `/api/owner` (startup, constraints, integration events, PO transition, connectors, learning facts, SOP, recovery businesses) | 9 | NOT yet swept per identity; classified UNRESOLVED pending review |
| Delegable under `/api/owner` (`finance/actions/[id]/execute`, `approval`) | 2 | `approval` tested below; `finance execute` not yet |
| Delegated routes outside `/api/owner` (supervisor work-breakdown/finalize, evidence bundles, employee/*, proof/*, evidence/*) | 18 | NOT yet tested for business/location scope |

Naming discrepancy recorded, not renamed: `/api/owner/approval` is a delegated route (APPROVAL_REQUEST) under the owner prefix.

**Results (LOCAL, disposable PostgreSQL, real sessions and policy):**
- Restricted fixture now models invited approver/submitter members scoped to different sites/businesses, an owner-granted verifier, a deactivated member and a W2 member (no owner-equivalent identities remain).
- Owner-route sweep: 4/4 (restricted identities never reach any owner-bundle route handler; owner positive control; sweep negative control).
- Delegated approval request (`delegated-approval-request.db.test.ts`) 9/9: assignment-bound business; other business, foreign workspace, ghost and malformed ids refused with no row; unassigned action refused; over-limit money refused; deactivated and other-workspace members refused; reassigned action removes ability; listing scoped (owner all, member own, other workspace none); idempotent replay returns one record and a second member cannot reuse the key. Negative control (assignment check and business check removed) fails 4/9; source restored.
- SKU conflict: reproduced 500 on duplicate SKU (create, rename, concurrent); fixed to 409; per-business uniqueness confirmed; 4/4.

**Policy conflict recorded (not resolved by me):** the owner decision says owner routes must enforce business restriction, yet the 295 owner-bundle routes are owner-only, so a restricted member is already refused entirely. Whether an owner-bundle route should ever serve a business-restricted delegate (e.g. a business manager reading only their business inventory) is a product decision; today no such delegation exists on those routes, and I did not invent one.

**Still open for A-08:** the 9 other-capability owner routes and 18 delegated routes per identity/business/location; location-restricted access within a business; revoked business/location assignment; portfolio, learning, outcome, export and search scope; background jobs; cross-scope DB constraints (StockItem business/vendor columns have no FK); the remaining ~40 business-persisting services.

**Master-ledger reconciliation delta (for later authorized integration; ledger lives on the financial branch, untouched):** A-08 stays OPEN LOCAL_VERIFIED (partial) with commits ccf68c37c, e92207994, 3050e86ca and the approval-scope test; A-06 stays OPEN (mechanism and 19 pages done, 11 guarded pages unmigrated).

## A-08 inventory reconciliation and delegated-surface findings (owner decision: owner-bundle stays owner-only)
Owner decision applied: strictly owner-only operations stay owner-only for restricted delegates; no owner capability is granted to manufacture business-scope acceptance. Where an original requirement says an activity should be delegable but the implementation requires the owner bundle, that is a functionality gap to be recorded (none established yet; per-operation intent review not done).

**Reconciled counts (source scan, this head):** 565 route files / 739 exported methods. `/api/owner`: 306 files / 417 methods = 295 files / 396 methods owner-bundle only + 11 files / 21 methods with other capabilities (earlier "9 + 1 + 1": the nine unresolved, `finance/actions/[id]/execute`, and `approval`; 295 + 11 = 306). Outside `/api/owner`: 259 files, 210 canonically wrapped and 49 unwrapped (health/readiness probes, auth flows, SCIM, four payment/e-mail webhooks, `agent/owner/[resource]` bearer-token read, `decisions/submit-external`, `privacy-requests`, `product-events`, and 17 `/api/internal/*` routes). Unwrapped routes are NOT yet individually reviewed; `agent/owner/[resource]` reviewed: token bound to a workspace, resource allowlist, business verified in the token's workspace (foreign id indistinguishable from missing), audited.

**Observed capability-gate matrix** (`route-gate-matrix.db.test.ts`, 286 wrapped operations outside the owner bundle, 6 identities, real sessions): anonymous and deactivated callers pass only the two intentionally public routes (`auth/signup`, `beta-requests`). Restricted members pass the gate on 20 (approver), 27 (submitter) and 32 (verifier) operations: own-account security routes, `me`, employee tasks/escalations/assigned-actions, evidence and proof submission, evidence-bundle edits, approval request/list, and for the verifier evidence validation, proof review and risk adjudication. No restricted member passes the gate on any `supervisor/*` route, task assignment, or any other business-writing route. This is the delegated surface that needs per-route business/location/resource tests; only `owner/approval` is covered so far.

**Defect found by this inventory (class: handler responses, not tenant data):** the canonical wrapper serialised a handler-returned platform `Response` as data, so `errorToResponse(...)` and `Response.json(...)` returns reached the client as `200 {}`. Three evidence routes (`evidence-bundles/[id]` PUT, `evidence-bundles/[id]/items` POST/DELETE, `evidence/[id]/validate`) return errors this way, so a refused or failed evidence mutation looked like a success; 30 route files return raw Responses. Root cause fixed once in `src/lib/canonical-route-enforcement.ts` (a returned `Response` keeps its status, body and headers). Baseline: `raw-response-status.db.test.ts` fails 2/3; fixed 3/3. Regression: 248 files / 5,411 tests that import the wrapper or touch those routes pass. Whether a handler error produced a partial write before reporting is not established for these routes and needs the evidence-bundle path tests.

**Not defects, classified ENVIRONMENT (unverified in a configured environment):** local 5xx on `billing/upgrade` (payment provider unconfigured), `auth/mfa/enroll` (MFA secret), `onboarding/workspace` (deliberate 501).
**Fixture artifact, not a defect:** the harness cookie stub lacks `delete`, so `auth/logout` returned 500 in tests; it is excluded from the matrix pending a session-lifecycle test.

## A-06 / A-08 tracked work queue (single list; statuses: REPRODUCED+CORRECTED, ACCEPTED-LOCAL, REVIEWED-UNTESTED, UNVERIFIED, OPEN)
| Item | Status | Evidence / next action |
|---|---|---|
| Cross-workspace/ghost business, vendor, stock-item references on stock item, PO, campaign create/update | REPRODUCED+CORRECTED (local) | `foreign-business-write.db.test.ts`; baseline 8/11 fail |
| Duplicate stock-item SKU 500 | REPRODUCED+CORRECTED (local) | 409 via DB unique + existing `isUniqueViolation`; `stock-item-sku-conflict.db.test.ts` 4/4. Pending: concurrent conflicting updates, user-visible guidance text on the inventory page |
| Wrapper dropped handler-returned Response (errors as `200 {}`) | REPRODUCED+CORRECTED (local) | `raw-response-status.db.test.ts`; 248-file regression |
| Owner-bundle routes deny restricted members (295 files / 396 methods) | ACCEPTED-LOCAL (denial only) | `owner-route-capability-sweep.db.test.ts`. NOT yet covered: owner-side workspace/business/location/nested-reference/field-level checks on those routes (owner decision item 5); only inventory, PO, campaign, vendor done |
| `owner/approval` delegated request scope | ACCEPTED-LOCAL | 9 tests + negative control. Pending: revoked assignment while in flight, limit change, expiry, approval-to-execution binding (depends on financial-branch commits; convergence check required) |
| Delegated surface: 20/27/32 operations a restricted member passes (employee, proof, evidence, MFA/passkey/session self-service) | REVIEWED-UNTESTED | `proof/submit` guarded by workspace + assignee (`requireTaskAccess`); duplicate-hash oracle is workspace-wide (note); `evidence/[id]/validate` scoped by engagement membership; per-route tests still OPEN |
| Evidence bundles (create/get/list/add/remove/update) | DISABLED by `assertEvidenceBundlesEnabled` | no tenant data path while disabled; re-test if enabled |
| Other-capability owner routes (startup, constraints, integration-events, connectors, PO transition, learning facts, SOP, recovery businesses, finance execute) | OPEN | gate behaviour recorded in matrix; per-method business/resource tests not written; connectors/integration-events/learning-facts first |
| 49 unwrapped routes (webhooks, auth, SCIM, internal/*, decisions/submit-external, privacy-requests, product-events) | UNVERIFIED | individual review not done; `agent/owner/[resource]` reviewed OK |
| Same-business cross-location isolation | OPEN | fixture has one site per business: two sites in business A (A1, A2) and a location-A2-restricted identity must be added; assignment-revocation identities (business, location) also missing |
| Supervisor/work-breakdown (TASK_ASSIGN, business+location) | OPEN | no restricted fixture holds TASK_ASSIGN (needs `gep:task_assign_*` grant); highest-priority next test |
| Portfolio, learning, outcome, search/counts/exports, background jobs, notifications, integrations, cross-scope DB constraints (StockItem business/vendor columns have no FK) | OPEN | not started |
| ~40 other business-persisting services | OPEN | heuristic list only; not exhaustive |
| A-06: 11 guarded pages, hook/HOC hostile audit (HOC key covers business only), mutation/cache audit, scenarios 8,10-16,18-20, Playwright desktop+mobile, benchmarking, human validation | OPEN | none done this stretch |
| Final full verification (full non-DB suite, raw lint, build, prisma validate, canonical commands) on the final candidate | OPEN | last full run predates these commits |

## A-08 checkpoint 3 (local): PostgreSQL stability, finding register, measurable progress
**PostgreSQL "stops" — root cause established.** The disposable PG16 (loopback port 5433, db `opsiq_gate_clean2`, 216 migrations) never crashed: `uptime` reported the machine up 1 minute, the kernel log shows a fresh boot, and `/tmp/pg.log` shows no OOM, no fatal error and no shutdown line before each gap, only `database system was interrupted ... automatic recovery`. The sandbox VM is suspended and restored between turns; disk persists, processes do not. Memory 15 GB free, disk 42 GB free (40% used), inodes 6%, no cgroup memory events. Mitigation (existing infrastructure only): the run scripts call an idempotent `ensure_pg` that restarts the same data directory, waits for readiness, and fails closed (exit 90) if unavailable; identity is verified before use (host 127.0.0.1, port 5433, db name, migration count) and the repository test-database guard is untouched. Residue: ~14.7k users and ~6.5k workspaces from earlier suites remain in this disposable database (several cleanup paths fail on the `audit_events.actor_id` foreign key); the isolation fixture now deletes audit events by actor, and its records are tag-named, so results are not affected, but a clean-database rerun is still required for the final candidate.

**Finding register (this document is the single traceable reference; no separate ledger)**
| Ref | Finding | Class | Status |
|---|---|---|---|
| A08-F01 | Create/update persisted foreign/ghost business, vendor, stock-item references (stock item, PO, campaign) | cross-scope reference integrity | corrected (ccf68c37c) |
| A08-F02 | Duplicate stock-item SKU returned 500 | error contract | corrected, 409 (3050e86ca) |
| A08-F03 | Canonical wrapper delivered any handler-returned `Response` as `200 {}` | shared mechanism | corrected (cbe3b6aae) |
| A08-F04 | `GET /api/export` failed with 500 for every caller (selected nonexistent Engagement columns) and, once fixed, depended on F03 to deliver its file and headers | schema drift + F03 | corrected |
| A08-F05 | Supervisor work breakdown checked assignees' scope but not the caller's own business/site scope (reads hid out-of-scope tasks, writes did not) | actor authorization asymmetry | corrected (508f2bc99) |
| A08-F06 | `auth/mfa/passkey/options` returned 500 for an invalid challenge format | error contract | corrected, 400 |
| A08-F07 | A refusal part-way through a multi-package plan leaves an inert `PLANNING` work order and possibly the valid first package; a corrected plan then conflicts on plan hash | by design (existing test documents it) | RECORDED; owner/product decision needed whether to pre-validate the whole plan (would change a governed financial-adjacent test) |
| A08-F08 | `GET /api/internal/build-info` is unauthenticated and returns deployment commit SHA and environment | information disclosure, low | RECORDED; belongs to A-01 stage 2 decision on internal diagnostics |
| A08-F09 | Retired `decisions/submit-external` answers 500 (by design always throws, pinned by hostile-auth tests) instead of 410 | cosmetic error contract | RECORDED, not changed |

**Wrapper impact audit (corrects the earlier "30 files" figure):** 11 canonically wrapped route files return a platform `Response`: `beta-requests`, `engagements/[id]/intervention`, `admin/customers/revoke-sessions`, `evidence-bundles/[id]`, `evidence-bundles/[id]/items`, `users/[id]/memberships`, `auth/signup`, `auth/sso/link`, `export`, `opsiq/consulting-engine/run`, `evidence/[id]/validate`. (The earlier 30 counted any route file containing a raw-Response construct, including unwrapped routes.) None sets cookies, redirects or streams; `export` is the only non-JSON producer (text, tested). Headers now preserved: handler headers win, wrapper adds `x-correlation-id` and `x-trace-id`. Mandatory wrapper steps (auth, capability, commercial gate, rate limits, audit) run before the handler and are unchanged; only response serialisation changed. Evidence-bundle handlers are disabled by feature flag, so partial persistence after a reported error is not possible there; for the other wrapped raw-Response routes, partial persistence after an error response is NOT established (needs per-route tests; `admin/customers/revoke-sessions`, `users/[id]/memberships`, `engagements/[id]/intervention`, `consulting-engine/run` are next). UI consumers: no UI consumer of `/api/export`; consumers of the other ten were not enumerated.

**Unwrapped routes (48 reviewed files = 49 earlier count minus the agent route reviewed previously):** every route classified by mechanism and called anonymously (`unwrapped-route-anonymous.db.test.ts`, 2/2): public-by-design (probes, auth flows, intake) never 5xx; non-public routes (diagnostics, SCIM, webhooks, cron, agent, internal proofs) refuse anonymous callers with 401/403/404 except the pinned, reviewed exceptions in findings F08/F09 plus probe-style `internal/startup` and `webhooks/stripe` GET (static documents) and `webhooks/resend` (503 fail-closed when its secret is unset). NOT yet tested: valid-credential paths (webhook signature acceptance and replay, SCIM token scope/expiry, cron secret, diagnostic key), which need configured secrets in the disposable environment.

**Measurable progress (local evidence only; capability-gate and scope tests kept distinct)**
| Category | Identified | Classified | Tested (gate only) | Tested (business/location/resource/DB) | Defects confirmed / corrected | Remaining |
|---|---|---|---|---|---|---|
| Owner-bundle routes | 295 files / 396 methods | 295 | 396 (restricted denial) | 4 route families (inventory, PO, campaign, vendor) | F01 / F01 | owner-side scope on ~290 files |
| Other-capability owner routes | 11 files / 21 methods | 11 | 21 | `approval` (9 tests) | none new | 9 files per-method scope tests |
| Wrapped routes outside owner | 210 files (286 ops incl. 11 owner non-bundle) | all by capability | 286 ops (6 identities) | `supervisor/work-breakdown` (10), `export` (3), approval | F03, F04, F05 / all | evidence, proof, employee, MFA/passkey/session self-service per-route scope |
| Unwrapped routes | 48 files | 48 by mechanism | 48 anonymous | none with credentials | F06 corrected; F08, F09 recorded | credentialed paths |
| Services persisting a business id | ~46 heuristic | not reconciled | 0 | 5 services | F01 | ~41 |
| Location isolation (same business, two sites) | n/a | fixture now has A1/A2 | n/a | supervisor + site-scoped assignee/actor | F05 | broader routes |
| Portfolio, learning, outcome, search/export scope, background jobs, notifications, integrations, DB constraints | not inventoried | 0 | 0 | 0 | none | all |

Blocked acceptance requirements: none external. Owner/product decision candidates: A08-F07 (pre-validate whole plan), A08-F08 (A-01 stage 2 internal diagnostics).

## A-08/A-06 checkpoint 4 (local): decisions and corrections requested by the owner
| Ref | Resolution | Evidence |
|---|---|---|
| A08-F07 | CORRECTED. The multi-package work breakdown is one database transaction (work order, all packages, proof requirements, audit events, activation). Any refusal or failure rolls everything back; identical retries stay idempotent; a changed payload is refused. Contract correction: `process-work-packages.db.test.ts` asserted the half-written PLANNING draft; it now asserts the atomic outcome and keeps every other assertion. No requirement for retained rejected-plan records was found (the old "resumable draft" was a by-product recorded only in a code comment). | `plan-atomicity.db.test.ts` (6; 5 fail against the old service), `supervisor-work-breakdown`, `process-work-packages` and 4 other delegation files: 30/30 |
| A08-F08 | NOT CHANGED, OWNER DECISION REQUIRED. `internal/build-info` is the release-provenance probe: it is read anonymously by `production-owner-acceptance.yml`, `production-root-probe.yml`, three `smoke-production-*.yml`, `stage7-capture.yml`, `scripts/release/lib/paywall-release.mjs` (steps 8 and the post-deploy check) and the owner runtime-proof smoke scripts, all comparing `commit` and `environment`. Gating it behind the diagnostic key needs a production diagnostic credential, which the A-01 decision forbids, and would break those exact-SHA gates. Options: (a) accept the anonymous provenance payload (commit SHA and environment name only) as intentional; (b) gate it and move every verifier to the hosting provider's deployment API (about 12 consumers, workflow edits need owner approval). Interim: the payload is pinned to an allowlist so nothing else can be added. | `build-info-disclosure.test.ts` (2) |
| A08-F09 | CORRECTED. `decisions/submit-external` answers 410 Gone (GET, POST, the methods the commercial registry classifies) with a fixed body, no request read, no database, no side effect; it is not reactivated. 410 because retirement is intentionally disclosed and the route discloses nothing. Contract correction: the hostile-auth test pinned "always throws"; it pins 410 + fixed body + never a success, and the two reviewed-server-fault allowlist entries were removed. | `hostile-auth-tests`, `client-fault-typed-errors-guard`, `commercial-coverage`, `unwrapped-route-anonymous` 44/44 |
| Cross-location and revocation | TESTED. Same-business other-site listing and proof submission, revoked membership, revoked site scope, removed reporting line, revoked grant, lowered authority cap, concurrent grant revocation, audit retention. There is NO per-member business assignment table: business restriction exists only through site scopes (a site belongs to one business) and reporting lines; recorded as an implementation observation against the "business-restricted member" requirement, not invented. | `location-revocation.db.test.ts` (7) |
| Frontend 200-handling | `/api/proof/submit` reports domain refusals as `200 {ok:false}` and the `/work` page already treats that as failure (`res.ok && body.ok !== false`). The other ten raw-response consumers are not yet enumerated. | `work/page.tsx` |
| A-06 pages | procurement and marketing/campaigns moved to the shared hook; seven snapshot-entry pages have bound forms; recovery/marketing/cashflow stale reload closed; finance and tasks audited (no change needed). Still OPEN: first-run flow, drafts of the RESET pages are discarded rather than retargeted, desktop/mobile Playwright, slow-network scenarios, competitive evidence, human usability validation. | tests above |

Candidate after this checkpoint: see the commit list in the next report (the SHA is recorded there so this document does not need a self-referential hash).

## A-08/A-06 checkpoint 5 (local): F08 policy, business-delegation reconciliation, A-06 page gating, browser acceptance

Status of A-06 and A-08: **OPEN**. Evidence below is LOCAL only (jsdom, loopback PG16, local Playwright). No CI, hosted, or human-usability evidence exists. No push, CI dispatch, merge, deployment, firewall or credential change was made. The 16 unpublished financial commits on `claude/finance-assignment-source` are untouched.

### F08 (policy-resolved: KEEP anonymous provenance; implementation and acceptance tracked separately)
- `GET /api/internal/build-info` returns only `{commit, environment}` (40-hex SHA; `production|preview|development`), built from those two validated fields; missing/invalid provenance → 503 `{error:"provenance_unavailable"}` (never a fabricated identity; consumers fail the release gate on non-200 or SHA/env mismatch). `no-store` on every response. Public-exemption classification retained with rationale. Tests: `security/build-info-disclosure.test.ts`. Dual verification (endpoint + authenticated hosting API) is a release-gate requirement; agreement not yet exercised in a hosted run (OPEN, hosted). This is not an A-01 closure and weakens no diagnostic-credential restriction.
- F09: `/api/decisions/submit-external` stays a fixed 410 under a new `RETIRED` exemption category containing only that route (`security/submit-external-retired.test.ts`).

### Business-level delegation reconciliation (R1–R11, executable proof: `isolation/business-delegation-requirements.db.test.ts`)
| Req | Result |
|---|---|
| R1/R3 manager of one whole multi-site business | PROVEN (site scopes covering all sites) |
| R2 manager of several explicit businesses | PROVEN (site scopes; refused in a third) |
| R7 independent location restriction | PROVEN |
| R9 explicit amount limits | PROVEN (cap enforced; at-cap accepted) |
| R6 revocation, business with sites | PROVEN |
| R10 independent verification | GAP-3 FOUND AND FIXED: proof-review queue and decision were workspace-wide; now filtered/refused by the reviewer's business eligibility |
| R11 owner portfolio-wide authority | PROVEN; restricted member refused |
| R4/R6 business with NO active site | **GAP-1**: cannot be restricted or revoked; any holder of the capability may plan work there (characterised by test) |
| R5 new location added to an assigned business | **GAP-2**: not inherited; refused until explicitly scoped (characterised) |
| R8 field-level financial confidentiality | capability gate proven only; per-route field redaction NOT proven (limitation) |

Proposed canonical solution for GAP-1/GAP-2 (OWNER DECISION REQUIRED, needs a schema migration): additive `MembershipBusinessScope(userId, businessId)` mirroring `MembershipLocationScope`; eligibility = business scope OR a site scope inside the business; owner/admin stay exempt; revocation = row deletion. No second authorization engine; existing role semantics unchanged.

### F07 atomicity
Single creation path, in-transaction audit, no notification/queue/learning/network/deferred side effects on the planning path (`execution/plan-side-effects-guard.test.ts`, 6 tests, plus the existing atomicity tests and negative controls). Concurrent identical submission and concurrent authority change remain covered by plan-atomicity test 93.

### A-06 page matrix update
- Hook-based (`useBusinessScopedData`, with new same-scope-only `lastGood`): strategy, recovery, marketing, cashflow. A failed load for B never shows A; "Try again" is offered; a failed refresh of the SAME business keeps that business's last good content.
- Render-time business gate over existing generation guards: sales, operations, execution, finance (another business's payload never renders, even for one frame; loading until current; error + selector + Try again).
- first-run (`FirstRunFlow`): context gated to the active business at render time; tasks "My work" items filtered at render time.
- Tests (all red against the pre-fix code): `app/owner-dashboard-pages-business-scope`, `owner-first-run/first-run-business-scope`, `app/owner-tasks-my-work-business-scope`, `business-scope/use-business-scoped-data-lastgood`.
- Browser: `tests/browser/61-a06-business-scope.spec.ts` (desktop 1280 and 375px mobile): failed load → actionable error + Try again → recovery; rapid A→B→A with slow B; session end; offline/reconnect. 8/8 on a fresh seeded loopback DB; fails against the pre-fix recovery page (no Try again).
- Still OPEN: Playwright for the other pages and form binding (mutation target), multi-tab, browser-history/back-forward, hydration; outcomes view; human usability validation; competitive benchmarking against QuickBooks/Xero/Shopify/Stripe (no hands-on or current-documentation evidence collected yet; none is claimed).

### Full-suite classification (root causes)
The earlier default-parallel run is non-canonical (every CI lane uses `--maxWorkers 1`). Shared singletons (`platform_settings "global"`, workspace-wide capacity counts, global funnel counters) make capacity/funnel DB files fail in parallel only; fixed by `fileParallelism:false` when `TEST_WITH_DB` (same semantics as CI). `get-session-fresh-connection-hostile` cleanup keyed on the raw token prefix while sessions are stored as `h1:` hashes — orphan rows blocked user deletion (test-harness defect; fixed, verified with a seeded orphan). The 8 files unaccounted for in the earlier count are re-measured in the canonical run recorded below.

### Final canonical verification (local, fresh DB; recorded at the commit that contains this paragraph's parent)
- DB `opsiq_run_f`: loopback 127.0.0.1:5433, PostgreSQL 16.15, 216 migrations applied (cloned from the migrated template), never the inherited remote URL; `test-database-guard` unmodified.
- Full suite, canonical `TEST_WITH_DB=true npx vitest run --maxWorkers 1`: **2,184 files: 2,184 passed, 0 failed**; 43,658 tests: 42,919 passed, **0 failed**, 739 skipped, 0 todo. (Includes the new A-06/A-08 files; the earlier 2,177 count predates them.)
- The 8 all-skipped files, individually classified: `api/escalation-checks`, `api/execution-certainty`, `api/operator-queue`, `api/review-cycles` — pre-existing explicit `it.skip` placeholders for header/auth checks (not introduced here, not a green-gaming change; the protected behaviour is covered by the isolation/route-scanner suites); `lib/pgbouncer-transaction-safety-hostile.db` — requires a real PgBouncer (environment); `privacy-erasure/qbo-erasure.db`, `privacy-erasure/runtime-role.db`, `scripts/gsc-ingestion-role.db` — require the dedicated least-privilege-role database (environment). The four environment-gated files are NOT verified by this run: they stay a stated gap for CI/hosted evidence.
- `npx tsc --noEmit` clean; `npx prisma validate` valid; `npm run build` exit 0; `npm run lint:ratchet` PASS (0 changed-file errors; errors 1741 vs baseline 2344, warnings below baseline); raw `npm run lint` reports 1741 errors / 831 warnings = historical baseline debt (not cleaned up, not hidden).
- Browser: Playwright `61-a06-business-scope` 8/8 (desktop + 375px) on a fresh seeded loopback DB.
- Not run / not available: CI, hosted verification, human usability validation, competitive benchmarking.

## A-08/A-06 checkpoint 6 (local): MembershipBusinessScope (GAP-1/GAP-2), R8 payload proof, draft-loss defect, benchmark

Status: A-06 and A-08 remain **OPEN**. Local evidence only (jsdom, loopback PG16, local Playwright). Owner approval (LOCAL implementation and disposable-DB testing only) is recorded in the owner message of 2026-12-23; no push, CI, merge, deployment, staging/production migration, permission change, staff-invitation activation, credential/firewall/infrastructure change was made. Candidate base before this checkpoint: head `ef1b4ef8d9b15565d2dc6fe49f4dd7c7e052f514`, tree `be174d5a21e84f00b4da55b662d931ff20032afa`. Protected financial branch `claude/finance-assignment-source` = `b7fe97af13c9b031d6812670d96589ea91518b52`, 16 commits ahead of its merge-base `74232da08` — never touched.

### Requirement-to-design traceability
| Requirement | Existing mechanism reused | Gap | Design |
|---|---|---|---|
| R4/GAP-1 business without sites restricted/revocable | `assertBusinessEligibility` (returned early when the business had no active site) | open to every member | site-less business now needs owner/admin OR an explicit whole-business scope |
| R5/GAP-2 new site of an assigned business inherited | `MembershipLocationScope` (site-only) | not inherited | `MembershipBusinessScope` read by one shared rule `memberHoldsLocationAccess` (location.service) |
| R6 revocation | scope-row deletion + live re-check at claim/start/reassign | no business-level row | `DELETE /api/owner/businesses/{id}/members`, audited, idempotent |
| R1/R2/R3/R7/R9/R10/R11 | unchanged | none | unchanged (re-proven after the change) |
| R8 | OWNER_VIEW capability gate | payload not proven | payload sweep (below) |

Smallest-correction check: a business-level attribute on the membership (JSON) was rejected (no FK, no uniqueness, no per-row audit); a role/capability was rejected (would invent role semantics); extending `MembershipLocationScope` with a nullable location was rejected (breaks its unique key and meaning). A sibling table mirroring the location scope is the smallest change that follows existing naming, lifecycle (hard delete + audit event), advisory-lock and migration conventions.

### Migration `20261223000000_membership_business_scopes` (SQL: `prisma/migrations/20261223000000_membership_business_scopes/migration.sql`)
Creates `membership_business_scopes(id, workspace_id, user_id, business_id, created_by_id, created_at)`; unique `(user_id, business_id)`; index `(workspace_id, business_id)`; composite FK `(workspace_id,user_id) -> workspace_memberships(workspace_id,user_id)` and `(business_id,workspace_id) -> owner_businesses(id,workspace_id)` (existing unique key), both `ON DELETE CASCADE` — a cross-workspace row cannot exist at the database level (tested with raw inserts) and no orphaned assignment survives a business or membership deletion. No existing table is altered; no backfill. `prisma migrate diff` shows no drift for the new table (the repository carries 909 lines of pre-existing unrelated drift, unchanged).
Upgrade proven on a clone of the 216-migration template holding representative legacy rows (3 memberships, 2 businesses (one site-less), 2 sites, 3 site scopes): all rows intact after deploy, 0 business scopes created.

### Semantics (precedence, overlap, revocation)
A business scope is an explicit whole-business assignment: it makes a member ELIGIBLE inside an ACTIVE business, independent of sites, inherited by sites added later. It grants no capability (the member still needs `gep:*`/role), no owner bundle, no financial authority (`authorityLimits`, allowed task types and reporting lines still apply), no verification independence. Grants are a UNION (there is no deny rule): owner/admin, OR whole-business scope, OR site scope. A site-only scope never widens; an archived site or archived business grants nothing; suspended/deactivated membership grants nothing though the row remains. Because no deny rule exists, no ambiguous combination can arise; if a deny/narrowing rule is ever introduced it must fail closed and amend this table. Revoking one grant leaves the independently valid other grant intact.

### Grant/revoke lifecycle
Same authority as scoping to a site: active owner/admin with OWNER_MANAGE (route) and `assertCanInviteMembers` (service); advisory lock `workspace-location:{ws}` (shared with site writers), idempotent (duplicate and 6-way concurrent grants make one row and one audit event), no self-change, target must be an active non-suspended member of THIS workspace and the business active in THIS workspace, audited (`workspace.business_member_scoped` / `_unscoped`). Authorisation is derived live from the database at every boundary, so there is no cached authorisation to invalidate; pending delegated work stops at its next start/resume/reassign/closure check; recording evidence by an already-assigned worker is intentionally not gated (existing policy).

### Legacy transition matrix (executed against the upgraded legacy data)
| Legacy record | Before | After |
|---|---|---|
| owner/admin | all businesses | unchanged (all, incl. site-less) |
| member scoped to site(s) | their sites' businesses | unchanged; NOT widened to whole business or future sites |
| member scoped to all current sites | their sites | unchanged; future sites require an explicit whole-business grant |
| member, business WITHOUT sites | allowed (unrestricted) | **REFUSED until an explicit grant** (intentional fail-closed behaviour change; staff invitations are not active and no real staff memberships exist; two existing DB suites that delegated to such workers now grant explicitly) |
| missing business assignment | n/a | never interpreted as unrestricted |
Any real-membership backfill needs separate review and authorisation.

### Evidence
`isolation/membership-business-scope.db.test.ts` 16/16 (the 24 requested cases are mapped into 16 tests: 1; 2+3+4; 5+6; 7; 8; 9; 10; 11; 12+13; 14+15; 16+17; 18; 19+20; 21+23; 22; 24) against real identities, real routes and PostgreSQL, with positive controls in each. Negative controls (temporary, restored, tree verified clean): NC1 site-less business open again → 5 tests fail; NC2 no site inheritance → 2 fail; NC3 archived business still grants → 1 fails. Existing 40 delegation files pass after the two fixture grants. Reviewer scoping (case 24) reuses the same eligibility rule; queue totals/pagination of the proof queue derive from the filtered list. Not covered by the reviewer tests: exports and notifications for reviewers (no such reviewer-facing surfaces were found; recorded as unverified).
**Status: GAP-1 and GAP-2 LOCALLY VERIFIED (local DB tests only); not CI, not hosted.**

### R8 financial confidentiality (payload evidence)
`isolation/financial-confidentiality-payload.db.test.ts`: distinctive sentinel figures (revenue, payroll, cash on hand, total debt, payables, rent, COGS) written to a business snapshot; every `GET` route of the application (>300) called by six restricted identities that DO hold a valid business assignment (manager, worker, reviewer, three site-scoped members); no response payload contains a sentinel; positive control: the owner's finance dashboard returns them; negative control: adding the owner to the list produces 3 detected leaking routes (budget forecast, finance dashboard, whole-business plan). **Not covered (R8 stays OPEN):** budgets, supplier terms, strategic plans and approved/pending commitments were not seeded; POST-based search/export and learning outputs were not exercised; "profit/margin" is covered only as a derivative of the seeded fields.

### New defect found and fixed (A-06): silent draft loss on business switch
The new form-binding browser test showed that every owner page unmounts its body for a loading skeleton while the new business loads, silently emptying the uncontrolled snapshot form while the binding banner still promised "this entry is for A". Fixed for 7 pages with `useFormDraft` (in-memory, per page, re-applied only to the same form, cleared with the binding). Finance already keeps controlled draft state. Browser spec now 14 tests (desktop + 375px): failed load/retry, rapid A→B→A, session end, offline/reconnect, form-binding target + draft, revoked assignment, two tabs, back/forward. Finding: the stored active-business id is not cleared on sign-out (a non-secret identifier), but it is validated against the member's authorised list, so a foreign or revoked id yields the recovery prompt, never a fetch (tested).
Still OPEN for A-06: hydration (SSR) mismatch checks, the outcomes view, the remaining pages in the browser (only recovery/marketing paths exercised), multi-tab revocation propagation, and every human-usability acceptance.

### Competitive benchmark (DOCUMENTATION evidence only — no hands-on, no accounts, no spend)
Collected by a bounded documentation review (vendor help pages; some fetches failed, so Xero evidence is from Xero's own blog, and several items rest on search excerpts). Findings: Stripe documents per-account role assignment, immediate revocation ("immediately lose access"), a filterable/exportable security history, and a 7-step single-account grant; Shopify documents per-store access, separate cost/reports/Finance permissions, ~7 steps; QuickBooks adds users per company (6 steps), custom roles only in Advanced; Xero (blog, 2026) can hide bank data from Standard users, with custom roles "being explored". Not found in any documentation: unsaved-work behaviour on switching, error-recovery wording, mobile permission behaviour. Implication for OpsIQ (design intent, unverified by users): OpsIQ now offers per-business and per-site grants, live revocation and audit comparable to the documented leaders, plus an explicit "this entry is for X" banner, draft preservation and a visible Try again, which none of the four documents. This is NOT a hands-on or usability claim; task completion, steps, error-recovery quality and access-boundary comprehension have not been measured with people and remain an outstanding human validation requirement. Candidate list (QuickBooks, Xero, Shopify, Stripe) is not established as best-in-class.

### Convergence with the protected financial branch (read-only inspection)
The financial branch adds no migration and no Prisma schema change (migration directories identical to main); it modifies two shared files, `process-task-delegation.service.ts` and `location.service.ts`, and its closing transaction (`assertDelegatedClosureCurrent`) re-reads site scopes directly (`membershipLocationScope.findUnique` in the closure and finalisation paths) and relies on the location-writer advisory lock (`lockWorkspaceLocationsShared`). Exact dependency for separately authorised convergence: (1) textual merge of both files; (2) those direct site-scope reads must call `memberHoldsLocationAccess` so whole-business scopes are honoured in closure; (3) `scopeMemberToBusiness`/`revokeMemberBusinessScope` already take the same exclusive advisory lock, so the branch's shared-lock ordering stays valid. Not modified here.

### Rollback / compatibility analysis (for later release review; nothing was deployed)
- Order: migration first (additive; old application keeps working on the new schema — the table is unknown to the old client), then application. New application on the OLD schema fails closed at the first eligibility query (table missing); never deploy it before the migration.
- Rolling the application back after business scopes were granted is NOT security-safe: the older application ignores `membership_business_scopes`, so (a) site-less businesses fall back to unrestricted-for-any-capable-member, and (b) whole-business members lose access to sites they only held through the scope. Containment before any rollback: revoke or pause delegated work, and treat the restriction as unenforced; a compatible rollback target would be a build that includes only the eligibility read (no routes). Dropping the table is destructive and not recommended; keeping it is harmless to older builds.
- Representative upgrade (216 → 217 migrations with legacy rows) executed; downgrade not executed (no down-migration exists in this repository's convention).

### Verification configuration (what the numbers are and are not)
`fileParallelism:false` for DB-enabled runs mirrors every CI lane's `--maxWorkers 1`: DB suites share singletons (`platform_settings "global"`, capacity counts over all external-beta workspaces, global funnel counters), which makes parallel DB files nondeterministic by design. Serial files are NOT evidence of production concurrency safety: concurrency is exercised inside files (6-way concurrent grants, plans racing a revocation, existing plan-atomicity and revocation tests use independent transactions and sessions). Skipped files/tests: 4 pre-existing `it.skip` placeholders (header/auth checks superseded by route-scanner and isolation suites; to be reviewed and either implemented or removed by the owner of those files) and 4 environment-gated suites (PgBouncer pooling; dedicated least-privilege DB roles for QBO erasure, runtime role, GSC ingestion) that require infrastructure absent from this container — they must run in later authorised CI; they are not waived.

### Final canonical verification of checkpoint 6 (local)
- Clean disposable DB `opsiq_run_h` (loopback 127.0.0.1:5433, PostgreSQL 16.15) built EMPTY and migrated with the full chain: 217/217 migrations applied (last `20261223000000_membership_business_scopes`).
- Canonical full suite (`TEST_WITH_DB=true npx vitest run --maxWorkers 1`): 43,679 tests: 42,938 passed, 739 skipped (same 8 classified files as above), 2 failed. Both failures were caused by this change and classified: (1) `billing/commercial-coverage` — the new routes were unclassified; FIXED (registry entries added, 13/13 pass); (2) `deployment/migration-batch-chain-exceptions` "the anchor ... chain is exactly main's remaining migrations" — a **release-governance pin**: the production-pending migration batch manifest equals main's remaining 23 migrations, and any additional migration breaks it by design. NOT edited here (batch composition, hashes and the production ledger anchor are owner-governed release artefacts). **Owner decision required**: whether the new migration joins the pending production chain (manifest amended) or forms a separate later batch. The test is left failing deliberately; it is not skipped or weakened. Failure class: governance blocker.
- Not re-run after the registry fix: the complete suite (only the two named files were re-run).
- Browser: Playwright `61-a06-business-scope` 14/14 after the lint-driven hook rename (desktop + 375px, fresh seeded loopback DB). `npx tsc --noEmit` clean; `npx prisma validate` valid; `npm run build` exit 0; `lint:ratchet` PASS (0 changed-file errors).
- Raw lint baseline comparison: `eslint .` reports 1,741 errors / 832 warnings; a per-file split against `git diff origin/main...HEAD` shows 0 errors and 11 warnings in the 103 files this branch changes and all 1,741 errors in files unchanged from main — so no error is candidate-introduced and the errors are, by construction, identical to main's. (A full run on a clean checkout of main was not performed; the per-file argument relies on lint results being file-local.)
