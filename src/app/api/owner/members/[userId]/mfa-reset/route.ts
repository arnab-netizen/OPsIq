import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import { resetMemberMfaFactor } from "@/services/auth/mfa.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST — workspace owner removes a non-owner member's lost second factor and revokes their sessions. Guards live in resetMemberMfaFactor. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) =>
    canonicalJson(await resetMemberMfaFactor(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.userId)), { status: 200, headers: { "cache-control": "no-store" } }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
