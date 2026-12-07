import { assertEngagementAccess } from "@/lib/visibility";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { NotFoundError } from "@/infra/errors";
import { checkIdempotencyKey, recordIdempotencyResponse, recordIdempotencyError } from "@/services/idempotency";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = withCanonicalEnforcement(async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    await assertEngagementAccess(ctx.verifiedActorId, params.engagementId, ctx.verifiedWorkspaceId); // active engagement member required
  const idempotencyKey = ctx.request?.headers.get("idempotency-key");
  if (!idempotencyKey) {
    return canonicalJson(
      { error: "idempotency-key header required" },
      { status: 400 }
    );
  }

  const { engagementId } = params;
  parseOrThrow(uuidSchema, engagementId);

  const idempotencyCheck = await checkIdempotencyKey({
    idempotencyKey,
    workspaceId: ctx.verifiedWorkspaceId,
    operationName: "acknowledgeEngagement",
    actorId: ctx.verifiedActorId,
    payload: { engagementId },
  });

  if (!idempotencyCheck.isNew && idempotencyCheck.cachedResponse) {
    return canonicalJson(idempotencyCheck.cachedResponse.body, {
      status: idempotencyCheck.cachedResponse.status,
    });
  }

  try {
    const engagement = await db.engagement.findUnique({
      where: { id: engagementId, workspaceId: ctx.verifiedWorkspaceId },
    });

    if (!engagement) throw new NotFoundError("Engagement", engagementId);

    const acknowledgedAt = new Date().toISOString();

    await emitAuditEvent({
      eventName: AUDIT_EVENTS.EXECUTION_ACKNOWLEDGED,
      actorId: ctx.verifiedActorId,
      entityType: "engagement",
      entityId: engagementId,
      payload: {
        acknowledgedAt,
      },
      visibility: "internal",
    });

    const result = {
      success: true,
      engagementId,
      acknowledgedAt,
    };
    await recordIdempotencyResponse(idempotencyKey, 200, result);
    return result;
  } catch (error) {
    const err = error instanceof Error ? error : new Error("Unknown error");
    await recordIdempotencyError(idempotencyKey, err);
    throw error;
  }
}, { requireCommercial: "continuation_action",
  requireCapabilities: [CAPABILITIES.ENGAGEMENT_UPDATE],
  requireWorkspace: true,
});
