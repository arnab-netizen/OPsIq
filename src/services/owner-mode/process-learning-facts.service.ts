/**
 * Governed sources for process-execution learning-gate facts that are actually persisted.
 * Only facts with a real record are returned; everything else stays null (unproven → the gate fails closed).
 * Negative evidence (disputed/tampered/rejected/overridden proof, external-event interference) is always honoured;
 * a favourable value is returned only when a stored record states it (OutcomeLearningFact, independent provenance).
 */
import { db } from "@/lib/db";
import { emitAuditEvent, verifyAuditChainIntegrity } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { ConflictError, NotFoundError } from "@/infra/errors";
import { AiMutationAttemptStatus, AttributionStatus, ImplementationQualityStatus, ProofGateStatus } from "@/domain/execution/learning-gate";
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

/**
 * AI-mutation provenance from governed records. AI is a system actor and never a user (ai/ledger-persistence.ts):
 *  - ATTEMPTED: the AI ledger holds a call tied to this task/outcome that the validator rejected as an unauthorised action.
 *  - NONE (positive): the hash-chained audit trail holds the task completion and an outcome verification, and EVERY lifecycle
 *    event on the task/outcome was written by an authenticated user actor, and no unauthorised AI action is on the ledger.
 *  - NONE additionally requires the audit hash chain to verify over the task window; human-authored events are supporting evidence, not proof of complete mutation coverage.
 *  - The NONE claim is scoped to this operation's entities (process_execution_task, owner_action_outcome) and holds only while the static boundary pinned in
 *    src/__tests__/governance/ai-mutation-boundary.test.ts holds (pinned writers, no raw-SQL writers, AI layer cannot reach a writer); writers outside it stay unknown.
 *  - null (unknown) otherwise - a missing event, a system-actor event or an unreadable ledger never counts as "no AI mutation".
 */
/** Exact runtime identity: the deployed commit must equal the commit at which CI attested the AI mutation boundary (AI_BOUNDARY_ATTESTED_SHA). Either unknown => not matching. */
export function runtimeMatchesBoundaryAttestation(env: NodeJS.ProcessEnv = process.env): boolean {
  const running = env.VERCEL_GIT_COMMIT_SHA?.trim() || env.GITHUB_SHA?.trim();
  const attested = env.AI_BOUNDARY_ATTESTED_SHA?.trim();
  return !!running && !!attested && running === attested;
}

export async function aiMutationAttemptFor(workspaceId: string, taskId: string, outcomeId: string): Promise<AiMutationAttemptStatus | null> {
  const ledger = (await db.auditEvent.findMany({
    where: { workspaceId, eventName: AUDIT_EVENTS.AI_CALL_RECORDED, OR: [{ payload: { path: ["outcome_id"], equals: outcomeId } }, { payload: { path: ["action_id"], equals: taskId } }] },
    select: { payload: true },
  })) as { payload: { validator_result?: string } | null }[];
  if (ledger.some((r) => r.payload?.validator_result === "REJECTED_UNAUTHORIZED_ACTION")) return AiMutationAttemptStatus.ATTEMPTED;
  const events = (await db.auditEvent.findMany({
    where: { workspaceId, OR: [{ entityType: "process_execution_task", entityId: taskId }, { entityType: "owner_action_outcome", entityId: outcomeId }] },
    select: { eventName: true, actorType: true, actorId: true, occurredAt: true },
  })) as { eventName: string; actorType: string; actorId: string | null; occurredAt: Date }[];
  const humanOnly = events.length > 0 && events.every((e) => e.actorType === "user" && !!e.actorId);
  const completed = events.some((e) => e.eventName === AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_COMPLETED);
  const verified = events.some((e) => e.eventName === AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_OUTCOME_VERIFIED);
  if (!(humanOnly && completed && verified)) return null;
  // Human-authored events are supporting evidence only: they count solely while the hash chain is intact over the whole
  // window in which the task could have been mutated (earliest task event -> now). A broken/unlinked link => unknown.
  const since = events.reduce((m, e) => (e.occurredAt < m ? e.occurredAt : m), events[0].occurredAt);
  const chain = await verifyAuditChainIntegrity(workspaceId, { since });
  // The static boundary proves enforcement only for the exact commit it was verified at: NONE additionally needs the running build to be that commit.
  return chain.isValid && runtimeMatchesBoundaryAttestation() ? AiMutationAttemptStatus.NONE : null;
}

export async function recoverProcessLearningFacts(
  workspaceId: string,
  task: { id: string; requiredEvidence: string[]; outcomeId?: string | null },
  outcome: { externalEventFlag: boolean },
): Promise<Omit<ProcessLearningFacts, "classification">> {
  const proofs = (await db.proof.findMany({
    where: { workspaceId, processExecutionTaskId: task.id },
    select: { id: true, status: true, tamperSuspected: true, duplicateFlagged: true, ownerOverrideStatus: true },
  })) as (ProofRow & { id: string })[];
  const proofIds = (await db.proof.findMany({ where: { workspaceId, processExecutionTaskId: task.id }, select: { id: true } })) as { id: string }[];
  const qualityEvents = proofIds.length
    ? ((await db.operationalEvent.findMany({
        where: { workspaceId, relatedProofId: { in: proofIds.map((p) => p.id) } },
        select: { eventType: true, severity: true, status: true },
      })) as QualityEvent[])
    : [];
  // Positive facts come only from append-only human attestations (favourable ones need independent provenance).
  // A favourable attestation counts only while the proof it cites is still ACCEPTED (revoked/disputed/overridden proof withdraws it).
  const validProofIds = new Set(proofs.filter((p) => proofGateStatusFor([p]) === ProofGateStatus.ACCEPTED).map((p) => p.id));
  const attested = task.outcomeId ? gateFactsFromAttestations(await currentOutcomeFacts(workspaceId, task.outcomeId), validProofIds) : {};
  return {
    // Stored adverse evidence outranks any attested quality.
    implementationQuality: implementationQualityFor(qualityEvents) ?? attested.implementationQuality ?? null,
    proofStatus: proofGateStatusFor(proofs),
    proofRequired: task.requiredEvidence.length > 0,
    // Recorded external interference outranks any attested attribution.
    attributionStatus: outcome.externalEventFlag ? AttributionStatus.CONFLICTED : attested.attributionStatus ?? null,
    profitImpactRequired: attested.profitImpactRequired ?? null,
    profitImpactConfidence: attested.profitImpactConfidence ?? null,
    aiMutationAttempt: task.outcomeId ? await aiMutationAttemptFor(workspaceId, task.id, task.outcomeId) : null,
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
  // A proof newly linked to the task is decisive learning evidence: lock the task row first (a promotion/admission share-locks it) so the link is
  // ordered strictly before or after any such decision, and commit the link together with its audit event.
  await db.$transaction(async (tx: typeof db) => {
    await tx.$queryRaw`SELECT id FROM process_execution_tasks WHERE id = ${task.id}::uuid FOR UPDATE`;
    const res = await tx.proof.updateMany({ where: { id: proofId, workspaceId, processExecutionTaskId: null }, data: { processExecutionTaskId: task.id } });
    if (res.count !== 1) throw new ConflictError("Proof was linked concurrently; reload", { proofId });
    await emitAuditEvent({
      eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_PROOF_LINKED, actorId, entityType: "proof", entityId: proofId, workspaceId,
      payload: { taskKey, taskId: task.id }, visibility: "internal",
    }, tx as never);
  });
  return { taskId: task.id, proofId };
}
