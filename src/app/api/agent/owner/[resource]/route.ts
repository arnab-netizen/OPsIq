/**
 * GET /api/agent/owner/<resource> — secure READ-ONLY agent access (G13). Authorised ONLY by a revocable, expiring,
 * sha256-hashed bearer token scoped to an allowlist of existing governed read resources; the workspace comes from the token,
 * never from the request. No write verbs exist on this route. Rate-limited per address; one uniform 401 for any bad credential.
 */
import type { NextRequest } from "next/server";
import { rateLimitClientKey } from "@/lib/client-address";
import { requirePgRateLimit, RateLimitError, MUTATION_RATE_LIMIT } from "@/infra/rate-limit";
import { BadRequestError, ForbiddenError, NotFoundError, UnauthorizedError } from "@/infra/errors";
import { authenticateOwnerReadToken, readAgentResource } from "@/services/owner-mode/owner-read-token.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function GET(request: NextRequest, context: { params: Promise<{ resource: string }> }): Promise<Response> {
  try {
    await requirePgRateLimit(`agent-read:${rateLimitClientKey(request.headers)}`, MUTATION_RATE_LIMIT);
    const principal = await authenticateOwnerReadToken(request.headers.get("authorization"));
    const { resource } = await context.params;
    const data = await readAgentResource(principal, resource, { businessId: request.nextUrl.searchParams.get("businessId") });
    return json({ data }, 200);
  } catch (e) {
    if (e instanceof RateLimitError) return json({ error: "Too many requests." }, 429);
    if (e instanceof UnauthorizedError) return json({ error: "Invalid credentials." }, 401);
    if (e instanceof ForbiddenError) return json({ error: "Not permitted for this token." }, 403);
    if (e instanceof NotFoundError) return json({ error: "Resource not found." }, 404);
    if (e instanceof BadRequestError) return json({ error: "Invalid request." }, 400);
    console.error("[AGENT_READ_FAILED]", e instanceof Error ? e.constructor.name : "UnknownError");
    return json({ error: "Something went wrong." }, 500);
  }
}
