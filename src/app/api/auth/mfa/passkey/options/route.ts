import type { NextRequest } from "next/server";
import { z } from "zod/v4";
import { rateLimitClientKey } from "@/lib/client-address";
import { signInExpiredResponse } from "@/lib/auth-challenge-response";
import { parseRequestBody } from "@/lib/validation";
import { requirePgRateLimit, RateLimitError, LOGIN_RATE_LIMIT } from "@/infra/rate-limit";
import { UnauthorizedError, ValidationError } from "@/infra/errors";
import { beginLoginAssertion } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const schema = z.object({ challenge: z.string().regex(/^[0-9a-f]{64}$/) });
const NO_STORE = { "cache-control": "no-store" };

/** POST — WebAuthn assertion options for a live login challenge. Public (the challenge IS the credential); rate-limited per address. */
export const POST = async (request: NextRequest): Promise<Response> => {
  try {
    await requirePgRateLimit(`passkey-options:${rateLimitClientKey(request.headers)}`, LOGIN_RATE_LIMIT);
    const { challenge } = await parseRequestBody(request, schema);
    return Response.json(await beginLoginAssertion(challenge), { headers: NO_STORE });
  } catch (error) {
    if (error instanceof RateLimitError) return Response.json({ error: "Too many attempts. Please wait and try again." }, { status: 429 });
    if (error instanceof UnauthorizedError) return signInExpiredResponse();
    if (error instanceof ValidationError) return Response.json({ error: "That sign-in request is not valid. Please start sign-in again." }, { status: 400 });
    console.error("[PASSKEY_OPTIONS_FAILED]", error instanceof Error ? error.constructor.name : "UnknownError");
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
};
