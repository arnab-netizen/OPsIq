/**
 * POST /api/engagements/[engagementId]/experiments/[experimentId]/learning
 * Capture learning from analyzed experiment and transition to archived
 */

import { assertEngagementAccess } from "@/lib/visibility";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { parseOrThrow } from "@/lib/validation";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { captureLearning } from "@/services/experiment/experiment-lifecycle.service";
import { z } from "zod/v4";
import { transitionExperiment } from "@/services/experiment/experiment.repository";
import type { Experiment } from "@/domain/experiment/experiment";

const learningSchema = z.object({
  keyFinding: z.string().min(10),
  implications: z.string().min(10),
  confidence: z.enum(["low", "medium", "high"]),
  nextAction: z.string().optional(),
  priorityAfterLearning: z.enum(["low", "medium", "high", "critical"]).optional(),
  howToImproveMetric: z.string().optional(),
});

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

    const body = ctx.request ? await ctx.request.json() : {};
    const validated = parseOrThrow(learningSchema, body);

    const archived = await transitionExperiment(workspaceId, engagementId, experimentId, (e) => captureLearning(e, validated, workspaceId, actorId));

    return toExperimentDTO(archived);
  },
  { requireCommercial: "continuation_action", requireWorkspace: true, requireCapabilities: [CAPABILITIES.ENGAGEMENT_UPDATE] }
);
