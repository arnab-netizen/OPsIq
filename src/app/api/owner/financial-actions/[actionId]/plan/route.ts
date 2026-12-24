/**
 * POST /api/owner/financial-actions/[actionId]/plan — derive (idempotently) the work-breakdown task for a finance or budget action (OWNER_MANAGE).
 * Requires the action's authoritative exposure; the packages are then planned through the existing supervisor work-breakdown
 * (they must add up to exactly that exposure). Re-planning after an exposure change is allowed only while the plan is untouched.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import { expandFinancialActionIntoProcessTask } from "@/services/owner-mode/financial-process-link.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const actionId = parseOrThrow(uuidSchema, params.actionId);
    const r = await expandFinancialActionIntoProcessTask({ workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, actionId });
    return canonicalJson(r, { status: r.created ? 201 : 200 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
