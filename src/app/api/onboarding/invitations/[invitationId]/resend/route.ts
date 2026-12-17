import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import { resendWorkspaceInvitation } from "@/services/auth/workspace-invitation.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST — rotate the token and resend (cooldown and send cap enforced server-side). */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const id = parseOrThrow(uuidSchema, params.invitationId);
    return canonicalJson(await resendWorkspaceInvitation(ctx.verifiedWorkspaceId, ctx.verifiedActorId, id), { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_ONBOARD] }
);
