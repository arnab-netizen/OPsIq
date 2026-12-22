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
| sales, operations, finance, execution | GUARDED | `owner-<page>-business-switch-race.test.tsx`, inline-action and safe-error tests |
| strategy, recovery, marketing, cashflow | GUARDED | `*-page-empty-state-gating.test.tsx` |
| tasks | GUARDED | `owner-tasks-request-race.test.tsx` |
| procurement, marketing/campaigns | GUARDED | page tests, including per-business draft isolation and restore |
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
