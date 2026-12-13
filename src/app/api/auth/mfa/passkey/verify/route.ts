import type { NextRequest } from "next/server";
import { z } from "zod/v4";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { rateLimitClientKey } from "@/lib/client-address";
import { parseRequestBody } from "@/lib/validation";
import { requirePgRateLimit, RateLimitError, LOGIN_RATE_LIMIT } from "@/infra/rate-limit";
import { BadRequestError, UnauthorizedError, ValidationError } from "@/infra/errors";
import { completeLoginWithPasskey, PASSKEY_INVALID_TEXT, webauthnResponseSchema } from "@/services/auth/passkey.service";
import { issueSession, writeSessionCookie } from "@/services/auth/session-lifecycle.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const schema = z.object({ challenge: z.string().regex(/^[0-9a-f]{64}$/), response: webauthnResponseSchema });
const NO_STORE = { "cache-control": "no-store" };

/** POST — second step of sign-in with a passkey. Public (login challenge + assertion are the credential); rate-limited per address. */
export const POST = async (request: NextRequest): Promise<Response> => {
  try {
    const ip = rateLimitClientKey(request.headers);
    await requirePgRateLimit(`passkey-verify:${ip}`, LOGIN_RATE_LIMIT);
    const body = await parseRequestBody(request, schema);
    const outcome = await completeLoginWithPasskey(body.challenge, body.response, async (userId) => {
      const m = await db.workspaceMembership.findFirst({ where: { userId, isActive: true }, orderBy: { addedAt: "asc" }, select: { workspaceId: true } });
      return m?.workspaceId;
    });
    const issued = await issueSession(db, { userId: outcome.userId, ipAddress: ip !== "unknown" ? ip : null, userAgent: request.headers.get("user-agent") ?? null, mfaVerified: true, mfaMethod: "passkey" });
    writeSessionCookie(await cookies(), issued.token);
    return Response.json({ success: true }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof RateLimitError) return Response.json({ error: "Too many attempts. Please wait and try again." }, { status: 429 });
    if (error instanceof ValidationError || error instanceof BadRequestError) return Response.json({ error: PASSKEY_INVALID_TEXT }, { status: 400, headers: NO_STORE });
    if (error instanceof UnauthorizedError) return Response.json({ error: "This sign-in has expired. Sign in again." }, { status: 401, headers: NO_STORE });
    console.error("[PASSKEY_VERIFY_FAILED]", error instanceof Error ? error.constructor.name : "UnknownError");
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
};
