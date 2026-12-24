# API routes without `withCanonicalEnforcement` — classification (PPA surface inventory, 2026-12-21)

Source: `docs/opsiq/status/SURFACE_INVENTORY.json` (`canonicalWrapper: false`, 49 of 569 routes). Method: each route file read for its
actual guard (not assumed). Classification is by mechanism; **no route is auto-classified as a defect or as safe**. "Verified" = guard
identifier present in the route file AND behaviour read; "REVIEW" = an advisory item for the owner/hostile audit, not a confirmed defect.
Evidence level: IMPLEMENTED_UNVERIFIED (static read only; no live request was sent — no authenticated environment exists yet, see PPA decision package).

| Class | Routes | Exposure | Auth mechanism (alternative to the wrapper) | Tenant scope | Validation / rate limit | Status |
|---|---|---|---|---|---|---|
| A. Pre-authentication flows | `auth/login`, `accept-invite`, `forgot-password`, `reset-password`, `verify-email`, `resend-verification`, `mfa/verify`, `mfa/passkey/options`, `mfa/passkey/verify`, `sso/start`, `sso/callback` | public by necessity | credential/token/challenge proof in the request itself; dedicated services | derived from the proven identity, not request input | `rateLimit` present in every file; Zod on body routes | Verified by read; per-route abuse tests exist under `src/__tests__/auth*` (not re-run here) |
| B. Public intake | `privacy-requests` (POST), `product-events` (POST), `auth/beta-status` (GET) | public | none by design | none (privacy request carries its own subject lookup) | Zod + rate limit on the two POSTs; `beta-status` has neither (read-only flag) | REVIEW: `beta-status` unauthenticated read of a feature flag (low) |
| C. Machine read API | `agent/owner/[resource]` | external agent | revocable, expiring, sha256-hashed bearer token with resource allowlist (`authenticateOwnerReadToken`) | workspace taken from the token | rate limit; allowlisted read resources only | Verified by read |
| D. Platform probes | `health`, `liveness`, `readiness`, `startup`, `internal/startup`, `internal/build-info` | public | none | n/a | none | REVIEW (low): `health` and `build-info` publish the public commit SHA/environment (open repository, deliberate: release automation proves what is served); `startup`/`readiness` expose migration/DB readiness booleans and pending-migration data — confirm `pending_migrations` content is non-sensitive |
| E. Ops diagnostics | `ops/errors`, `ops/metrics`, `ops/readiness`, `ops/runtime` | operator | `verifyDiagnosticKeyFromRequest` (timing-safe), unauthenticated callers get 404 | process-wide, not tenant data | n/a | Verified by read |
| F. Internal proof/debug routes | `internal/debug-engagements-p2007`, `debug-engagements-prisma`, `demo-engagement-proof`, `demo-permission-proof`, `engagement-dashboard-route-proof`, `engagement-drift-route-proof`, `engagements-api-runtime-trace`, `engagements-route-proof`, `login-diagnostic`, `owner-dashboard-runtime-proof`, `signup-owner-permission-proof`, `signup-proof`, `smoke-cleanup` (DELETE) | operator | diagnostic key (timing-safe), 404 masking; `smoke-cleanup` additionally `isNonProductionEnvironment` | read/write fixtures by workspace argument | n/a | REVIEW (medium, advisory): 13 diagnostic/proof routes ship in the production bundle behind one shared secret; `smoke-cleanup` performs deletes. Not a confirmed defect (key + 404 masking + non-prod gate present) but the blast radius of one leaked diagnostic key is large; candidate for removal from production or per-route environment gating — owner/hostile-audit decision |
| G. Scheduler / internal jobs | `internal/cron/scheduler`, `internal/reassessment-scan`, `internal/finance-learning-reconcile` | platform cron / caller scheduler | strong bearer secret compared server-side (`CRON_SECRET` / caller token) | per-workspace iteration inside the service | n/a | Verified by read (`reassessment-scan` bearer check read; scheduler has cron secret + signature check) |
| H. Provider webhooks | `webhooks/stripe`, `paddle`, `quickbooks`, `resend` | provider | signature verification (`sig` present in every file) | workspace resolved from the verified payload | Zod | Verified by read; billing webhooks stay billing-inactive under RELEASE_HOLD |
| I. SCIM | `scim/v2/Users`, `Users/[userId]`, `ServiceProviderConfig` | IdP | `withScim` (bearer SCIM token) | workspace from the token | Zod; POST provisioning deliberately returns 501 (invitation only) | Verified by read |
| J. Disabled | `decisions/submit-external` | none | `withEnforcement` wrapper that always throws "Endpoint disabled" | n/a | n/a | Verified: permanently disabled (2026-05-02) after the CRITICAL unauthenticated-submission finding |

## Open items (registered, none self-closed)
- PPA-API-01 (REVIEW, medium advisory): class F production exposure and single shared diagnostic key.
- PPA-API-02 (REVIEW, low): class D public disclosure content (`pending_migrations`, commit SHA).
- PPA-API-03 (REVIEW, low): `auth/beta-status` has no rate limit.
- PPA-API-04: class A/H/I need LIVE request tests in the authenticated acceptance environment (HTTP-level 401/403/404/429 matrices); static read only so far.

# Pages with no static-literal link (74) — classification

Method: for each of the 74, a repository-wide literal search (source and templates, excluding the page itself) for the route's static
path. A hit means "referenced somewhere (navigation config, template literal, redirect, router push, email link)" and is **advisory**,
not an orphan: the static-link scan cannot see computed links. Zero hits means **orphan candidate** (confirmed reachable only by typing the URL).
Evidence level: IMPLEMENTED_UNVERIFIED (static; reachability in a running app is browser-acceptance work, PPA flow coverage).

- Referenced by some literal (advisory, not orphan): 56 of 74 by the strict static-path search; the remaining 18 were re-searched by last static
  segment because their links are template literals over dynamic ids (e.g. `/engagements/${id}/evidence`); 13 of those 18 have literal hits.
- **Orphan candidates with zero references anywhere in `src` (5):**
  - `/owner/my-actions` — **the delegated worker's own action page** (exercised by browser flow 61 via direct `goto`, no navigation link): a package worker cannot reach their work by navigating. Product defect candidate PPA-UX-01 (relates to UX-W1/W2/W3, high for the delegation promise).
  - `/my-decisions`, `/settings/sessions` (7 lines, likely a thin wrapper), `/dashboard/onboarding` (336 lines), `/deliverables/[deliverableId]` — either deliberately entered by emailed/deep link (to be confirmed) or dead surfaces; owner/product decision, not auto-removed.
- Not classified as defects: the 13 remaining dynamic-id pages; they require a runtime link check in the authenticated acceptance run.
