/**
 * Restricted staff/delegate execution policy (centralized; routes and pages never decide this).
 * A delegate holding OWNER_EXECUTE_ASSIGNED may progress only the action assigned to them, and only by
 * starting, blocking or completing it with notes and evidence. Reassignment, cancellation, approvals,
 * verification and configuration stay with owner-level capabilities.
 */
import { ForbiddenError } from "@/infra/errors";

export const DELEGATE_EXECUTION_STATUSES = ["in_progress", "blocked", "completed"] as const;

export function assertDelegateMayExecute(
  action: { assignedTo: string | null },
  actorId: string,
  input: { status?: string; assignedTo?: string | null }
): void {
  if (!action.assignedTo || action.assignedTo !== actorId) {
    throw new ForbiddenError("This action is not assigned to you.");
  }
  if (input.assignedTo !== undefined) throw new ForbiddenError("A delegate cannot reassign an action.");
  if (input.status !== undefined && !(DELEGATE_EXECUTION_STATUSES as readonly string[]).includes(input.status)) {
    throw new ForbiddenError("A delegate can only start, block or complete an assigned action.");
  }
}
