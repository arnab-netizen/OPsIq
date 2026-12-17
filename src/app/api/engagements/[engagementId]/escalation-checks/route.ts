import { assertEngagementAccess } from "@/lib/visibility";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import {
  detectHighPriorityOverdueActions,
  detectKPIDeteriorationPattern,
} from "@/services/escalation";
import { classifyOperatorError } from "@/lib/operator-error-governance";
import { z } from "zod/v4";

const detectEscalationSchema = z.object({
  engagementId: z.string().uuid(),
});

/**
 * POST /api/engagements/[engagementId]/escalation-checks
 *
 * Detect escalation conditions and generate alerts
 * Wire: escalation.detectHighPriorityOverdueActions()
 *       escalation.detectKPIDeteriorationPattern()
 * Triggers: High-priority action overdue, KPI deterioration pattern detection
 */
export const POST = withCanonicalEnforcement(async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    await assertEngagementAccess(ctx.verifiedActorId, params.engagementId, ctx.verifiedWorkspaceId); // active engagement member required
  try {
    const validated = detectEscalationSchema.parse({ engagementId: params.engagementId });

    // Run both escalation checks
    const overdueAlert = await detectHighPriorityOverdueActions(
      validated.engagementId,
      ctx,
      ctx.verifiedWorkspaceId
    );

    const deteriorationAlert = await detectKPIDeteriorationPattern(
      validated.engagementId,
      ctx,
      ctx.verifiedWorkspaceId
    );

    const alerts = [];
    if (overdueAlert) alerts.push(overdueAlert);
    if (deteriorationAlert) alerts.push(deteriorationAlert);

    return canonicalJson(
      {
        engagementId: validated.engagementId,
        alerts,
        hasEscalations: alerts.length > 0,
        checkedAt: new Date(),
        // M4 honesty: these escalations are detected + written to the audit log only. There is no
        // notification/email/push channel, so nothing here was delivered to a human.
        delivery: "log_only",
        deliveryNote:
          "Escalations are detected and recorded to the audit log; they are not delivered to any notification channel.",
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return canonicalJson(
        { error: "Validation error", details: error.issues },
        { status: 400 }
      );
    }

    if (error instanceof Error) {
      return canonicalJson({ error: classifyOperatorError(error, { context: "load" }).operatorMessage }, { status: 400 });
    }

    return canonicalJson(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}, { requireCommercial: "reassessment",
  requireCapabilities: [CAPABILITIES.ENGAGEMENT_VIEW],
  requireWorkspace: true,
});

/**
 * GET /api/engagements/[engagementId]/escalation-checks
 *
 * Retrieve last escalation check status
 */
export const GET = withCanonicalEnforcement(async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    await assertEngagementAccess(ctx.verifiedActorId, params.engagementId, ctx.verifiedWorkspaceId); // active engagement member required
  // TODO: Implement persistent escalation check history when schema is available
  // For now, return current status indicating no history available
  return {
    note: "Escalation check history not yet persisted",
    lastCheck: null,
  };
}, {
  requireCapabilities: [CAPABILITIES.ENGAGEMENT_VIEW],
  requireWorkspace: true,
});
