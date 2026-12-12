import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { UnauthorizedError } from "@/infra/errors";
import { listOwnActiveSessions } from "@/services/auth/session-management.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET — the caller's own active sessions (never other users', never tokens). */
export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    if (!ctx.session) throw new UnauthorizedError("Valid session required");
    return canonicalJson({ sessions: await listOwnActiveSessions(ctx.verifiedActorId, ctx.session.sessionId) }, { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true }
);
