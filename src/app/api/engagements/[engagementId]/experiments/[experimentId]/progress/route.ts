/**
 * POST /api/engagements/[engagementId]/experiments/[experimentId]/progress
 * Update experiment execution progress
 */

import { assertEngagementAccess } from "@/lib/visibility";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { parseOrThrow } from "@/lib/validation";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { updateExecution } from "@/services/experiment/experiment-lifecycle.service";
import { z } from "zod/v4";
import { transitionExperiment } from "@/services/experiment/experiment.repository";
import type { Experiment } from "@/domain/experiment/experiment";

const progressSchema = z.object({
  percentComplete: z.number().min(0).max(100).optional(),
  daysElapsed: z.number().nonnegative().optional(),
  daysRemaining: z.number().nonnegative().optional(),
  notes: z.array(z.string()).optional(),
  stoppedEarly: z.boolean().optional(),
  stoppingReason: z.string().optional(),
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
    const validated = parseOrThrow(progressSchema, body);

    const updated = await transitionExperiment(workspaceId, engagementId, experimentId, (e) => updateExecution(e, validated, workspaceId, actorId));

    return toExperimentDTO(updated);
  },
  { requireCommercial: "continuation_action", requireWorkspace: true, requireCapabilities: [CAPABILITIES.ENGAGEMENT_UPDATE] }
);
