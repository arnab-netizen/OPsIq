/**
 * POST /api/engagements/[engagementId]/experiments/[experimentId]/result
 * Record experiment result and transition to analyzed
 */

import { assertEngagementAccess } from "@/lib/visibility";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { parseOrThrow } from "@/lib/validation";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { recordResult, analyzeOutcome } from "@/services/experiment/experiment-lifecycle.service";
import { z } from "zod/v4";
import { transitionExperiment } from "@/services/experiment/experiment.repository";
import type { Experiment } from "@/domain/experiment/experiment";

const resultSchema = z.object({
  classification: z.enum(["success", "partial", "failure", "inconclusive"]),
  successThresholdMet: z.boolean(),
  primaryMetricValue: z.number(),
  primaryMetricChange: z.number(),
  primaryMetricTrend: z.enum(["increasing", "decreasing", "flat"]),
  secondaryResults: z.record(z.string(), z.object({
    value: z.number(),
    change: z.number(),
    trend: z.enum(["increasing", "decreasing", "flat"]),
  })),
  actualCost: z.number().nonnegative(),
  roi: z.number(),
  confidenceLevel: z.number().min(0).max(100).optional(),
  dataQuality: z.enum(["high", "medium", "low"]),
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
    const validated = parseOrThrow(resultSchema, body);

    const analyzed = await transitionExperiment(workspaceId, engagementId, experimentId, (e) => recordResult(e, validated, workspaceId, actorId));

    const analysis = analyzeOutcome(analyzed);

    return {
      experiment: toExperimentDTO(analyzed),
      analysis,
    };
  },
  { requireCommercial: "continuation_action", requireWorkspace: true, requireCapabilities: [CAPABILITIES.ENGAGEMENT_UPDATE] }
);
