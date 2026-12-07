/**
 * POST /api/owner/learning-candidates/[candidateId]/reassess — re-run the unchanged learning gate with the facts and
 * the latest ControlledLearningReview on record. Audited; does not rewrite the candidate.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { reassessLearningEligibility } from "@/services/owner-mode/outcome-learning-fact.service";

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) =>
    reassessLearningEligibility(ctx.verifiedWorkspaceId, ctx.verifiedActorId, decodeURIComponent(params.candidateId)),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
