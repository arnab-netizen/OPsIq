import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { listWorkspaceInvitations } from "@/services/auth/workspace-invitation.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ invitations: await listWorkspaceInvitations(ctx.verifiedWorkspaceId, ctx.verifiedActorId) }, { status: 200, headers: { "cache-control": "no-store" } }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_ONBOARD] }
);
