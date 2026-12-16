/**
 * Simulated Level 3/4 execution of a governed owner task (G11). The consumer of `decideTransferExecution`: it re-reads the
 * CURRENT facts of a ProcessExecutionTask (status = per-instance approval, cost estimate = exposure, severity = risk class,
 * the active standing instruction when a scope is supplied) and either records a SIMULATED execution or holds/refuses it.
 * No adapter here performs a real payment, communication or external change: the "execution" is an audited record only, so
 * the whole path runs on synthetic data. One simulated execution per task and level (idempotent: a second call is a duplicate
 * and refused). Terminal tasks cannot be executed. The task row itself is never mutated.
 */
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { NotFoundError } from "@/infra/errors";
import { decideTransferExecution, type ExecutionDecision, type ExecutionLevel } from "@/domain/owner-strategy/transfer-execution-gate";
import { evaluateStandingAuthority } from "@/services/owner-mode/owner-load.service";

const TERMINAL = new Set(["COMPLETED", "OUTCOME_RECORDED", "OUTCOME_VERIFIED", "OUTCOME_DISPUTED", "REJECTED", "CANCELLED", "DECLINED"]);
const RISK_BY_SEVERITY: Record<string, string> = { LOW: "low", MEDIUM: "medium", HIGH: "high", CRITICAL: "critical" };

export interface SimulatedExecutionInput {
  workspaceId: string; actorId: string; taskKey: string; level: ExecutionLevel;
  /** Owner-set ceiling for this execution's financial exposure. */
  exposureLimit: number | null;
  /** Level 4: the standing-instruction scope/action that would cover this task. */
  standing?: { scope: string; actionType: string };
  independentVerification?: boolean;
}
export interface SimulatedExecutionResult extends ExecutionDecision { executed: boolean; simulated: true }

export async function runSimulatedTransferExecution(input: SimulatedExecutionInput): Promise<SimulatedExecutionResult> {
  const task = await db.processExecutionTask.findFirst({
    where: { workspaceId: input.workspaceId, taskKey: input.taskKey },
    select: { id: true, businessId: true, status: true, severity: true, costEstimate: true },
  });
  if (!task) throw new NotFoundError("ProcessExecutionTask", input.taskKey);
  const executedBefore = await db.auditEvent.count({
    where: { workspaceId: input.workspaceId, entityId: task.id, eventName: AUDIT_EVENTS.OWNER_TRANSFER_EXECUTION_SIMULATED },
  });
  const amount = task.costEstimate == null ? null : Number(task.costEstimate);
  const riskClass = RISK_BY_SEVERITY[String(task.severity).toUpperCase()] ?? null;
  const standing = input.level === 4 && input.standing
    ? await evaluateStandingAuthority({ workspaceId: input.workspaceId, businessId: task.businessId, scope: input.standing.scope, actionType: input.standing.actionType, amount, riskClass })
    : null;
  const terminal = TERMINAL.has(task.status);
  const decision: ExecutionDecision = terminal
    ? { decision: "refuse", reasons: ["The task is already closed; it cannot be executed again."] }
    : decideTransferExecution({
        level: input.level, adapterMode: "simulated", amount, exposureLimit: input.exposureLimit, riskClass,
        idempotencyKeyAlreadyUsed: executedBefore > 0,
        perInstanceApproval: { granted: task.status === "APPROVED", revoked: false, expired: false },
        standingAuthority: standing ? { outcome: standing.outcome } : null,
        independentVerification: input.independentVerification === true, prohibited: false,
      });
  const executed = decision.decision === "execute";
  await emitAuditEvent({
    workspaceId: input.workspaceId, actorId: input.actorId, actorType: "user",
    eventName: executed ? AUDIT_EVENTS.OWNER_TRANSFER_EXECUTION_SIMULATED : AUDIT_EVENTS.OWNER_TRANSFER_EXECUTION_HELD,
    entityType: "process_execution_task", entityId: task.id,
    payload: { level: input.level, decision: decision.decision, reasons: decision.reasons, amount, riskClass, simulated: true }, visibility: "internal",
  });
  return { ...decision, executed, simulated: true };
}
