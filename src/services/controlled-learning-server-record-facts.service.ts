/**
 * Server-derived facts for a Learning candidate submitted through the public API.
 *
 * A request body may NAME an owner decision, an action and an outcome, but it may never ASSERT what they establish. The facts used
 * to classify an API-created candidate (decision approved, action taken, outcome recorded and when) are read here from the
 * server's own records, scoped to the verified workspace and the business the actor is authorised for, and are accepted only when
 * the three records are the same process-execution chain the verification bridge itself uses:
 *   approval (owner_approval_memory, approved)  <-  task.approvalMemoryId
 *   task (process_execution_tasks, completed)   <-  task.outcomeId, outcome.taskKey
 *   outcome (owner_action_outcomes, verified)
 * Anything else (unknown ids, another workspace's or business's records, records that do not link to each other, a task that was not
 * completed, an outcome that was not verified, a withdrawn approval) is NOT verified: the candidate is kept as an unverified
 * candidate and nothing is inferred in its favour. Finance-domain candidates are created by the finance bridge from its own
 * verification records, not through this path, so a finance reference here stays unverified.
 */
import type { PrismaClient } from "@/generated/prisma/client";

export interface ServerRecordFacts {
  /** True only when all three records resolve, link to each other, belong to the business, and establish their facts. */
  referencesVerified: boolean;
  ownerDecisionApproved: boolean;
  actionTaken: boolean;
  outcomeRecorded: boolean;
  /** The server record's own verification time; null unless the references are verified. Never a client value. */
  outcomeRecordedAt: Date | null;
  /** The actors the server recorded as having completed the action and verified the outcome (null when unknown): a reviewer must be neither. */
  completedByUserId: string | null;
  verifiedByActorId: string | null;
  /** When the server recorded the action as completed (null when not established). */
  actionCompletedAt: Date | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NONE: ServerRecordFacts = { referencesVerified: false, ownerDecisionApproved: false, actionTaken: false, outcomeRecorded: false, outcomeRecordedAt: null, completedByUserId: null, verifiedByActorId: null, actionCompletedAt: null };

export async function resolveServerRecordFacts(
  prisma: Pick<PrismaClient, "processExecutionTask" | "ownerActionOutcome" | "ownerApprovalMemory">,
  ref: { workspaceId: string; businessId: string; ownerDecisionId: string; actionId: string; outcomeId: string }
): Promise<ServerRecordFacts> {
  // The decision and action ids are database UUIDs; anything else cannot name a record and must not reach the query layer.
  if (!UUID.test(ref.ownerDecisionId) || !UUID.test(ref.actionId)) return NONE;

  const [approval, task, outcome] = await Promise.all([
    prisma.ownerApprovalMemory.findFirst({ where: { id: ref.ownerDecisionId, workspaceId: ref.workspaceId }, select: { id: true, approvalStatus: true } }),
    prisma.processExecutionTask.findFirst({ where: { id: ref.actionId, workspaceId: ref.workspaceId }, select: { id: true, taskKey: true, businessId: true, completedAt: true, completedByUserId: true, outcomeId: true, approvalMemoryId: true } }),
    prisma.ownerActionOutcome.findFirst({ where: { id: ref.outcomeId, workspaceId: ref.workspaceId }, select: { id: true, taskKey: true, businessId: true, verifiedAt: true, verifiedByActorId: true } }),
  ]);
  if (!approval || !task || !outcome) return NONE;

  const linked =
    task.approvalMemoryId === approval.id &&
    task.outcomeId === outcome.id &&
    outcome.taskKey === task.taskKey &&
    outcome.businessId === ref.businessId &&
    (task.businessId ?? outcome.businessId) === ref.businessId;
  if (!linked) return NONE;

  const ownerDecisionApproved = approval.approvalStatus === "approved";
  const actionTaken = task.completedAt != null;
  const outcomeRecorded = outcome.verifiedAt != null;
  return {
    referencesVerified: ownerDecisionApproved && actionTaken && outcomeRecorded,
    ownerDecisionApproved,
    actionTaken,
    outcomeRecorded,
    outcomeRecordedAt: ownerDecisionApproved && actionTaken && outcomeRecorded ? outcome.verifiedAt : null,
    actionCompletedAt: ownerDecisionApproved && actionTaken ? task.completedAt : null,
    completedByUserId: task.completedByUserId ?? null,
    verifiedByActorId: outcome.verifiedByActorId ?? null,
  };
}
