import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { requirePgRateLimit, INVITE_ISSUE_RATE_LIMIT } from "@/infra/rate-limit";
import { issueInvitationSchema, issueWorkspaceInvitation } from "@/services/auth/workspace-invitation.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/onboarding/invite — issue a single-use emailed team invitation (owner/admin only; least-privilege roles only). */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    await requirePgRateLimit(`workspace-invite:${ctx.verifiedWorkspaceId}`, INVITE_ISSUE_RATE_LIMIT);
    const body = await parseRequestBody(ctx.request!, issueInvitationSchema);
    const result = await issueWorkspaceInvitation(ctx.verifiedWorkspaceId, ctx.verifiedActorId, body);
    return canonicalJson(result, { status: 201, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_ONBOARD] }
);
