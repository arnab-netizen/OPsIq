/** GET /api/owner/workload — measured owner decisions vs handled/delegated work, this week vs last (OWNER_VIEW). */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { measureOwnerWorkload } from "@/services/owner-mode/owner-workload-measure.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => measureOwnerWorkload(ctx.verifiedWorkspaceId),
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);
