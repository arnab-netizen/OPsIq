import type { NextRequest } from "next/server";
import { rateLimitClientKey } from "@/lib/client-address";
import { requirePgRateLimit, RateLimitError, MUTATION_RATE_LIMIT } from "@/infra/rate-limit";
import { BadRequestError, ConflictError, NotFoundError, UnauthorizedError, ValidationError } from "@/infra/errors";
import { authenticateScim, SCIM_ERROR_SCHEMA, type ScimPrincipal } from "@/services/workspace/scim.service";

const scimJson = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/scim+json", "cache-control": "no-store" } });
export const scimError = (status: number, detail: string, scimType?: string) => scimJson({ schemas: [SCIM_ERROR_SCHEMA], status: String(status), detail, ...(scimType ? { scimType } : {}) }, status);
export const scimOk = scimJson;

/** Shared SCIM route wrapper: per-address rate limit, bearer-token auth, uniform SCIM error bodies. Public by design (the token is the credential). */
export async function withScim(request: NextRequest, run: (p: ScimPrincipal) => Promise<Response>): Promise<Response> {
  try {
    await requirePgRateLimit(`scim:${rateLimitClientKey(request.headers)}`, MUTATION_RATE_LIMIT);
    return await run(await authenticateScim(request.headers.get("authorization")));
  } catch (e) {
    if (e instanceof RateLimitError) return scimError(429, "Too many requests.");
    if (e instanceof UnauthorizedError) return scimError(401, "Invalid credentials.");
    if (e instanceof NotFoundError) return scimError(404, "Resource not found.");
    if (e instanceof ConflictError) return scimError(409, e.message, "uniqueness");
    if (e instanceof BadRequestError || e instanceof ValidationError) return scimError(400, e instanceof BadRequestError ? e.message : "Invalid request.", "invalidValue");
    console.error("[SCIM_FAILED]", e instanceof Error ? e.constructor.name : "UnknownError");
    return scimError(500, "Something went wrong.");
  }
}
