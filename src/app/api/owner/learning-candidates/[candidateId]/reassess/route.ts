/**
 * POST /api/owner/learning-candidates/[candidateId]/reassess — re-run the unchanged learning gate with the facts and
 * the latest ControlledLearningReview on record, then apply the governed eligibility transition that admission reads.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { db } from "@/lib/db";
import { assertActorMayAccessCandidate } from "@/services/controlled-learning-actor-scope";
import { reassessLearningEligibility, reconcileCandidateEligibility } from "@/services/owner-mode/outcome-learning-fact.service";

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const id = decodeURIComponent(params.candidateId);
    await assertActorMayAccessCandidate(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, id);
    const verdict = await reassessLearningEligibility(ctx.verifiedWorkspaceId, ctx.verifiedActorId, id);
    return { verdict, transition: await reconcileCandidateEligibility(ctx.verifiedWorkspaceId, ctx.verifiedActorId, id) };
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
