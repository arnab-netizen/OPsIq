import { assertEngagementAccess } from "@/lib/visibility";
import { getEngagementOutcomes } from "@/services/outcome/outcome.service";
import { withCanonicalEnforcement } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import type { CanonicalAuthContext } from "@/lib/canonical-route-enforcement";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    await assertEngagementAccess(ctx.verifiedActorId, params.engagementId, ctx.verifiedWorkspaceId); // active engagement member required
    const { engagementId } = params;
    parseOrThrow(uuidSchema, engagementId);

    const result = await getEngagementOutcomes(engagementId, ctx.verifiedWorkspaceId);

    return {
      success: true,
      data: result,
    };
  },
  { requireCapabilities: [CAPABILITIES.ENGAGEMENT_VIEW], requireWorkspace: true }
);
