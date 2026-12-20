/**
 * PATCH /api/owner/budget/actions/[actionId]/execute — a restricted delegate progresses THEIR assigned budget action
 * (OWNER_EXECUTE_ASSIGNED): start / block / complete with notes and evidence. Same service, status machine, safety gate,
 * outcome-learning loop and audit as the owner's route; assignee-only authority is the central delegate-execution policy,
 * and the update applies only while that assignee still holds (compare-and-set), exactly as for finance actions.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { db } from "@/lib/db";
import { NotFoundError } from "@/infra/errors";
import { parseRequestBody, parseOrThrow, uuidSchema } from "@/lib/validation";
import { budgetActionUpdateSchema } from "@/domain/owner-budget/validation";
import { updateBudgetAction } from "@/services/owner-budget/action-link.service";
import { assertDelegateMayExecute } from "@/policies/delegate-execution";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const PATCH = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const actionId = parseOrThrow(uuidSchema, params.actionId);
    const input = await parseRequestBody(ctx.request!, budgetActionUpdateSchema);
    const action = await db.ownerBudgetAction.findFirst({ where: { id: actionId, workspaceId: ctx.verifiedWorkspaceId }, select: { assignedTo: true } });
    if (!action) throw new NotFoundError("OwnerBudgetAction", actionId);
    assertDelegateMayExecute(action, ctx.verifiedActorId, input);
    return updateBudgetAction(actionId, input, ctx.verifiedActorId, ctx.verifiedWorkspaceId, { expectedAssignee: ctx.verifiedActorId });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.OWNER_EXECUTE_ASSIGNED], requireWorkspace: true }
);
