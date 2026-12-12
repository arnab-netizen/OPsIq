import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import { revokeOwnSession } from "@/services/auth/session-management.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** DELETE — end one of the caller's own sessions (idempotent). */
export const DELETE = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const id = parseOrThrow(uuidSchema, params.sessionId);
    return canonicalJson(await revokeOwnSession(ctx.verifiedActorId, id, ctx.verifiedWorkspaceId), { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true }
);
