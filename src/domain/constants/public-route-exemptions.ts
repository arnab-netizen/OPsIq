/**
 * Public Route Exemption Registry
 *
 * Explicit whitelist of routes that may operate without authentication.
 * All other routes MUST enforce authentication.
 *
 * Categories:
 * - HEALTH: Health check, readiness, liveness probes
 * - STARTUP: Application startup verification
 * - PUBLIC: Explicitly public API endpoints (branded/marketed as such)
 * - WEBHOOK_SIGNED: Webhook routes with mandatory signature verification
 * - RETIRED: Permanently retired endpoints that answer 410 and perform no work
 */

export const PUBLIC_ROUTE_EXEMPTIONS = {
  HEALTH: [
    "/api/health",
    "/api/readiness",
    "/api/liveness",
  ],
  STARTUP: [
    "/api/startup",
    "/api/internal/startup",
  ],
  OPS: [
    "/api/ops/errors",
    "/api/ops/metrics",
    "/api/ops/readiness",
    "/api/ops/runtime",
  ],
  INTERNAL_DIAGNOSTIC: [
    "/api/internal/build-info", // Release provenance - owner decision F08 (2026-12-23): anonymous, exact commit SHA + normalised environment ONLY
    "/api/internal/debug-engagements-p2007", // Debug proof endpoint
    "/api/internal/debug-engagements-prisma", // Debug proof endpoint
    "/api/internal/demo-engagement-proof", // Demo proof endpoint
    "/api/internal/demo-permission-proof", // Demo proof endpoint (protected via OPSIQ_DIAGNOSTIC_KEY)
    "/api/internal/engagement-dashboard-route-proof", // Proof endpoint
    "/api/internal/engagement-drift-route-proof", // Proof endpoint
    "/api/internal/engagements-api-runtime-trace", // Runtime trace endpoint
    "/api/internal/engagements-route-proof", // Proof endpoint
    "/api/internal/login-diagnostic", // Diagnostic endpoint
    "/api/internal/owner-dashboard-runtime-proof", // Runtime proof endpoint
    "/api/internal/signup-owner-permission-proof", // Signup permission proof endpoint
    "/api/internal/signup-proof", // Signup proof endpoint
  ],
  // NOTE (open-beta hardening audit): these three route NAMES suggest they
  // bypass auth entirely ("workspace context provided by caller"). They do
  // not. All three are wrapped in withCanonicalEnforcement({ requireWorkspace:
  // true, requireCapabilities: [...] }); workspaceId is resolved exclusively
  // from the caller's own DB-verified workspace membership inside
  // canonical-route-enforcement.ts, never from a query param, request body,
  // or header (confirmed by direct code reading during the open-beta hostile
  // audit). They remain listed here only because they legitimately do not
  // need the FULL session-auth marker set the route-scanner greps for beyond
  // withCanonicalEnforcement itself; kept as a category so a future removal
  // of withCanonicalEnforcement from any of the three is still visible as a
  // deliberate registry edit, not a silent regression.
  PUBLIC: [
    "/api/public/actions",
    "/api/public/engagements",
    "/api/public/kpis",
  ],
  AUTH: [
    "/api/auth/login", // User login - credentials validated instead of auth token
    "/api/auth/logout", // Logout - accepts both authenticated and unauthenticated
    "/api/auth/signup", // User signup - public registration endpoint, no auth required
    "/api/auth/forgot-password", // Password-reset request - public and enumeration-resistant by design (the caller isn't logged in)
    "/api/auth/reset-password", // Password-reset redemption - authorized by the single-use, hashed, expiring reset token, not session auth
    "/api/auth/sso/start", // OIDC SSO step 1 - redirect only; nothing is revealed about workspaces without SSO
    "/api/auth/sso/callback", // OIDC SSO step 2 - authorized by single-use state + verified ID token; existing active members only
    "/api/agent/owner/[resource]", // Read-only agent access - authorized by a revocable, expiring, sha256-hashed, workspace-scoped bearer token with an allowlisted resource scope
    "/api/scim/v2/ServiceProviderConfig", // SCIM capability document - same bearer-token authorization as the other SCIM routes
    "/api/scim/v2/Users", // SCIM 2.0 deprovisioning for an identity provider - authorized by a per-workspace sha256-hashed bearer token
    "/api/scim/v2/Users/[userId]", // SCIM 2.0 member read/deactivate/offboard - authorized by a per-workspace sha256-hashed bearer token
    "/api/auth/mfa/passkey/options", // Passkey assertion options - authorized by the single-use, attempt-capped login challenge
    "/api/auth/mfa/passkey/verify", // Passkey second sign-in step - authorized by the login challenge plus a cryptographic WebAuthn assertion
    "/api/auth/mfa/verify", // Second sign-in step - authorized by the single-use, 5-minute, attempt-capped login challenge, not session auth
    "/api/auth/accept-invite", // Team-invitation redemption - authorized by the single-use, hashed, expiring invitation token, not session auth
    "/api/auth/beta-status", // Display-only: whether public registration is open. Carries no authority — signup independently re-checks the flag server-side
    "/api/auth/verify-email", // Email-verification redemption - authorized by the single-use, hashed, expiring verification token, not session auth
    "/api/auth/resend-verification", // Verification-resend request - public and enumeration-resistant by design, rate-limited per IP and email
    "/api/product-events", // Anonymous, name-only funnel beacon (closed allowlist, no payload, no identity); per-IP and global write caps
  ],
  WEBHOOK_SIGNED: [
    "/api/webhooks/stripe", // Signature verification is mandatory
    "/api/webhooks/resend", // HMAC-SHA256 (svix) signature verification — fail-closed when RESEND_WEBHOOK_SECRET unset
    "/api/webhooks/paddle", // HMAC-SHA256 Paddle-Signature verification + timestamp tolerance — fail-closed when PADDLE_WEBHOOK_SECRET unset
    "/api/webhooks/quickbooks", // HMAC-SHA256 intuit-signature verification (constant time) — fail-closed when QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN unset; trigger-only
  ],
  PRIVACY: [
    // A user filing a privacy request (access/export, deletion, correction) may be
    // locked out of their account — this cannot require a session. Public and
    // enumeration-resistant by design, rate-limited per IP and email, same pattern
    // as the AUTH category's forgot-password/resend-verification routes.
    "/api/privacy-requests",
    // Controlled-beta homepage capture: a visitor requesting beta access has no
    // account yet by definition, so this cannot require a session either. Same
    // public/enumeration-resistant/rate-limited-per-IP-and-email shape as
    // /api/privacy-requests above.
    "/api/beta-requests",
  ],
  SCHEDULER_TOKEN: [
    // Not session-auth: authorized by a strong SCHEDULER_INTERNAL_TOKEN (constant-time
    // compared, fail-closed / disabled when the token is unset). Invoked by the caller's scheduler.
    "/api/internal/reassessment-scan",
    "/api/internal/cron/scheduler", // Vercel Cron — authorized by CRON_SECRET bearer token (Vercel injects)
    "/api/internal/finance-learning-reconcile", // Authorized by SCHEDULER_INTERNAL_TOKEN (same pattern as reassessment-scan)
  ],
  RETIRED: [
    // Permanently retired (2026-05-02 security closure): answers 410 Gone, reads no request data, touches no database.
    "/api/decisions/submit-external",
  ],
  DIAGNOSTIC_KEY: [
    // Authorized by OPSIQ_DIAGNOSTIC_KEY header; disabled in production.
    "/api/internal/smoke-cleanup", // Smoke test cleanup — dev/test only, returns 404 in production
  ],
} as const;

export const EXEMPTION_REASONS = {
  "/api/decisions/submit-external": "Permanently retired endpoint: always 410 Gone with a fixed body; reads no request data, creates nothing, performs no work. Never reactivated (see the 2026-05-02 closure of the unauthenticated workspace-by-slug submission vulnerability)",
  "/api/health": "Health check endpoint for load balancers and monitoring",
  "/api/readiness": "Kubernetes readiness probe - no auth required",
  "/api/liveness": "Kubernetes liveness probe - no auth required",
  "/api/startup": "Application startup initialization - internal only",
  "/api/internal/startup": "Internal startup verification - system initialization endpoint",
  "/api/ops/errors": "Internal operations endpoint - error tracking and diagnostics",
  "/api/ops/metrics": "Internal operations endpoint - system metrics collection",
  "/api/ops/readiness": "Internal operations endpoint - readiness status for observability",
  "/api/ops/runtime": "Internal operations endpoint - runtime state for diagnostics",
  "/api/public/actions": "Public API - requires session auth + DB-verified workspace membership + ACTION_VIEW capability via withCanonicalEnforcement; workspaceId is server-derived, never caller-supplied. Listed for registry completeness, not because it bypasses auth.",
  "/api/public/engagements": "Public API - requires session auth + DB-verified workspace membership + ENGAGEMENT_VIEW capability via withCanonicalEnforcement; workspaceId is server-derived, never caller-supplied. Listed for registry completeness, not because it bypasses auth.",
  "/api/public/kpis": "Public API - requires session auth + DB-verified workspace membership + KPI_VIEW capability via withCanonicalEnforcement; workspaceId is server-derived, never caller-supplied. Listed for registry completeness, not because it bypasses auth.",
  "/api/auth/login": "User authentication endpoint - validates credentials instead of auth token",
  "/api/auth/logout": "Session termination - accepts both authenticated and unauthenticated requests",
  "/api/auth/signup": "User signup endpoint - public registration, no auth required; refuses when PUBLIC_BETA_ENABLED is not \"true\"",
  "/api/auth/forgot-password": "Password-reset request endpoint - public and enumeration-resistant by design (a locked-out user isn't logged in); rate-limited per IP and email",
  "/api/auth/sso/start": "Starts workspace OIDC sign-in: redirects to the configured identity provider with PKCE/state/nonce; rate-limited per address; unknown workspace and disabled SSO are indistinguishable",
  "/api/auth/sso/callback": "Completes OIDC sign-in: single-use state, PKCE, signature/iss/aud/nonce/exp/email_verified checks; signs in only an existing active member of the workspace (no account creation); rate-limited; one generic failure",
  "/api/agent/owner/[resource]": "Secure READ-ONLY agent access to existing governed owner read resources (priorities, alerts) - bearer-token authenticated (sha256 at rest, workspace taken only from the token, mandatory expiry, revocable, creator must remain an active owner/admin), per-resource scope allowlist, rate-limited per address, every read audited; GET only - no write verbs exist",
  "/api/scim/v2/ServiceProviderConfig": "Static SCIM capability document (deprovisioning only; no create, bulk, sort or password change) - bearer-token authenticated, rate-limited",
  "/api/scim/v2/Users": "SCIM 2.0 member list for an identity provider - bearer-token authenticated (sha256 at rest, workspace-scoped, revocable, attributable to an active owner/admin); rate-limited per address; POST is refused (provisioning is by invitation)",
  "/api/scim/v2/Users/[userId]": "SCIM 2.0 member read, deactivate (PATCH active) and offboard (DELETE) - bearer-token authenticated and workspace-scoped; runs through the employee-lifecycle service (atomic, session-revoking, audited, sole-owner guarded)",
  "/api/auth/mfa/passkey/options": "Passkey assertion options for the second sign-in step - requires a live single-use login challenge issued after a verified password; rate-limited per IP; reveals nothing for an unknown or expired challenge",
  "/api/auth/mfa/passkey/verify": "Passkey second sign-in step - authorized by the single-use sha256-hashed login challenge plus a WebAuthn assertion verified against the stored public key (origin-bound, user-verified, counter-checked); attempts capped per challenge and rate-limited per IP",
  "/api/auth/mfa/verify": "Second step of sign-in - authorized by the single-use, sha256-hashed, 5-minute login challenge issued after a verified password; attempts capped per challenge and rate-limited per IP; issues the session only after a valid TOTP or recovery code",
  "/api/auth/accept-invite": "Team-invitation redemption endpoint - authorized by the single-use, sha256-hashed, 7-day-expiring invitation token from the emailed link, not session auth; rate-limited per IP; grants only a least-privilege workspace role",
  "/api/auth/reset-password": "Password-reset redemption endpoint - authorized by the single-use, sha256-hashed, 1-hour-expiring reset token from the emailed link, not session auth; rate-limited per IP",
  "/api/auth/beta-status": "Display-only open-beta flag read - carries no authority, signup independently re-checks the flag server-side",
  "/api/auth/verify-email": "Email-verification redemption endpoint - authorized by the single-use, sha256-hashed, 7-day-expiring verification token from the emailed link, not session auth; rate-limited per IP",
  "/api/product-events": "Anonymous name-only funnel beacon from the public site - closed two-name allowlist, no payload or identity, size-limited, per-IP and global write-capped, always answers 204",
  "/api/auth/resend-verification": "Verification-resend request endpoint - public and enumeration-resistant by design; rate-limited per IP and email",
  "/api/webhooks/stripe": "Webhook with mandatory HMAC-SHA256 signature verification - Stripe signature validates request legitimacy",
  "/api/webhooks/paddle": "Billing webhook with mandatory HMAC-SHA256 Paddle-Signature verification + timestamp tolerance - fail-closed when PADDLE_WEBHOOK_SECRET unset; tenant resolved from persisted provider ids, never from the caller",
  "/api/webhooks/quickbooks": "QuickBooks Online webhook with mandatory HMAC-SHA256 intuit-signature verification - fail-closed when QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN unset; payload is a trigger only (realm ids), never financial data; unknown companies are acknowledged identically",
  "/api/webhooks/resend": "Email webhook with HMAC-SHA256 (svix) signature verification + timestamp tolerance - fail-closed when RESEND_WEBHOOK_SECRET unset",
  "/api/privacy-requests": "Privacy request (access/export, deletion, correction) endpoint - public and enumeration-resistant by design (a locked-out user isn't authenticated); rate-limited per IP and email",
  "/api/beta-requests": "Controlled-beta access request endpoint - public and enumeration-resistant by design (a visitor requesting beta access has no account yet); rate-limited per IP and email",
  "/api/internal/cron/scheduler": "Vercel Cron endpoint - authorized by CRON_SECRET bearer token injected by Vercel, fail-closed when unset",
  "/api/internal/smoke-cleanup": "Smoke test cleanup - authorized by OPSIQ_DIAGNOSTIC_KEY, returns 404 in production (never exposed publicly)",
  "/api/internal/reassessment-scan": "Scheduler endpoint authorized by SCHEDULER_INTERNAL_TOKEN (constant-time compare, fail-closed when unset) instead of session auth",
  "/api/internal/finance-learning-reconcile": "Scheduler endpoint authorized by SCHEDULER_INTERNAL_TOKEN (constant-time compare, fail-closed when unset) instead of session auth",
  "/api/internal/build-info": "Release provenance probe consumed by exact-SHA release and acceptance gates. Owner decision F08 (2026-12-23): anonymous disclosure of the exact deployed commit SHA and a normalised environment classification ONLY; no other field is authorised; missing/invalid provenance answers 503 (never a fabricated identity); never cached. Independent deployment identity remains the authenticated hosting-provider API; the two must agree. Review if repository visibility, infrastructure or security requirements change. Not an A-01 closure",
  "/api/internal/debug-engagements-p2007": "Internal debug and proof endpoint - development and testing only",
  "/api/internal/debug-engagements-prisma": "Internal debug and proof endpoint - development and testing only",
  "/api/internal/demo-engagement-proof": "Internal demo proof endpoint - proves engagement lifecycle in deployed runtime",
  "/api/internal/demo-permission-proof": "Internal demo proof endpoint - proves permission resolution (protected via OPSIQ_DIAGNOSTIC_KEY)",
  "/api/internal/engagement-dashboard-route-proof": "Internal proof endpoint - demonstrates engagement dashboard route execution",
  "/api/internal/engagement-drift-route-proof": "Internal proof endpoint - demonstrates engagement drift detection",
  "/api/internal/engagements-api-runtime-trace": "Internal runtime trace endpoint - API execution tracing",
  "/api/internal/engagements-route-proof": "Internal proof endpoint - demonstrates engagements route execution",
  "/api/internal/login-diagnostic": "Internal diagnostic endpoint - login flow investigation",
  "/api/internal/owner-dashboard-runtime-proof": "Internal proof endpoint - demonstrates owner dashboard runtime behavior",
  "/api/internal/signup-owner-permission-proof": "Internal proof endpoint - demonstrates signup permission granting",
  "/api/internal/signup-proof": "Internal proof endpoint - demonstrates signup flow execution",
} as const;

export function isPublicRouteExempted(path: string): boolean {
  const allExempted = Object.values(PUBLIC_ROUTE_EXEMPTIONS).flat() as string[];
  return allExempted.includes(path);
}

export function getExemptionReason(path: string): string | undefined {
  return EXEMPTION_REASONS[path as keyof typeof EXEMPTION_REASONS];
}
