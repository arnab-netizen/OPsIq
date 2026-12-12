import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { listMemberAuthority } from "@/services/workspace/member-authority.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET — active members of the workspace with their delegated-authority limits (owner/admin). */
export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ members: await listMemberAuthority(ctx.verifiedWorkspaceId, ctx.verifiedActorId) }, { status: 200, headers: { "cache-control": "no-store" } }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
