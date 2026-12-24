/**
 * Owner Finance (Module 2) — action execution service.
 *
 * Transitions finance actions through the SHARED Module 1 status machine
 * (proposed→assigned→in_progress→{blocked}→completed|cancelled). Workspace
 * ownership is enforced; invalid transitions are rejected (400); completing
 * requires completion evidence. Reuses the recovery action-status vocabulary.
 */
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { NotFoundError, ValidationError } from "@/infra/errors";
import {
  canTransition,
  isValidRecoveryStatus,
  requiresCompletionEvidence,
  type RecoveryActionStatus,
} from "@/domain/founder-recovery/action-status";
import { enforceOwnerActionGates, MATERIAL_ACTION_STATUSES, StandingAuthorityLapsedError, recordStandingAuthorityBlock, type OwnerGateAssessment } from "@/services/owner-mode/owner-action-gate.service";
import { applyGuardedActionTransition, classifyActionRequest } from "@/services/owner-mode/owner-action-transition";
import { revalidateStandingAuthority } from "@/services/owner-mode/owner-approval-resolution.service";
import { cancelLinkedWork, completeLinkedWork, reassessAfterFinancialCancellation } from "@/services/owner-mode/financial-process-link.service";
import { assertFinancialExecutionAuthorised } from "@/services/owner-mode/financial-execution-guard.service";
import { recordOutcome, closeOpenAssignmentForSource, followSourceAssignee } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { resolveCurrentSnapshotId } from "@/services/owner-finance/snapshot.service";
import type { FinanceActionUpdateInput } from "@/domain/owner-finance/validation";
import { currentEffectiveFinancialSnapshotQuery } from "@/services/owner-finance/financial-snapshot-selection";
import { CURRENT_DIAGNOSIS_CYCLE_ORDER, currentEvidenceWhere } from "@/services/owner-spine/current-diagnosis-cycle";

export async function updateFinanceAction(
  actionId: string,
  input: FinanceActionUpdateInput,
  actorId: string,
  workspaceId: string,
  /** `expectedAssignee`: a delegate's authority (assignee-only) is held to the commit, not just checked beforehand. */
  opts: { expectedAssignee?: string } = {}
) {
  const action = await db.ownerFinanceAction.findFirst({
    where: { id: actionId, workspaceId },
  });
  if (!action) throw new NotFoundError("OwnerFinanceAction", actionId);

  // The request's own fields: an exact replay of the action's state is a no-op, and a completed or
  // cancelled action's record is never rewritten (owner-action-transition.ts).
  const request = { status: input.status, assignedTo: input.assignedTo, completionNotes: input.completionNotes, completionEvidence: input.completionEvidence };
  if (classifyActionRequest(action, request) === "replay") return action;

  const data: Record<string, unknown> = {};
  let gateAssessment: OwnerGateAssessment | null = null;
  const now = new Date();

  if (input.status !== undefined) {
    if (!isValidRecoveryStatus(input.status)) {
      throw new ValidationError(`Invalid finance action status: ${input.status}`);
    }
    const from = action.status as RecoveryActionStatus;
    if (!canTransition(from, input.status)) {
      throw new ValidationError(`Invalid finance action transition: ${from} → ${input.status}`);
    }
    const to = input.status;

    if (requiresCompletionEvidence(to)) {
      const notes = input.completionNotes ?? action.completionNotes;
      const evidence =
        input.completionEvidence ??
        (Array.isArray(action.completionEvidence) ? action.completionEvidence : null);
      if (!notes || !evidence || evidence.length === 0) {
        throw new ValidationError(
          "Completing a finance action requires completionNotes and completionEvidence."
        );
      }
      data.completedAt = now;
      data.completedByActorId = actorId;
    }

    // EH-01/EH-02 — owner-mode safety gate (default-on, opt-out aware) before a material transition, after
    // the request's own validation (a request that fails it never records a block).
    gateAssessment = await enforceOwnerActionGates({ workspaceId, businessId: action.businessId, actionId, domain: "finance", toStatus: to, findingCode: action.findingCode, findingId: action.findingId });
    data.status = to;
  }

  if (input.assignedTo !== undefined) data.assignedTo = input.assignedTo;
  if (input.completionNotes !== undefined) data.completionNotes = input.completionNotes;
  if (input.completionEvidence !== undefined) data.completionEvidence = input.completionEvidence;

  // Compare-and-set on the status the transition was validated against, atomically with its audit events
  // and the accepted gate assessment (a double submission never applies twice; a lost race with different
  // data is a conflict, never reported as applied).
  let guarded: Awaited<ReturnType<typeof applyGuardedActionTransition<typeof action>>>;
  try {
    guarded = await applyGuardedActionTransition<typeof action>({
    model: "ownerFinanceAction", entity: "OwnerFinanceAction", actionId, workspaceId, expectedStatus: action.status, data, request,
    gateAssessment,
    ...(opts.expectedAssignee ? { expectedAssignee: opts.expectedAssignee } : {}),
    // In the same transaction as the transition: standing authority is re-checked with the deciding instruction locked
    // (a concurrent revocation or expiry cannot slip between check and commit), and a completing delegate's open
    // assignment is closed — the completion and its delegation commit or roll back together.
    inTransaction: async (tx, row) => {
      if (input.status !== undefined && MATERIAL_ACTION_STATUSES.has(input.status)) {
        await assertFinancialExecutionAuthorised(tx, { workspaceId, actionId, actorId, toStatus: input.status, delegateActorId: opts.expectedAssignee });
        const authority = await revalidateStandingAuthority({ workspaceId, subjectRef: actionId }, undefined, tx);
        if (authority.status === "lapsed") throw new StandingAuthorityLapsedError(authority.reason);
      }
      if (input.assignedTo !== undefined && row.assignedTo !== action.assignedTo) {
        await followSourceAssignee(tx, { workspaceId, actorId, actionId, assignedTo: row.assignedTo ?? null });
      }
      if (row.status === "completed" && action.status !== "completed") {
        await completeLinkedWork(tx, { workspaceId, actorId, actionId, evidenceRefs: Array.isArray(row.completionEvidence) ? (row.completionEvidence as unknown[]).filter((e): e is string => typeof e === "string") : [] });
        const open = await tx.ownerActionAssignment.findFirst({ where: { workspaceId, actionId, status: { in: ["ASSIGNED", "STALLED"] } }, select: { id: true } });
        if (open) await recordOutcome({ workspaceId, actorId, assignmentId: open.id, outcome: "COMPLETED", outcomeNote: "Completed through the action's own execution record." }, tx);
      }
      if (row.status === "cancelled" && action.status !== "cancelled") {
        await closeOpenAssignmentForSource(tx, { workspaceId, actorId, actionId, outcome: "CANCELLED", note: "The action was cancelled." });
        await cancelLinkedWork(tx, { workspaceId, actorId, actionId, businessId: action.businessId });
        await reassessAfterFinancialCancellation(tx, { workspaceId, actorId, actionId, businessId: action.businessId });
      }
    },
    audits: (row) => [
      {
        eventName: AUDIT_EVENTS.OWNER_FINANCE_ACTION_UPDATED,
        actorId,
        workspaceId,
        entityType: "OwnerFinanceAction",
        entityId: actionId,
        payload: { status: row.status, previousStatus: action.status, assignedTo: row.assignedTo, changedFields: Object.keys(data) },
      },
      ...(row.status === "completed" && action.status !== "completed"
        ? [{
            eventName: AUDIT_EVENTS.OWNER_FINANCE_ACTION_COMPLETED,
            actorId,
            workspaceId,
            entityType: "OwnerFinanceAction",
            entityId: actionId,
            payload: { businessId: row.businessId, cycleId: row.cycleId },
          }]
        : []),
    ],
  });
  } catch (e) {
    // Authority lapsed between the gate and the commit: the transaction rolled back; the block is audited here.
    if (e instanceof StandingAuthorityLapsedError) await recordStandingAuthorityBlock({ workspaceId, businessId: action.businessId, actionId, domain: "finance", toStatus: input.status ?? action.status }, e.reason, null);
    throw e;
  }
  const { row: updated, transitioned } = guarded;
  // An identical concurrent request already applied this transition: nothing more to record or trigger.
  if (!transitioned) return updated;

  if (updated.status === "completed") {
    // Attempt automatic re-diagnosis from the causally-linked snapshot (best-effort; non-blocking).
    // Phase E fix: follow the latest cycle → cycle.snapshotId → current (non-superseded) version
    // instead of blindly picking ORDER BY periodEnd DESC.
    try {
      let targetSnapshotId: string | undefined;
      // The business's CURRENT diagnosis cycle (latest evidence period; not the action's own cycle): an engaged action the latest
      // diagnosis no longer raises stays on an older cycle, and re-diagnosing that cycle's
      // snapshot would roll every finance surface back to stale data. Amendments still followed.
      const cycle = await db.ownerFinanceCycle.findFirst({
        where: { businessId: updated.businessId, workspaceId, ...currentEvidenceWhere(new Date()) },
        orderBy: CURRENT_DIAGNOSIS_CYCLE_ORDER,
        select: { snapshotId: true },
      });
      if (cycle?.snapshotId) {
        targetSnapshotId = await resolveCurrentSnapshotId(cycle.snapshotId);
      }
      // Fallback: current (non-superseded) snapshot for the business sorted by period
      if (!targetSnapshotId) {
        const snap = await db.ownerFinancialSnapshot.findFirst(
          currentEffectiveFinancialSnapshotQuery({ workspaceId, businessId: updated.businessId }, { id: true })
        );
        targetSnapshotId = snap?.id;
      }
      if (targetSnapshotId) {
        const { runFinanceDiagnosis } = await import("./diagnosis.service");
        const newCycle = await runFinanceDiagnosis(updated.businessId, targetSnapshotId, actorId, workspaceId);
        await emitAuditEvent({
          eventName: AUDIT_EVENTS.OWNER_FINANCE_REASSESSMENT_TRIGGERED,
          actorId,
          workspaceId,
          entityType: "OwnerFinanceCycle",
          entityId: newCycle.id,
          payload: { trigger: "action_completed", triggerActionId: actionId },
        });
      }
    } catch {
      // Re-diagnosis failure must not fail the action update — advisory only.
    }
  }

  return updated;
}

export async function getFinanceAction(actionId: string, workspaceId: string) {
  const action = await db.ownerFinanceAction.findFirst({
    where: { id: actionId, workspaceId },
    include: { verifications: { orderBy: { createdAt: "desc" } } },
  });
  if (!action) throw new NotFoundError("OwnerFinanceAction", actionId);
  return action;
}
