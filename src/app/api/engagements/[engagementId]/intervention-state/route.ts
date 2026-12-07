import { assertEngagementAccess } from "@/lib/visibility";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { getInterventionState, transitionPhase } from "@/services/intervention-state";
import { parseRequestBody, parseOrThrow, uuidSchema } from "@/lib/validation";
import { checkIdempotencyKey, recordIdempotencyResponse, recordIdempotencyError } from "@/services/idempotency";
import { z } from "zod/v4";
import { INTERVENTION_PHASES } from "@/domain/constants/statuses";

const transitionPhaseSchema = z.object({
  targetPhase: z.enum(INTERVENTION_PHASES),
});

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    await assertEngagementAccess(ctx.verifiedActorId, params.engagementId, ctx.verifiedWorkspaceId); // active engagement member required
    const { engagementId } = params;
    parseOrThrow(uuidSchema, engagementId);

    const state = await getInterventionState(engagementId, ctx.verifiedWorkspaceId);
    return state;
  },
  {
    requireCapabilities: [CAPABILITIES.INTERVENTION_VIEW],
    requireWorkspace: true,
  }
);

export const PUT = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    await assertEngagementAccess(ctx.verifiedActorId, params.engagementId, ctx.verifiedWorkspaceId); // active engagement member required
    const { engagementId } = params;
    parseOrThrow(uuidSchema, engagementId);

    const idempotencyKey = ctx.request?.headers.get("idempotency-key");
    if (!idempotencyKey) {
      return canonicalJson(
        { error: "idempotency-key header required" },
        { status: 400 }
      );
    }

    const body = await parseRequestBody(ctx.request!, transitionPhaseSchema);

    const idempotencyCheck = await checkIdempotencyKey({
      idempotencyKey,
      operationName: "transitionPhase",
      actorId: ctx.verifiedActorId,
      workspaceId: ctx.verifiedWorkspaceId,
      payload: { engagementId, ...body },
    });

    if (!idempotencyCheck.isNew && idempotencyCheck.cachedResponse) {
      return canonicalJson(idempotencyCheck.cachedResponse.body, {
        status: idempotencyCheck.cachedResponse.status,
      });
    }

    try {
      const result = await transitionPhase(engagementId, body.targetPhase, ctx, ctx.verifiedWorkspaceId);
      await recordIdempotencyResponse(idempotencyKey, 200, result, ctx.verifiedWorkspaceId);
      return result;
    } catch (error) {
      const err = error instanceof Error ? error : new Error("Unknown error");
      await recordIdempotencyError(idempotencyKey, err, ctx.verifiedWorkspaceId);
      throw error;
    }
  },
  { requireCommercial: "reassessment",
    requireCapabilities: [CAPABILITIES.INTERVENTION_MANAGE],
    requireWorkspace: true,
  }
);
