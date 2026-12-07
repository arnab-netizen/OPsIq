/**
 * Governed sources for process-execution learning-gate facts that are actually persisted.
 * Only facts with a real record are returned; everything else stays null (unproven → the gate fails closed).
 * Negative evidence (disputed/tampered/rejected/overridden proof, external-event interference) is always honoured;
 * a favourable value is returned only when a stored record states it (OutcomeLearningFact, independent provenance).
 */
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { ConflictError, NotFoundError } from "@/infra/errors";
import { AttributionStatus, ImplementationQualityStatus, ProofGateStatus } from "@/domain/execution/learning-gate";
import type { ProcessLearningFacts } from "@/domain/execution/process-learning-gate-inputs";
import { currentOutcomeFacts, gateFactsFromAttestations } from "./outcome-learning-fact.service";

type ProofRow = { status: string; tamperSuspected: boolean; duplicateFlagged: boolean; ownerOverrideStatus: string | null };

/** Collapse the proofs linked to a task into the gate's proof status. Any adverse proof outweighs an accepted one. */
export function proofGateStatusFor(proofs: ProofRow[]): ProofGateStatus {
  if (proofs.length === 0) return ProofGateStatus.NO_PROOF;
  if (proofs.some((p) => p.tamperSuspected || p.duplicateFlagged || p.status === "DISPUTED")) return ProofGateStatus.DISPUTED;
  if (proofs.some((p) => p.ownerOverrideStatus || p.status === "OVERRIDDEN_NOT_VERIFIED")) return ProofGateStatus.OVERRIDDEN_NOT_VERIFIED;
  if (proofs.some((p) => p.status === "REJECTED")) return ProofGateStatus.REJECTED;
  if (proofs.some((p) => p.status === "ACCEPTED")) return ProofGateStatus.ACCEPTED;
  return ProofGateStatus.PENDING;
}

type QualityEvent = { eventType: string; severity: string; status: string };

/**
 * Implementation quality from governed OperationalEvent (COMPLAINT/REWORK) rows linked to the task's proofs.
 * Negative evidence only: a live REWORK or HIGH/CRITICAL complaint => POOR; any other live complaint => WEAK.
 * No linked event proves nothing (null) - absence of complaints is not evidence of quality.
 */
export function implementationQualityFor(events: QualityEvent[]): ImplementationQualityStatus | null {
  const live = events.filter((e) => e.status !== "DISMISSED" && e.status !== "DUPLICATE");
  if (live.length === 0) return null;
  if (live.some((e) => e.eventType === "REWORK" || e.severity === "HIGH" || e.severity === "CRITICAL")) return ImplementationQualityStatus.POOR;
  return ImplementationQualityStatus.WEAK;
}

export async function recoverProcessLearningFacts(
  workspaceId: string,
  task: { id: string; requiredEvidence: string[]; outcomeId?: string | null },
  outcome: { externalEventFlag: boolean },
): Promise<Omit<ProcessLearningFacts, "classification">> {
  const proofs = (await db.proof.findMany({
    where: { workspaceId, processExecutionTaskId: task.id },
    select: { status: true, tamperSuspected: true, duplicateFlagged: true, ownerOverrideStatus: true },
  })) as ProofRow[];
  const proofIds = (await db.proof.findMany({ where: { workspaceId, processExecutionTaskId: task.id }, select: { id: true } })) as { id: string }[];
  const qualityEvents = proofIds.length
    ? ((await db.operationalEvent.findMany({
        where: { workspaceId, relatedProofId: { in: proofIds.map((p) => p.id) } },
        select: { eventType: true, severity: true, status: true },
      })) as QualityEvent[])
    : [];
  // Positive facts come only from append-only human attestations (favourable ones need independent provenance).
  const attested = task.outcomeId ? gateFactsFromAttestations(await currentOutcomeFacts(workspaceId, task.outcomeId)) : {};
  return {
    // Stored adverse evidence outranks any attested quality.
    implementationQuality: implementationQualityFor(qualityEvents) ?? attested.implementationQuality ?? null,
    proofStatus: proofGateStatusFor(proofs),
    proofRequired: task.requiredEvidence.length > 0,
    // Recorded external interference outranks any attested attribution.
    attributionStatus: outcome.externalEventFlag ? AttributionStatus.CONFLICTED : attested.attributionStatus ?? null,
    profitImpactRequired: attested.profitImpactRequired ?? null,
    profitImpactConfidence: attested.profitImpactConfidence ?? null,
  };
}

/** Owner links an existing proof to a process-execution task of the same workspace. Idempotent; never re-points a linked proof. */
export async function linkProofToProcessTask(workspaceId: string, actorId: string, proofId: string, taskKey: string): Promise<{ taskId: string; proofId: string }> {
  const task = await db.processExecutionTask.findFirst({ where: { workspaceId, taskKey }, select: { id: true } });
  if (!task) throw new NotFoundError("ProcessExecutionTask", taskKey);
  const proof = await db.proof.findFirst({ where: { id: proofId, workspaceId }, select: { id: true, processExecutionTaskId: true } });
  if (!proof) throw new NotFoundError("Proof", proofId);
  if (proof.processExecutionTaskId === task.id) return { taskId: task.id, proofId };
  if (proof.processExecutionTaskId) throw new ConflictError("Proof is already linked to a different task", { proofId });
  const res = await db.proof.updateMany({ where: { id: proofId, workspaceId, processExecutionTaskId: null }, data: { processExecutionTaskId: task.id } });
  if (res.count !== 1) throw new ConflictError("Proof was linked concurrently; reload", { proofId });
  await emitAuditEvent({
    eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_PROOF_LINKED, actorId, entityType: "proof", entityId: proofId, workspaceId,
    payload: { taskKey, taskId: task.id }, visibility: "internal",
  });
  return { taskId: task.id, proofId };
}
