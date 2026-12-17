import { rateLimitClientKey } from "@/lib/client-address";
import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { parseRequestBody, identityEmailSchema } from "@/lib/validation";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { UnauthorizedError, ValidationError } from "@/infra/errors";
import { requirePgRateLimit, RateLimitError, LOGIN_RATE_LIMIT } from "@/infra/rate-limit";
import { mfaMethods, createLoginChallenge } from "@/services/auth/mfa.service";
import { issueSession, writeSessionCookie } from "@/services/auth/session-lifecycle.service";
import { z } from "zod/v4";
import { cookies } from "next/headers";
import * as bcrypt from "bcryptjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Valid bcrypt hash (cost 10) of an unrelated constant; used only to equalise timing for accounts with no usable credential. */
const DUMMY_PASSWORD_HASH = "$2b$10$pEpGbgwOTelKQJ1f52v3u.9PSFUq6Itb1SJPwyI936l8v1uGG9D6G";

const loginSchema = z.object({
  email: identityEmailSchema,
  password: z.string().min(1),
});

export const POST = async (request: NextRequest) => {
  let stage = "start";

  try {
    console.log("[LOGIN] START");

    // Parse request body
    stage = "parse_body";
    const { email, password } = await parseRequestBody(request, loginSchema);
    console.log("[LOGIN] BODY_PARSED");

    // Extract idempotency key for session deduplication
    stage = "headers";
    const ip = rateLimitClientKey(request.headers);
    console.log("[LOGIN] HEADERS_READ");

    // Rate limit by IP + email to prevent brute force
    stage = "rate_limit";
    await requirePgRateLimit(`login:${ip}`, LOGIN_RATE_LIMIT);
    await requirePgRateLimit(`login:${email}`, LOGIN_RATE_LIMIT);
    console.log("[LOGIN] RATE_LIMIT_OK");

    // Database initialization - ensure DB is ready before operations
    stage = "db_init";
    try {
      const { getDbInstance } = await import("@/lib/db");
      await getDbInstance();
      console.log("[LOGIN] DB_INIT_OK");
    } catch (dbInitError) {
      const errName = dbInitError instanceof Error ? dbInitError.constructor.name : "UnknownError";
      console.error("[LOGIN] DB_INIT_FAILED", { error: errName });
      throw dbInitError;
    }

    // User lookup
    stage = "user_lookup";
    const user = await db.user.findUnique({ where: { email } });
    console.log("[LOGIN] USER_LOOKUP_OK", { found: !!user });

    if (!user || !user.isActive || !user.hashedPassword) {
      console.log("[LOGIN] USER_VALIDATION_FAILED", { found: !!user, active: user?.isActive, hasPassword: !!user?.hashedPassword });
      // A missing, inactive or credential-less (pending / setup-not-done) account must cost the same bcrypt work as a
      // wrong password, so response timing never separates "wrong password" from "no usable credential". bcrypt is
      // never called with a null hash: the comparison is against a fixed, valid, unrelated dummy hash.
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      await emitAuditEvent({
        eventName: AUDIT_EVENTS.USER_LOGIN_FAILED,
        payload: { email, reason: "user_not_found_or_inactive" },
        visibility: "internal",
      });
      throw new UnauthorizedError("Invalid email or password");
    }

    // Get user's workspace membership for audit scope.
    // Login only needs the workspace id (to scope the audit events emitted below); it reads no
    // other membership column. A bare findFirst selects EVERY column of the row, so if the
    // deployed database is missing any newer `workspace_memberships` column (migration/deploy
    // drift — e.g. the Slice 3B employee-profile columns), Prisma throws P2022 ("column ... does
    // not exist") and login 500s with classification "membership_lookup_failed" — the pre-existing
    // production dashboard-smoke failure. Selecting ONLY workspaceId makes login resilient to
    // drift on any non-core column (workspace_id is a core column present since the table's
    // creation), without changing behaviour: workspaceId is still resolved for audit scope.
    stage = "membership_lookup";
    const membership = await db.workspaceMembership.findFirst({
      where: { userId: user.id, isActive: true },
      orderBy: { addedAt: "asc" },
      select: { workspaceId: true },
    });

    const workspaceId = membership?.workspaceId;
    console.log("[LOGIN] MEMBERSHIP_LOOKUP_OK", { found: !!membership });

    // Password verification using bcrypt
    stage = "password_compare";
    const passwordValid = await bcrypt.compare(password, user.hashedPassword);
    console.log("[LOGIN] PASSWORD_COMPARE_OK", { valid: passwordValid });

    if (!passwordValid) {
      await emitAuditEvent({
        eventName: AUDIT_EVENTS.USER_LOGIN_FAILED,
        actorId: user.id,
        workspaceId,
        payload: { reason: "invalid_password" },
        visibility: "internal",
      });
      throw new UnauthorizedError("Invalid email or password");
    }

    // Open-beta email verification gate. Checked only AFTER the password has
    // been confirmed correct, so an attacker probing credentials learns
    // nothing beyond what a normal wrong-password response already leaks.
    // requiresEmailVerification is false for every pre-existing and
    // internally-created account (see prisma/schema.prisma), so this can
    // never lock out an account that predates open-beta email verification —
    // it applies only to accounts created through the public-beta signup
    // path that have not yet redeemed their verification link. Without this
    // check, an unverified beta signup could reach a full session simply by
    // logging in, bypassing verification entirely even though signup itself
    // never issues a session for such an account.
    stage = "email_verification_check";
    if (user.requiresEmailVerification && !user.emailVerifiedAt) {
      await emitAuditEvent({
        eventName: AUDIT_EVENTS.USER_LOGIN_FAILED,
        actorId: user.id,
        workspaceId,
        payload: { reason: "email_not_verified" },
        visibility: "internal",
      });
      return Response.json(
        {
          error: "Please verify your email before signing in. Check your inbox for the verification link.",
          classification: "email_not_verified",
        },
        { status: 403 }
      );
    }

    // Second factor: a verified password alone never yields a session for an account with an active factor. The session is
    // issued by POST /api/auth/mfa/verify through the same canonical lifecycle once the challenge is redeemed.
    stage = "mfa_check";
    const methods = await mfaMethods(user.id);
    if (methods.totp || methods.passkey) {
      const challenge = await createLoginChallenge(user.id, { ipAddress: ip !== "unknown" ? ip : null, userAgent: request.headers.get("user-agent") ?? null });
      return Response.json({ mfaRequired: true, challenge, methods }, { status: 200, headers: { "cache-control": "no-store" } });
    }

    // Session creation
    stage = "session_create";
    console.log("[LOGIN] SESSION_CREATE_START");
    const issued = await issueSession(db, { userId: user.id, ipAddress: ip !== "unknown" ? ip : null, userAgent: request.headers.get("user-agent") ?? null });
    const session = { id: issued.sessionId };
    const token = issued.token;
    console.log("[LOGIN] SESSION_CREATE_OK");

    // Audit event
    stage = "audit_write";
    console.log("[LOGIN] AUDIT_CREATE_START");
    try {
      await emitAuditEvent({
        eventName: AUDIT_EVENTS.USER_LOGGED_IN,
        actorId: user.id,
        entityType: "session",
        entityId: session.id,
        workspaceId,
        visibility: "internal",
      });
      console.log("[LOGIN] AUDIT_CREATE_OK");
    } catch (auditError) {
      const errName = auditError instanceof Error ? auditError.constructor.name : "UnknownError";
      console.error("[LOGIN] AUDIT_CREATE_FAILED", { error: errName });
      // Don't throw - audit failure shouldn't block login
    }

    // Set cookie
    stage = "cookie_set";
    const cookieStore = await cookies();
    writeSessionCookie(cookieStore, token);
    console.log("[LOGIN] COOKIE_SET_OK");

    // Success response
    stage = "response";
    console.log("[LOGIN] SUCCESS");

    return Response.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
      },
    });
  } catch (error) {
    const errorName = error instanceof Error ? error.constructor.name : "UnknownError";

    console.error("[LOGIN_FAILED]", { stage, errorName });

    let classification = "unknown_error";
    if (error instanceof UnauthorizedError) {
      classification = "invalid_credentials";
    } else if (stage === "parse_body") {
      classification = "validation_failed";
    } else if (stage === "rate_limit") {
      classification = "rate_limit_exceeded";
    } else if (stage === "db_init") {
      classification = "db_init_failed";
    } else if (stage === "user_lookup") {
      classification = "user_lookup_failed";
    } else if (stage === "password_compare") {
      classification = "password_compare_failed";
    } else if (stage === "membership_lookup") {
      classification = "membership_lookup_failed";
    } else if (stage === "session_create") {
      classification = "session_create_failed";
    } else if (stage === "audit_write") {
      classification = "audit_write_failed";
    } else if (stage === "cookie_set") {
      classification = "cookie_set_failed";
    } else if (stage === "response") {
      classification = "response_failed";
    }

    console.log("[LOGIN] CLASSIFICATION", { stage, classification });

    if (error instanceof UnauthorizedError) {
      return Response.json({
        error: "Invalid email or password",
        classification: "invalid_credentials"
      }, { status: 401 });
    }

    // Matches the same RateLimitError -> 429 handling already established in
    // signup and forgot-password: without this, requirePgRateLimit's throw fell
    // through to the generic 500 branch below, so a client that legitimately
    // hit the limiter (or a caller probing it) saw "Internal Server Error"
    // with the internal stage/classification strings instead of a standard,
    // retryable 429 -- wrong HTTP semantics and needless internal-detail
    // exposure on a publicly-reachable, unauthenticated endpoint.
    if (error instanceof RateLimitError) {
      return Response.json(
        { error: "Too many login attempts. Please wait and try again.", classification: "rate_limit_exceeded" },
        { status: 429, headers: { "Retry-After": String(error.details?.retryAfterSeconds ?? 900) } }
      );
    }

    // Malformed input (bad JSON, missing/empty password, invalid email, unknown field) is the caller's mistake, not a
    // server failure: a controlled 400 with fixed wording, never an unexplained 500.
    if (error instanceof ValidationError) {
      return Response.json(
        { error: "Enter your email address and password.", classification: "validation_failed" },
        { status: 400 }
      );
    }

    // The pipeline stage stays in the server log ([LOGIN_FAILED] above); the client gets only the classification.
    return Response.json(
      {
        error: "Login failed",
        classification,
      },
      { status: 500 }
    );
  }
};
