/**
 * SECURITY: This endpoint is DISABLED.
 *
 * CRITICAL VULNERABILITY: This route previously allowed unauthenticated users to:
 * - Submit decisions to any workspace by slug
 * - Create new user accounts and auto-join workspaces
 * - Bypass all authentication and authorization controls
 * - Corrupt data across multi-tenant boundaries
 *
 * STATUS: Endpoint permanently disabled (2026-05-02).
 *
 * If legitimate external decision submission is required, reimplement with:
 * - API key authentication (via headers, not request body)
 * - Workspace mapped from API key, not from request
 * - System actor for decision creation (no user auto-creation)
 * - Signature verification or HMAC authentication
 * - Rate limiting and abuse detection
 * - Audit trail of all submissions
 *
 * See: AUTH_ADVERSARIAL_REPORT.md - CRITICAL VULN #1
 */

/**
 * RETIRED CONTRACT (A08-F09): HTTP 410 Gone for the methods it ever exposed (GET, POST). The endpoint is permanently retired and intentionally says
 * so; it is not a server fault (it previously threw and surfaced as HTTP 500, raising error alerts on every probe). The
 * handler reads no request data, touches no database, creates no user and mutates nothing. It needs no authentication
 * because it discloses nothing and performs nothing.
 */
const retired = (): Response => Response.json({ error: "This endpoint has been retired." }, { status: 410, headers: { "cache-control": "no-store" } });

export const POST = retired;
export const GET = retired;
