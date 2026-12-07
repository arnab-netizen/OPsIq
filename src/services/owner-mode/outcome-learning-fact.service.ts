/**
 * Append-only human attestation of the positive learning-gate facts (implementation quality, attribution, profit
 * confidence) and the eligibility reassessment after an owner learning review.
 *
 * Gates are unchanged: a favourable value reaches the gate only from an INDEPENDENT attestation (attester is not the
 * task's completer). Adverse values are honoured from any provenance (negative evidence is never discarded).
 * SELF_ATTESTED / UNKNOWN favourable values stay unproven (null) and are still stored for audit.
 */
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { ConflictError, NotFoundError } from "@/infra/errors";
import {
  AttributionStatus, ImplementationQualityStatus, OwnerLearningApproval, ProfitImpactConfidence, determineLearningEligibility,
} from "@/domain/execution/learning-gate";
import { buildProcessLearningGateInput, type OwnerOutcomeClassificationName, type ProcessLearningFacts } from "@/domain/execution/process-learning-gate-inputs";
import { z } from "zod/v4";

export const OUTCOME_FACT_KEYS = ["QUALITY", "ATTRIBUTION", "PROFIT_CONFIDENCE"] as const;
export type OutcomeFactKey = (typeof OUTCOME_FACT_KEYS)[number];

const VALUES: Record<OutcomeFactKey, readonly string[]> = {
  QUALITY: Object.values(ImplementationQualityStatus),
  ATTRIBUTION: Object.values(AttributionStatus),
  PROFIT_CONFIDENCE: Object.values(ProfitImpactConfidence),
};
/** Values that are adverse or non-committal: honoured from any provenance because they can only block learning. */
const ADVERSE: Record<OutcomeFactKey, ReadonlySet<string>> = {
  QUALITY: new Set(["NOT_ASSESSED", "WEAK", "POOR", "INVALID_EXECUTION", "ATTRIBUTION_BLOCKED"]),
  ATTRIBUTION: new Set(["UNCLEAR", "CONFLICTED", "NOT_ATTRIBUTABLE"]),
  PROFIT_CONFIDENCE: new Set(["ESTIMATED_FROM_DEFAULTS", "INSUFFICIENT_DATA", "NOT_CALCULATED"]),
};

export const attestOutcomeFactSchema = z.object({
  factKey: z.enum(OUTCOME_FACT_KEYS),
  value: z.string().min(1).max(64),
  evidenceRef: z.string().trim().min(1).max(2000),
  uncertainty: z.string().trim().max(2000).optional(),
  /** Id of the current head being corrected; omit for the first attestation. */
  supersedesId: z.string().uuid().optional(),
}).strict().refine((b) => VALUES[b.factKey].includes(b.value), { message: "value is not valid for factKey", path: ["value"] });
export type AttestOutcomeFactInput = z.infer<typeof attestOutcomeFactSchema>;

type FactRow = { id: string; factKey: string; value: string; provenance: string; supersedesId: string | null };

/** Current (head) facts of an outcome: rows no other row supersedes. */
export async function currentOutcomeFacts(workspaceId: string, outcomeId: string): Promise<FactRow[]> {
  const rows = (await db.outcomeLearningFact.findMany({
    where: { workspaceId, outcomeId },
    select: { id: true, factKey: true, value: true, provenance: true, supersedesId: true },
    orderBy: { createdAt: "asc" },
  })) as FactRow[];
  const superseded = new Set(rows.map((r) => r.supersedesId).filter((x): x is string => !!x));
  return rows.filter((r) => !superseded.has(r.id));
}

/** Gate facts recoverable from attestations. Favourable values need INDEPENDENT provenance; adverse values count from any. */
export function gateFactsFromAttestations(rows: FactRow[]): Pick<ProcessLearningFacts, "implementationQuality" | "attributionStatus" | "profitImpactConfidence" | "profitImpactRequired"> {
  const usable = (k: OutcomeFactKey): string | null => {
    const r = rows.find((x) => x.factKey === k);
    if (!r) return null;
    return r.provenance === "INDEPENDENT" || ADVERSE[k].has(r.value) ? r.value : null;
  };
  const quality = usable("QUALITY");
  const attribution = usable("ATTRIBUTION");
  const profit = usable("PROFIT_CONFIDENCE");
  return {
    implementationQuality: quality as ImplementationQualityStatus | null,
    attributionStatus: attribution as AttributionStatus | null,
    // An attested profit-confidence statement means profit impact was assessed for this outcome.
    profitImpactRequired: profit ? true : null,
    profitImpactConfidence: profit as ProfitImpactConfidence | null,
  };
}

export async function attestOutcomeFact(workspaceId: string, actorId: string, outcomeId: string, input: AttestOutcomeFactInput) {
  const outcome = await db.ownerActionOutcome.findFirst({ where: { id: outcomeId, workspaceId }, select: { id: true, taskKey: true } });
  if (!outcome?.taskKey) throw new NotFoundError("OwnerActionOutcome", outcomeId);
  const task = await db.processExecutionTask.findFirst({
    where: { workspaceId, taskKey: outcome.taskKey }, select: { businessId: true, completedByUserId: true },
  });
  if (!task?.businessId) throw new ConflictError("Outcome has no business-scoped process task; facts cannot be attested", { outcomeId });
  const provenance = !task.completedByUserId ? "UNKNOWN" : task.completedByUserId === actorId ? "SELF_ATTESTED" : "INDEPENDENT";
  const id = crypto.randomUUID();
  const businessId = task.businessId;
  return db.$transaction(async (tx: typeof db) => {
    const heads = (await tx.outcomeLearningFact.findMany({ where: { workspaceId, outcomeId, factKey: input.factKey }, select: { id: true, supersedesId: true } })) as { id: string; supersedesId: string | null }[];
    const superseded = new Set(heads.map((h) => h.supersedesId).filter((x): x is string => !!x));
    const head = heads.find((h) => !superseded.has(h.id));
    if ((head?.id ?? null) !== (input.supersedesId ?? null)) throw new ConflictError("Fact chain head changed; reload and correct the current head", { factKey: input.factKey });
    const row = await tx.outcomeLearningFact.create({
      data: {
        id, workspaceId, businessId, outcomeId, taskKey: outcome.taskKey, factKey: input.factKey, value: input.value,
        provenance, attestedById: actorId, evidenceRef: input.evidenceRef, uncertainty: input.uncertainty ?? null, supersedesId: input.supersedesId ?? null,
      },
    });
    await emitAuditEvent({
      eventName: AUDIT_EVENTS.OWNER_OUTCOME_LEARNING_FACT_ATTESTED, actorId, entityType: "outcome_learning_fact", entityId: id, workspaceId,
      payload: { outcomeId, factKey: input.factKey, value: input.value, provenance, supersedesId: input.supersedesId ?? null }, visibility: "internal",
    }, tx as never);
    return row as { id: string; provenance: string };
  });
}

const APPROVAL_BY_DECISION: Record<string, OwnerLearningApproval> = {
  APPROVED: OwnerLearningApproval.APPROVED, REJECTED: OwnerLearningApproval.REJECTED, DEFERRED: OwnerLearningApproval.PENDING,
};

/**
 * Re-run the unchanged learning gate for a candidate with the facts and the latest ControlledLearningReview now on record.
 * Read-only on governed records; the verdict is audited (the candidate's stored creation-time verdict is not rewritten).
 */
export async function reassessLearningEligibility(workspaceId: string, actorId: string, candidateId: string) {
  const candidate = await db.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { id: true, metadata: true } });
  if (!candidate) throw new NotFoundError("ControlledLearningCandidate", candidateId);
  const meta = JSON.parse(candidate.metadata || "{}") as { domain?: string; outcomeId?: string; verificationClassification?: OwnerOutcomeClassificationName };
  if (meta.domain !== "process_execution" || !meta.outcomeId || !meta.verificationClassification) throw new ConflictError("Candidate is not a process-execution learning candidate", { candidateId });
  const { recoverProcessLearningFacts } = await import("./process-learning-facts.service");
  const outcome = await db.ownerActionOutcome.findFirst({ where: { id: meta.outcomeId, workspaceId }, select: { taskKey: true, externalEventFlag: true } });
  if (!outcome?.taskKey) throw new NotFoundError("OwnerActionOutcome", meta.outcomeId);
  const task = await db.processExecutionTask.findFirst({ where: { workspaceId, taskKey: outcome.taskKey }, select: { id: true, requiredEvidence: true } });
  if (!task) throw new NotFoundError("ProcessExecutionTask", outcome.taskKey);
  const review = await db.controlledLearningReview.findFirst({ where: { workspaceId, candidateId }, orderBy: { reviewedAt: "desc" }, select: { decision: true } });
  const stored = await recoverProcessLearningFacts(workspaceId, { ...task, outcomeId: meta.outcomeId }, { externalEventFlag: outcome.externalEventFlag });
  const gate = buildProcessLearningGateInput({
    ...Object.fromEntries(Object.entries(stored).filter(([, v]) => v != null)),
    ownerLearningApproval: review ? APPROVAL_BY_DECISION[review.decision] ?? OwnerLearningApproval.PENDING : OwnerLearningApproval.PENDING,
    classification: meta.verificationClassification,
  });
  const result = gate.ok ? { ok: true as const, verdict: determineLearningEligibility(gate.input) } : { ok: false as const, unprovenFacts: gate.missing };
  await emitAuditEvent({
    eventName: AUDIT_EVENTS.OWNER_OUTCOME_LEARNING_REASSESSED, actorId, entityType: "controlled_learning_candidate", entityId: candidateId, workspaceId,
    payload: { outcomeId: meta.outcomeId, ...result }, visibility: "internal",
  });
  return result;
}
