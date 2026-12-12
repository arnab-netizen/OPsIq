import {
  db,
  getDbInstance,
  getRawPool,
  withRawStatementTimeout,
  withRawStatementTimeoutWorstCaseMs,
} from "@/lib/db";
import type { Prisma, UserRoleAssignment, EngagementMembership } from "@/generated/prisma/client";
import { UnauthorizedError } from "@/infra/errors";
import type { PolicyContext } from "@/policies/capability-check";
import type { RoleName } from "@/domain/constants/roles";
import type { CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { cookies } from "next/headers";
import type { SessionFact, PolicyFact } from "@/lib/canonical-auth-facts";
import { buildSessionFact, buildPolicyFact } from "@/lib/canonical-auth-facts";
import { checkShadowRead } from "@/lib/runtime-shadow-read-enforcer";

import { sessionLookupKeys } from "@/services/auth/session-token";

const SESSION_COOKIE_NAME = "opsiq_session";
const SESSION_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Database-enforced bound for the session-lookup query below. Postgres
 * cancels the statement itself if exceeded, so a stalled connection can
 * never hold the shared pool's sole connection (max: 1) indefinitely — see
 * withRawStatementTimeout() in src/lib/db.ts.
 */
export const SESSION_STATEMENT_TIMEOUT_MS = 4000;

/**
 * F-PROD-STARTUP-COLDSTART second-mechanism forensic: getSession() no longer
 * goes through Prisma's interactive $transaction() (withStatementTimeout()) —
 * a per-caller audit found no multi-statement atomicity, snapshot, or
 * row-lock requirement for its single findUnique-with-join read (session
 * revocation/expiry are always separate prior-or-subsequent writes, never
 * expected to be observed atomically with this read; workspace resolution
 * always runs as its own later, independent query). It now uses
 * withRawStatementTimeout() — a raw pg client, inside its own explicit
 * BEGIN/SET LOCAL/COMMIT-or-ROLLBACK (F-PGBOUNCER-TXN-SAFETY, src/lib/db.ts)
 * — matching claimStartup()/checkDatabase()/checkMigrationReadiness(). This
 * outer JS-side race is a pure defensive backstop: it MUST stay longer than
 * withRawStatementTimeout()'s own real worst case
 * (withRawStatementTimeoutWorstCaseMs(), which already accounts for that
 * primitive's own two internal client-side backstops), so it can only ever
 * fire after the inner bound would already have settled — this is a read,
 * so there is no orphaned-write risk from the outer race abandoning the
 * caller either way, but a pure backstop that can never actually fire
 * first is strictly simpler to reason about than one that could. Derived
 * from the shared formula, not a hand-rolled copy, so the two can never
 * silently drift back out of sync the way an earlier version of this fix
 * did twice (caught by santa-loop adversarial review both times).
 */
export const SESSION_QUERY_TIMEOUT_MS = withRawStatementTimeoutWorstCaseMs(SESSION_STATEMENT_TIMEOUT_MS) + 3000;

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string | null;
  isActive: boolean;
}

export interface SessionInfo {
  user: AuthenticatedUser;
  sessionId: string;
  expiresAt: Date;
}

/**
 * PHASE A: Legacy Auth System - Now Pure Data Providers
 *
 * As of PHASE A, the legacy auth system is being transitioned to pure data providers.
 * All auth semantic decisions (status codes, error types, flow control) have moved to:
 * - Canonical wrapper: src/lib/canonical-route-enforcement.ts
 * - Facts system: src/lib/canonical-auth-facts.ts
 *
 * Legacy helpers still exist for backward compatibility and as data sources.
 * New code should use the facts-based functions instead of throwing versions.
 *
 * Throwing versions (requireSession, requirePolicyContext, etc.) will be deprecated
 * after PHASE F when legacy is fully stripped down.
 */

interface RawSessionRow {
  session_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  user_id: string;
  user_email: string;
  user_name: string | null;
  user_is_active: boolean;
}

/**
 * F-AUTH-ROOT-SINGLE-TX: the single reusable session-lookup primitive. Both getSession() (via its
 * own raw pg client, bounded by withRawStatementTimeout()) and the authenticated-root single
 * transaction (via its Prisma TransactionClient, bounded by its own maxWait/timeout/statement_timeout
 * — see root-redirect.service.ts) run this EXACT SQL text and the EXACT revoked/expiry/active checks
 * through sessionInfoFromRow() below, so the two callers can never silently drift on authorization
 * semantics despite using different execution primitives (raw pg vs. Prisma transaction client).
 */
export const SESSION_LOOKUP_SQL = `SELECT s.id AS session_id, s.expires_at, s.revoked_at,
                    u.id AS user_id, u.email AS user_email, u.name AS user_name, u.is_active AS user_is_active
             FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token = ANY($1::text[])`;

/** Pure: the single authoritative revoked/expiry/active-user decision, shared by every session-lookup caller. */
function sessionInfoFromRow(row: RawSessionRow | undefined): SessionInfo | null {
  if (!row) return null;
  if (row.revoked_at) return null;
  if (row.expires_at < new Date()) return null;
  if (!row.user_is_active) return null;
  return {
    user: {
      id: row.user_id,
      email: row.user_email,
      name: row.user_name,
      isActive: row.user_is_active,
    },
    sessionId: row.session_id,
    expiresAt: row.expires_at,
  };
}

/**
 * F-AUTH-ROOT-SINGLE-TX: session validation through an already-open Prisma transaction client —
 * for the authenticated-root single-transaction path only (root-redirect.service.ts). Runs the SAME
 * SESSION_LOOKUP_SQL and sessionInfoFromRow() checks getSession() itself uses; the caller's own
 * transaction-level `SET LOCAL statement_timeout` bounds this statement server-side, exactly as
 * withRawStatementTimeout() bounds getSession()'s own raw-pg read. Does not call cookies() or
 * getRawPool() — the caller already resolved the token and already holds the transaction client.
 */
export async function validateSessionTokenInTransaction(
  tx: { $queryRawUnsafe: <T>(query: string, ...values: unknown[]) => Promise<T> },
  token: string
): Promise<SessionInfo | null> {
  const rows = await tx.$queryRawUnsafe<RawSessionRow[]>(SESSION_LOOKUP_SQL, sessionLookupKeys(token));
  return sessionInfoFromRow(rows[0]);
}

export async function getSession(): Promise<SessionInfo | null> {
  // PHASE F: Check for shadow reads after snapshot finalized
  checkShadowRead("getSession");

  // F-ROOT-ROUTE-300S: cookie is read BEFORE any DB initialization. A request
  // with no session cookie (every anonymous visitor, including the public
  // landing page) has no session to look up, so it must never pay for pool
  // construction/connection at all -- getRawPool() below is a raw pg.Pool
  // accessor used only by the query that follows, not a general "warm the db
  // Proxy" call: db.ts's exported `db` Proxy already lazily self-initializes
  // on first property access for any OTHER caller that needs it.
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (!sessionToken) return null;

  // CRITICAL: Ensure database is initialized before the session-lookup query below.
  const pool = await getRawPool();

  // P0-15 forensic finding: this was the one real, user-facing DB query on
  // the root cold-start path with no bespoke timeout and no error handling —
  // a slow/failed Neon connection here rode the raw pg.Pool 90s ceiling and
  // then surfaced as an unhandled render exception. Bounded + caught here,
  // exactly like every other DB-backed probe already does, with the SAME
  // fallback this function already uses for "no valid session found": null.
  // This is a fail-CLOSED change, not fail-open — a DB failure can only ever
  // produce the same "not authenticated" outcome this function already
  // returns for a missing/expired/revoked/inactive session; it can never
  // produce an authenticated result. No new security state is introduced.
  //
  // F-PROD-STARTUP-COLDSTART second-mechanism forensic: this single
  // findUnique-with-join read no longer runs inside a Prisma interactive
  // transaction — see withRawStatementTimeout()'s own doc comment and
  // SESSION_QUERY_TIMEOUT_MS above for why. The single-statement JOIN below
  // is the exact equivalent of the prior `session.findUnique({ include:
  // { user: true } })`.
  let row: RawSessionRow | undefined;
  try {
    const result = await Promise.race([
      withRawStatementTimeout(
        pool,
        SESSION_STATEMENT_TIMEOUT_MS,
        (client) => client.query<RawSessionRow>(SESSION_LOOKUP_SQL, [sessionLookupKeys(sessionToken)]),
        "getSession"
      ),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Session lookup timed out after ${SESSION_QUERY_TIMEOUT_MS}ms`)), SESSION_QUERY_TIMEOUT_MS)
      ),
    ]);
    row = result.rows[0];
  } catch {
    // Transient/timeout/connection failure: treat exactly like "no session
    // found" below. Never inferred as authenticated.
    return null;
  }

  return sessionInfoFromRow(row);
}

export async function requireSession(workspaceId?: string): Promise<SessionInfo> {
  // PHASE F: Check for shadow reads after snapshot finalized
  checkShadowRead("requireSession");

  const session = await getSession();
  if (!session) {
    throw new UnauthorizedError("Valid session required");
  }
  return session;
}

export async function getPolicyContext(workspaceId?: string): Promise<PolicyContext | null> {
  // PHASE F: Check for shadow reads after snapshot finalized
  checkShadowRead("getPolicyContext");

  const session = await getSession();
  if (!session) return null;

  return getPolicyContextForSession(session, workspaceId);
}

/**
 * The four reads below run as plain Prisma ORM calls with NO statement_timeout of their own --
 * unlike getSession()'s own raw-SQL read. Any bound comes only from whatever `client` the caller
 * passes: getPolicyContextForSession() passes the plain `db` singleton (so getPolicyContext() and
 * every other caller through it stays genuinely unbounded, its EXACT pre-existing behavior --
 * santa-loop review finding: a now-removed `options.statementTimeoutMs` opt-in bounded
 * alternative, runPolicyContextReadsRaw(), was added for the root route's OLD multi-domain
 * implementation and had no other caller left once the root route moved to the single-transaction
 * path below -- deleted as dead code rather than kept untested); the authenticated-root single
 * transaction (root-redirect.service.ts) passes its own TransactionClient instead, which DOES run
 * these reads under its 2s `SET LOCAL statement_timeout` -- a bound this function neither knows
 * about nor sets itself.
 *
 * F-AUTH-ROOT-SINGLE-TX: exported so the authenticated-root single transaction
 * (root-redirect.service.ts) can reuse this EXACT canonical policy logic through its own
 * Prisma TransactionClient, rather than maintaining a second policy implementation.
 */
export async function runPolicyContextReads(
  client: Pick<Prisma.TransactionClient, "workspaceMembership" | "userRoleAssignment" | "engagementMembership">,
  session: SessionInfo,
  workspaceId: string | undefined
): Promise<PolicyContext | null> {
  // If no explicit workspace provided, use user's first workspace membership
  let resolvedWorkspaceId = workspaceId;
  if (!resolvedWorkspaceId) {
    const membership = await client.workspaceMembership.findFirst({
      where: { userId: session.user.id, isActive: true },
      // M6: full deterministic order (workspaceId tiebreaker) so this matches the canonical wrapper's
      // workspace derivation exactly — a same-addedAt tie must resolve to the same workspace in both.
      orderBy: [{ addedAt: "asc" }, { workspaceId: "asc" }],
      // Phase 5C: select ONLY the column consumed (workspaceId). A bare/default select reads EVERY
      // workspace_memberships column, so under production schema drift (a newer nullable column missing
      // from the deployed DB — e.g. columns added by 20260625120000_owner_mode_execution_tables) Prisma
      // throws P2022 and every owner-facing route that resolves policy 500s. Narrowing is drift-safe and
      // behavior-preserving: only workspaceId is used below.
      select: { workspaceId: true },
    });
    resolvedWorkspaceId = membership?.workspaceId;
  }

  // Cannot determine policy without workspace scope
  if (!resolvedWorkspaceId) return null;

  // Verify user has membership in the target workspace
  const membership = await client.workspaceMembership.findUnique({
    where: { workspaceId_userId: { workspaceId: resolvedWorkspaceId, userId: session.user.id } },
    // Phase 5C: select ONLY isActive and role (the fields consumed). A default select would read
    // every workspace_memberships column and 500 under schema drift; this narrow read is
    // drift-safe and behavior-preserving. `role` is added here (same query, no extra round trip)
    // so PolicyContext.workspaceRole can narrow ADMIN_OR_PORTFOLIO_MANAGER's self-serve-owner
    // capability set -- see capability-check.ts's OWNER_SCOPED_CAPABILITIES.
    select: { isActive: true, role: true },
  });

  if (!membership || !membership.isActive) return null;

  const [roleAssignments, engagementMemberships] = await Promise.all([
    client.userRoleAssignment.findMany({
      where: {
        userId: session.user.id,
        isActive: true,
        revokedAt: null,
        scope: "workspace",
        scopeId: resolvedWorkspaceId,
      },
    }),
    client.engagementMembership.findMany({
      where: {
        userId: session.user.id,
        isActive: true,
        engagement: { workspaceId: resolvedWorkspaceId },
      },
    }),
  ]);

  return {
    userId: session.user.id,
    roles: roleAssignments.map((ra: UserRoleAssignment) => ({
      role: ra.role as RoleName,
      scope: ra.scope,
      scopeId: ra.scopeId,
    })),
    engagementMemberships: engagementMemberships.map((em: EngagementMembership) => ({
      engagementId: em.engagementId,
      role: em.role as RoleName,
    })),
    workspaceRole: membership.role,
  };
}

// santa-loop review finding: the raw-SQL bounded alternative to runPolicyContextReads() that used
// to live here (runPolicyContextReadsRaw(), its four Raw*Row row types, and
// GetPolicyContextForSessionOptions.statementTimeoutMs) was added for the authenticated root
// route's OLD multi-domain implementation and had no other caller. The root route now runs
// runPolicyContextReads() directly through its own single bounded transaction (see
// root-redirect.service.ts) instead of through getPolicyContextForSession() at all, so this file
// deleted the dead raw-SQL path rather than leave it untested and unreachable.

/**
 * F-AUTH-ROOT-FAST-FAIL: identical to getPolicyContext() except it takes an
 * ALREADY-validated SessionInfo instead of calling getSession() itself.
 * getPolicyContext() itself is built on exactly this split (getSession() then this). Also exists
 * for any OTHER caller that has JUST fetched the session in the SAME request and would otherwise
 * pay for a second, fully redundant session-lookup query (cookie read + the same bounded raw-SQL
 * round trip getSession() already performed microseconds earlier) -- the authenticated root route
 * used to be exactly that caller, but now runs runPolicyContextReads() directly through its own
 * single bounded transaction instead (see root-redirect.service.ts), bypassing this function
 * entirely.
 *
 * Safe to reuse rather than re-fetch: nothing between the two calls in a
 * single request can revoke/expire/deactivate the session or its user, so
 * re-running the exact same expiry/revocation/active-user check against the
 * exact same in-flight request's session can only ever re-confirm what the
 * first getSession() call already proved -- it cannot observe a DIFFERENT
 * outcome. No expiry, revocation, session-user-binding, role, workspace, or
 * capability check is skipped or weakened by this: every check this
 * function performs is identical to getPolicyContext()'s, the only removed
 * step is the now-redundant SECOND call to getSession() itself.
 * A caller that has NOT already validated its own session in this same
 * request must call getPolicyContext() (or getSession() first), never this
 * function with an unvalidated/stale SessionInfo.
 *
 * TypeScript-review precision note: "cannot observe a different outcome"
 * above describes the ordinary case, not an absolute guarantee -- there is
 * a real, narrow (sub-millisecond, intra-request) window in which a
 * concurrent revocation could land between the original getSession() call
 * and this reuse that the OLD two-getSession()-call flow would have caught
 * on its second read and this flow does not. This is accepted, not
 * overlooked: every governed mutation this app performs is checked by its
 * own destination route/service through the SAME centralized policy layer
 * (capability-check.ts) before it acts, per CLAUDE.md's "no permission
 * logic outside centralized policy checks" rule -- this function's result
 * only ever decides WHICH page a request is redirected to, never grants a
 * mutation by itself, so a session revoked in that sub-millisecond window
 * is still caught at the destination before anything governed happens.
 */
export async function getPolicyContextForSession(
  session: SessionInfo,
  workspaceId?: string
): Promise<PolicyContext | null> {
  // santa-loop review finding: every other exported auth read
  // (getSession, requireSession, getPolicyContext, requirePolicyContext)
  // calls this; this one, a new exported entry point, had been left out.
  // AUTH_READ_ALLOWLIST's "src/services/auth.ts:getPolicyContext" entry
  // matches this call's functionName via
  // functionName.includes("getPolicyContext"). santa-loop review finding
  // (round 2): this function's only production caller is now getPolicyContext()
  // itself, within this same file -- the authenticated root route it was
  // originally written for no longer calls it at all (see the doc comment
  // above). Harmless either way: the shadow-read enforcer is only ever
  // active behind canonical-route-enforcement.ts, which neither
  // getPolicyContext()'s callers nor the root route go through.
  checkShadowRead("getPolicyContextForSession");

  // Ensure database is initialized (getSession does this too, but be explicit)
  await getDbInstance();

  return runPolicyContextReads(db, session, workspaceId);
}

export async function requirePolicyContext(workspaceId?: string): Promise<PolicyContext> {
  // PHASE F: Check for shadow reads after snapshot finalized
  checkShadowRead("requirePolicyContext");

  const ctx = await getPolicyContext(workspaceId || undefined);
  if (!ctx) {
    throw new UnauthorizedError("Authentication required");
  }
  return ctx;
}

export function getSessionDurationMs(): number {
  return SESSION_DURATION_MS;
}

/**
 * Revoke exactly one authenticated session.
 *
 * Takes the verified session identity rather than a bare string so a user id
 * can no longer be passed where a session id is required — the defect that
 * made logout return 500 (`prisma.session.update` raising P2025 because no
 * session row has an id equal to the actor's user id).
 *
 * Idempotent by construction: `updateMany` reports a count instead of throwing
 * when the row is absent or already revoked, so a repeated or racing logout is
 * a no-op rather than an error. Connection and other database failures still
 * propagate — only "nothing matched" is treated as success.
 *
 * Scoping the update to `revokedAt: null` also preserves the original
 * revocation timestamp when a session is revoked twice.
 *
 * @returns true when this call performed the revocation, false when the
 *          session was already revoked or no longer exists.
 */
export async function revokeSession(
  session: Pick<SessionInfo, "sessionId">,
  authContext: CanonicalAuthContext
): Promise<boolean> {
  const result = await db.session.updateMany({
    where: { id: session.sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count > 0;
}

export function getSessionCookieName(): string {
  return SESSION_COOKIE_NAME;
}

// ─── PHASE A: Fact-Returning Versions (No Errors Thrown) ─────────────────────

/**
 * Get session and return raw facts (not throwing).
 * Used by canonical wrapper to evaluate auth state.
 */
export async function getSessionFact(workspaceId?: string): Promise<SessionFact> {
  const session = await getSession();

  if (!session) {
    const cookieStore = await cookies();
    const sessionToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;

    if (!sessionToken) {
      return buildSessionFact(null, "not_found");
    }

    return buildSessionFact(null, "not_found");
  }

  return buildSessionFact(session, undefined);
}

/**
 * Get policy context and return raw facts (not throwing).
 * Used by canonical wrapper to evaluate auth state.
 */
export async function getPolicyContextFact(workspaceId?: string): Promise<PolicyFact> {
  const policy = await getPolicyContext(workspaceId);

  if (!policy) {
    return buildPolicyFact(null, "not_found");
  }

  return buildPolicyFact(policy, undefined);
}
