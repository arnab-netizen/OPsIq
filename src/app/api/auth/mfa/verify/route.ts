import type { NextRequest } from "next/server";
import { z } from "zod/v4";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { rateLimitClientKey } from "@/lib/client-address";
import { parseRequestBody } from "@/lib/validation";
import { requirePgRateLimit, RateLimitError, LOGIN_RATE_LIMIT } from "@/infra/rate-limit";
import { BadRequestError, UnauthorizedError, ValidationError } from "@/infra/errors";
import { completeLoginChallenge, MFA_INVALID_TEXT, MFA_UNAVAILABLE_TEXT, MfaUnavailableError } from "@/services/auth/mfa.service";
import { issueSession, writeSessionCookie } from "@/services/auth/session-lifecycle.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({ challenge: z.string().regex(/^[0-9a-f]{64}$/), code: z.string().trim().max(12).optional(), recoveryCode: z.string().trim().max(32).optional() }).refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode));
const NO_STORE = { "cache-control": "no-store" };

/** POST — second step of sign-in. Public (the challenge IS the credential); rate-limited per address; the challenge itself caps attempts. */
export const POST = async (request: NextRequest): Promise<Response> => {
  try {
    const ip = rateLimitClientKey(request.headers);
    await requirePgRateLimit(`mfa-verify:${ip}`, LOGIN_RATE_LIMIT);
    const body = await parseRequestBody(request, schema);
    const outcome = await completeLoginChallenge(body.challenge, { code: body.code, recoveryCode: body.recoveryCode }, async (userId) => {
      const m = await db.workspaceMembership.findFirst({ where: { userId, isActive: true }, orderBy: { addedAt: "asc" }, select: { workspaceId: true } });
      return m?.workspaceId;
    });
    const issued = await issueSession(db, { userId: outcome.userId, ipAddress: ip !== "unknown" ? ip : null, userAgent: request.headers.get("user-agent") ?? null, mfaVerified: true, mfaMethod: "totp" });
    writeSessionCookie(await cookies(), issued.token);
    return Response.json({ success: true, usedRecoveryCode: outcome.usedRecoveryCode }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof RateLimitError) return Response.json({ error: "Too many attempts. Please wait and try again." }, { status: 429 });
    if (error instanceof ValidationError) return Response.json({ error: MFA_INVALID_TEXT }, { status: 400 });
    if (error instanceof BadRequestError) return Response.json({ error: MFA_INVALID_TEXT }, { status: 400, headers: NO_STORE });
    if (error instanceof UnauthorizedError) return Response.json({ error: "This sign-in has expired. Sign in again." }, { status: 401, headers: NO_STORE });
    if (error instanceof MfaUnavailableError) return Response.json({ error: MFA_UNAVAILABLE_TEXT }, { status: 503 });
    console.error("[MFA_VERIFY_FAILED]", error instanceof Error ? error.constructor.name : "UnknownError");
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
};
