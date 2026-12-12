/**
 * Governed link between the finance/process correction engine (ProcessExecutionTask) and delegated execution
 * (DelegatedTask). No third engine: delegation REUSES assignDelegatedTask (authority, location, money, audit, proof
 * requirement) and completion REUSES completeProcessTask (evidence gate, reassessment) and the existing
 * RECORD_OUTCOME / VERIFY_OUTCOME actions. The link is DelegatedTask.processExecutionTaskKey (unique per workspace).
 *
 * Guards: one delegated task per source task (idempotent, race-safe); owner-only / never-auto / non-actionable and
 * terminal source tasks are not delegable (an owner approval is never delegated, and a stale approval cannot be
 * reused once the task has moved on); the location must belong to the source task's business; the amount defaults to
 * the task's cost estimate and is checked against BOTH the assigner's and the worker's authority; completion of the
 * source task needs the delegated task approved-complete AND an accepted proof, and never auto-records the outcome.
 */
import { db } from "@/lib/db";
import { BadRequestError, NotFoundError } from "@/infra/errors";
import { assignDelegatedTask, type AssignedTask } from "@/services/execution/task-assignment.service";
import { claimProcessTaskForDelegation, completeProcessTask, type CompleteTaskResult } from "@/services/owner-mode/process-execution-bridge.service";
import { DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofStatus, ProofType, ProofRiskLevel } from "@/domain/execution/proof";

type Tx = {
  processExecutionTask: { findFirst(a: unknown): Promise<unknown>; updateMany(a: unknown): Promise<{ count: number }> };
  workspaceLocation: { findFirst(a: unknown): Promise<unknown> };
};
interface SourceTask { id: string; businessId: string | null; status: string; executionRoute: string; approvalLevel: string; ownerVisibleSummary: string; costEstimate: { toString(): string } | null; sourceFamily: string }

export interface DelegateProcessTaskInput {
  workspaceId: string;
  actorId: string;
  taskKey: string;
  assignedUserId: string;
  locationId?: string | null;
  taskType?: string | null;
  /** Minor units. Defaults to the source task's cost estimate; never inferred upward. */
  amountCents?: number | null;
  proofType?: ProofType;
  requiredFields?: string[];
}

function minorUnits(costEstimate: { toString(): string } | null): number | null {
  if (costEstimate == null) return null;
  const n = Math.round(Number(costEstimate.toString()) * 100);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export async function delegateProcessTask(input: DelegateProcessTaskInput): Promise<AssignedTask & { alreadyDelegated: boolean }> {
  const existing = (await db.delegatedTask.findFirst({ where: { workspaceId: input.workspaceId, processExecutionTaskKey: input.taskKey }, select: { id: true, status: true, assignedUserId: true, proofRequirementId: true } })) as { id: string; status: string; assignedUserId: string | null; proofRequirementId: string | null } | null;
  if (existing) {
    if (existing.assignedUserId !== input.assignedUserId) throw new BadRequestError("This task is already delegated to someone else.");
    const proof = await db.proof.findFirst({ where: { taskId: existing.id, workspaceId: input.workspaceId }, orderBy: { createdAt: "desc" }, select: { id: true } });
    return { taskId: existing.id, workspaceId: input.workspaceId, status: existing.status as DelegatedTaskStatus, proofRequirementId: existing.proofRequirementId, proofId: proof?.id ?? null, alreadyDelegated: true };
  }
  const src = (await db.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey: input.taskKey } })) as SourceTask | null;
  if (!src) throw new NotFoundError("ProcessExecutionTask", input.taskKey);
  let amountCents = input.amountCents ?? minorUnits(src.costEstimate);
  const cost = minorUnits(src.costEstimate);
  if (input.amountCents != null && cost != null && input.amountCents > cost) throw new BadRequestError("The delegated amount cannot exceed the task's approved cost estimate.");
  if (amountCents === 0) amountCents = null;
  try {
    const r = await assignDelegatedTask({
      workspaceId: input.workspaceId, actorId: input.actorId, title: src.ownerVisibleSummary.slice(0, 200),
      assignedUserId: input.assignedUserId, locationId: input.locationId ?? null, taskType: input.taskType ?? "process_correction", amountCents,
      processExecutionTaskKey: input.taskKey,
      requireProof: { proofType: input.proofType ?? ProofType.DOCUMENT, requiredFields: input.requiredFields ?? ["note"], riskLevel: amountCents ? ProofRiskLevel.MEDIUM : ProofRiskLevel.LOW },
      inTx: async (rawTx) => {
        const tx = rawTx as Tx;
        // Claimed inside the transaction: the approval/state seen here is the one acted on (no stale approval).
        const claimed = await claimProcessTaskForDelegation(tx, input.workspaceId, input.taskKey, new Date());
        if ("error" in claimed) throw new BadRequestError(claimed.error);
        if (input.locationId) {
          const loc = (await tx.workspaceLocation.findFirst({ where: { id: input.locationId, workspaceId: input.workspaceId }, select: { businessId: true } })) as { businessId: string | null } | null;
          if (!loc) throw new BadRequestError("That location is not in this workspace.");
          if (claimed.businessId && loc.businessId && loc.businessId !== claimed.businessId) throw new BadRequestError("That location belongs to a different business.");
        }
      },
    });
    return { ...r, alreadyDelegated: false };
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") throw new BadRequestError("This task is already delegated.");
    throw e;
  }
}

export type FinalizeResult = CompleteTaskResult | { ok: false; reason: string; code: "INVALID_TRANSITION" | "NOT_FOUND_OR_FORBIDDEN" | "EVIDENCE_REQUIRED" };

/**
 * Close the source task from the delegated work: only when the delegated task is APPROVED_COMPLETE with an ACCEPTED
 * proof. Idempotent (a completed source task is returned as-is). The business outcome is NOT recorded here — the
 * objective stays open until RECORD_OUTCOME / VERIFY_OUTCOME run on measured results.
 */
export async function finalizeDelegatedProcessTask(input: { workspaceId: string; delegatedTaskId: string; actorId: string; actorRole: string }): Promise<FinalizeResult & { alreadyCompleted?: boolean }> {
  const dt = (await db.delegatedTask.findFirst({ where: { id: input.delegatedTaskId, workspaceId: input.workspaceId }, select: { status: true, processExecutionTaskKey: true } })) as { status: string; processExecutionTaskKey: string | null } | null;
  if (!dt || !dt.processExecutionTaskKey) return { ok: false, reason: "No linked process task.", code: "NOT_FOUND_OR_FORBIDDEN" };
  const src = (await db.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey: dt.processExecutionTaskKey }, select: { id: true, businessId: true, status: true } })) as { id: string; businessId: string | null; status: string } | null;
  if (!src) return { ok: false, reason: "No linked process task.", code: "NOT_FOUND_OR_FORBIDDEN" };
  if (src.status !== "IN_PROGRESS") return { ok: true, taskId: src.id, reassessmentId: null, alreadyCompleted: true };
  if (dt.status !== DelegatedTaskStatus.APPROVED_COMPLETE) return { ok: false, reason: "The delegated work has not been approved complete.", code: "INVALID_TRANSITION" };
  const proof = (await db.proof.findFirst({ where: { taskId: input.delegatedTaskId, workspaceId: input.workspaceId, status: ProofStatus.ACCEPTED }, orderBy: { createdAt: "desc" }, select: { id: true } })) as { id: string } | null;
  if (!proof) return { ok: false, reason: "No accepted proof for the delegated work.", code: "EVIDENCE_REQUIRED" };
  return completeProcessTask({ workspaceId: input.workspaceId, businessId: src.businessId, actorId: input.actorId, actorRole: input.actorRole, taskKey: dt.processExecutionTaskKey, evidenceRefs: [`delegated-proof:${proof.id}`], outcomeNotes: `Executed via delegated task ${input.delegatedTaskId}` });
}
