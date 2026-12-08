/**
 * PATCH /api/owner/finance/actions/[actionId]/execute — a restricted delegate progresses THEIR assigned finance action
 * (OWNER_EXECUTE_ASSIGNED): start / block / complete with notes and evidence. The same service, status machine, gates
 * (including standing-authority revalidation) and audit as the owner's route; assignee-only authority is the central
 * delegate-execution policy.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { db } from "@/lib/db";
import { NotFoundError } from "@/infra/errors";
import { parseRequestBody, parseOrThrow, uuidSchema } from "@/lib/validation";
import { financeActionUpdateSchema } from "@/domain/owner-finance/validation";
import { updateFinanceAction } from "@/services/owner-finance/action.service";
import { assertDelegateMayExecute } from "@/policies/delegate-execution";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const PATCH = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const actionId = parseOrThrow(uuidSchema, params.actionId);
    const input = await parseRequestBody(ctx.request!, financeActionUpdateSchema);
    const action = await db.ownerFinanceAction.findFirst({ where: { id: actionId, workspaceId: ctx.verifiedWorkspaceId }, select: { assignedTo: true } });
    if (!action) throw new NotFoundError("OwnerFinanceAction", actionId);
    assertDelegateMayExecute(action, ctx.verifiedActorId, input);
    return updateFinanceAction(actionId, input, ctx.verifiedActorId, ctx.verifiedWorkspaceId, { expectedAssignee: ctx.verifiedActorId });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.OWNER_EXECUTE_ASSIGNED], requireWorkspace: true }
);
