/**
 * POST /api/engagements/[engagementId]/experiments/[experimentId]/approve
 * Transition experiment from draft to approved status
 */

import { assertEngagementAccess } from "@/lib/visibility";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { approveExperiment } from "@/services/experiment/experiment-lifecycle.service";
import { transitionExperiment } from "@/services/experiment/experiment.repository";
import type { Experiment } from "@/domain/experiment/experiment";

function toExperimentDTO(exp: Experiment) {
  return {
    id: exp.id,
    workspaceId: exp.workspaceId,
    engagementId: exp.engagementId,
    status: exp.status,
    name: exp.name,
    plan: exp.plan,
    execution: exp.execution || null,
    result: exp.result || null,
    learning: exp.learning || null,
    createdAt: exp.createdAt,
    updatedAt: exp.updatedAt,
  };
}

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const workspaceId = ctx.verifiedWorkspaceId;
    await assertEngagementAccess(ctx.verifiedActorId, params.engagementId, workspaceId); // active engagement member required
    const actorId = ctx.verifiedActorId;
    const { experimentId, engagementId } = params;

    const approved = await transitionExperiment(workspaceId, engagementId, experimentId, (e) => approveExperiment(e, workspaceId, actorId));

    return toExperimentDTO(approved);
  },
  { requireCommercial: "approval_resolution", requireWorkspace: true, requireCapabilities: [CAPABILITIES.ENGAGEMENT_UPDATE] }
);
