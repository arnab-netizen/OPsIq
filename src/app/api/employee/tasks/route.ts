import { withCanonicalEnforcement } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { db } from "@/lib/db";
import { ForbiddenError } from "@/infra/errors";
import { employeeTaskListHandler } from "@/services/routes/guided-execution-handlers";

/**
 * GET /api/employee/tasks — the employee's own assigned tasks.
 * Thin wrapper: active membership + EMPLOYEE dashboard scope + owner-only-field
 * redaction. The query is workspace-scoped to the actor's own assignments.
 */
export const GET = withCanonicalEnforcement(async (ctx) => {
  // Either the long-standing consulting read capability or the delegated worker's own evidence-submit capability (the list is self-scoped to the actor's own assignments).
  if (!ctx.verifiedCapabilities.has(CAPABILITIES.ACTION_VIEW) && !ctx.verifiedCapabilities.has(CAPABILITIES.EVIDENCE_SUBMIT)) throw new ForbiddenError("Missing required capability: action:view or evidence:submit");
  const actorId = ctx.verifiedSessionSnapshot.actorId;
  const workspaceId = ctx.verifiedWorkspaceId;
  const tasks = await db.delegatedTask.findMany({
    where: { workspaceId, assignedUserId: actorId },
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      priority: true,
      dueAt: true,
      assignedRole: true,
    },
  });
  return employeeTaskListHandler({ workspaceId, actorId, tasks });
}, { requireWorkspace: true });
