import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import { revokePasskey } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** DELETE — retire one of the signed-in user's own passkeys (idempotent; the row is kept for audit). */
export const DELETE = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) =>
    canonicalJson(await revokePasskey(ctx.verifiedActorId, parseOrThrow(uuidSchema, params.passkeyId), ctx.verifiedWorkspaceId), { status: 200, headers: { "cache-control": "no-store" } }),
  { requireWorkspace: true }
);
