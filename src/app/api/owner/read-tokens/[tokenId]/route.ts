import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import { revokeOwnerReadToken } from "@/services/owner-mode/owner-read-token.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** DELETE — revoke an agent read token (idempotent; effective on its next request). */
export const DELETE = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) =>
    canonicalJson(await revokeOwnerReadToken(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.tokenId)), { status: 200, headers: { "cache-control": "no-store" } }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
