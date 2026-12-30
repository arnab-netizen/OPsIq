/**
 * Append-only human attestation of the positive learning-gate facts (implementation quality, attribution, profit
 * confidence) and the eligibility reassessment after an owner learning review.
 *
 * Gates are unchanged: a favourable value reaches the gate only from an INDEPENDENT attestation (attester is neither the
 * task's completer nor the actor who recorded the outcome) whose evidence is a still-ACCEPTED proof of this task. Adverse values are honoured from any provenance (negative evidence is never discarded).
 * SELF_ATTESTED / UNKNOWN favourable values stay unproven (null) and are still stored for audit.
 */
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import type { Prisma } from "@/generated/prisma/client";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { ConflictError, NotFoundError } from "@/infra/errors";
import { resolveServerRecordFacts } from "@/services/controlled-learning-server-record-facts.service";
import { decisiveEvidenceVersion, evidenceUnchangedUnderLock, EVIDENCE_CHANGED_VIOLATION } from "@/services/controlled-learning-decisive-evidence.service";
import { findSubmitterId, type SubmitterReader } from "@/services/controlled-learning-review.service";
import { isApiIntakeFingerprint, API_INTAKE_FINGERPRINT_PREFIX } from "@/services/controlled-learning-intake-identity";
import { proofGateStatusFor, recoverProcessLearningFacts } from "./process-learning-facts.service";
import { ELIGIBILITY_IS_TERMINAL, classifyLearningCandidate, type ControlledLearningEligibilityStatus } from "@/domain/owner-mode/controlled-learning";
import {
  AttributionStatus, ImplementationQualityStatus, LEARNING_ELIGIBLE_STATUSES, OwnerLearningApproval, ProfitImpactConfidence, ProofGateStatus, determineLearningEligibility,
} from "@/domain/execution/learning-gate";
import { buildProcessLearningGateInput, type OwnerOutcomeClassificationName, type ProcessLearningFacts } from "@/domain/execution/process-learning-gate-inputs";
import { z } from "zod/v4";

export const OUTCOME_FACT_KEYS = ["QUALITY", "ATTRIBUTION", "PROFIT_CONFIDENCE"] as const;
export type OutcomeFactKey = (typeof OUTCOME_FACT_KEYS)[number];

const VALUES: Record<OutcomeFactKey, readonly string[]> = {
  QUALITY: Object.values(ImplementationQualityStatus),
  ATTRIBUTION: Object.values(AttributionStatus),
  // A human attestation is never a measurement: MEASURED needs a measured source, which does not exist, so it is not attestable.
  PROFIT_CONFIDENCE: Object.values(ProfitImpactConfidence).filter((v) => v !== ProfitImpactConfidence.MEASURED),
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
  /** Must be `proof:<uuid>` of an ACCEPTED proof linked to this outcome's task (checked server-side). */
  evidenceRef: z.string().trim().regex(/^proof:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "evidenceRef must be proof:<uuid>"),
  uncertainty: z.string().trim().max(2000).optional(),
  /** Id of the current head being corrected; omit for the first attestation. */
  supersedesId: z.string().uuid().optional(),
}).strict().refine((b) => VALUES[b.factKey].includes(b.value), { message: "value is not valid for factKey", path: ["value"] });
export type AttestOutcomeFactInput = z.infer<typeof attestOutcomeFactSchema>;

type FactRow = { id: string; factKey: string; value: string; provenance: string; supersedesId: string | null; evidenceRef: string; createdAt?: Date };

/** Current (head) facts of an outcome: rows no other row supersedes. */
export async function currentOutcomeFacts(workspaceId: string, outcomeId: string): Promise<FactRow[]> {
  const rows = (await db.outcomeLearningFact.findMany({
    where: { workspaceId, outcomeId },
    select: { id: true, factKey: true, value: true, provenance: true, supersedesId: true, evidenceRef: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  })) as FactRow[];
  const superseded = new Set(rows.map((r) => r.supersedesId).filter((x): x is string => !!x));
  return rows.filter((r) => !superseded.has(r.id));
}

/** Gate facts recoverable from attestations. Favourable values need INDEPENDENT provenance; adverse values count from any. */
export function gateFactsFromAttestations(rows: FactRow[], validProofIds: ReadonlySet<string>): Pick<ProcessLearningFacts, "implementationQuality" | "attributionStatus" | "profitImpactConfidence" | "profitImpactRequired"> {
  const usable = (k: OutcomeFactKey): string | null => {
    const r = rows.find((x) => x.factKey === k);
    if (!r) return null;
    const proofOk = validProofIds.has(r.evidenceRef.replace(/^proof:/, ""));
    return (r.provenance === "INDEPENDENT" && proofOk) || ADVERSE[k].has(r.value) ? r.value : null;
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
  const outcome = await db.ownerActionOutcome.findFirst({ where: { id: outcomeId, workspaceId }, select: { id: true, taskKey: true, businessId: true } });
  if (!outcome?.taskKey) throw new NotFoundError("OwnerActionOutcome", outcomeId);
  const task = await db.processExecutionTask.findFirst({
    where: { workspaceId, taskKey: outcome.taskKey }, select: { id: true, businessId: true, completedByUserId: true },
  });
  if (!task) throw new NotFoundError("ProcessExecutionTask", outcome.taskKey);
  // Scope: the task's own business; families without one use the business the outcome was recorded against, only if it is a real business of this workspace.
  let businessId = task.businessId;
  if (!businessId) {
    const b = await db.ownerBusiness.findFirst({ where: { id: outcome.businessId, workspaceId }, select: { id: true } }).catch(() => null);
    if (!b) throw new ConflictError("Outcome business scope cannot be established; facts cannot be attested", { outcomeId });
    businessId = b.id as string;
  }
  // Evidence must be a real proof of THIS task, still ACCEPTED (non-empty text is not evidence).
  const proofId = input.evidenceRef.slice("proof:".length);
  const proof = await db.proof.findFirst({ where: { id: proofId, workspaceId, processExecutionTaskId: task.id }, select: { status: true, tamperSuspected: true, duplicateFlagged: true, ownerOverrideStatus: true } });
  if (!proof || proofGateStatusFor([proof]) !== ProofGateStatus.ACCEPTED) throw new ConflictError("evidenceRef must be an ACCEPTED proof linked to this outcome's task", { evidenceRef: input.evidenceRef });
  // Independence: the attester must be neither the executor nor the actor who recorded the outcome; unknown executor => UNKNOWN.
  const recorded = (await db.auditEvent.findMany({
    where: { workspaceId, entityType: "process_execution_task", entityId: task.id, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_OUTCOME_RECORDED }, select: { actorId: true },
  })) as { actorId: string | null }[];
  const executors = new Set([task.completedByUserId, ...recorded.map((r) => r.actorId)].filter((x): x is string => !!x));
  const provenance = !task.completedByUserId ? "UNKNOWN" : executors.has(actorId) ? "SELF_ATTESTED" : "INDEPENDENT";
  const id = crypto.randomUUID();
  const scopedBusinessId = businessId;
  return db.$transaction(async (tx: typeof db) => {
    // An attested fact is decisive evidence: a promotion/admission that share-locks the outcome row is ordered strictly before or after this insert.
    await tx.$queryRaw`SELECT id FROM owner_action_outcomes WHERE id = ${outcomeId} FOR UPDATE`;
    const heads = (await tx.outcomeLearningFact.findMany({ where: { workspaceId, outcomeId, factKey: input.factKey }, select: { id: true, supersedesId: true } })) as { id: string; supersedesId: string | null }[];
    const superseded = new Set(heads.map((h) => h.supersedesId).filter((x): x is string => !!x));
    const head = heads.find((h) => !superseded.has(h.id));
    if ((head?.id ?? null) !== (input.supersedesId ?? null)) throw new ConflictError("Fact chain head changed; reload and correct the current head", { factKey: input.factKey });
    const row = await tx.outcomeLearningFact.create({
      data: {
        id, workspaceId, businessId: scopedBusinessId, outcomeId, taskKey: outcome.taskKey, factKey: input.factKey, value: input.value,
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

/** The authoritative review is the LATEST one (an earlier APPROVED is superseded by any later decision). */
export async function latestLearningReview(workspaceId: string, candidateId: string) {
  return (await db.controlledLearningReview.findFirst({
    where: { workspaceId, candidateId }, orderBy: [{ reviewedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }], select: { decision: true, reviewerId: true, reviewedAt: true },
  })) as { decision: string; reviewerId: string; reviewedAt: Date } | null;
}

type Assessment =
  | { ok: true; verdict: string; eligible: boolean; reviewerId: string | null }
  | { ok: false; unprovenFacts: string[]; eligible: false; reviewerId: string | null };

async function isApiIntakeCandidate(workspaceId: string, candidateId: string): Promise<boolean> {
  const row = await db.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { auditFingerprint: true } });
  return isApiIntakeFingerprint(row?.auditFingerprint);
}

type ApiIntakeRow = { id: string; businessId: string; eligibilityStatus: string; rejectionReasons: string; evidenceSourceType: string; sourceOwnerDecisionId: string; sourceActionId: string; sourceOutcomeId: string };
/**
 * Reasons recorded at submission that only reflect evidence the server had not yet established (or the pending human review). They are
 * superseded when the server records now establish the evidence; every other recorded reason (workspace violation, conflicting evidence,
 * non-owner evidence, validation failure) stays blocking.
 */
const API_INTAKE_HOLD_REASONS = new Set([
  "AWAITING_HUMAN_APPROVAL", "REFERENCES_NOT_VERIFIED_BY_SERVER", "OWNER_DECISION_NOT_APPROVED", "ACTION_NOT_TAKEN", "OUTCOME_WINDOW_NOT_ELAPSED",
]);

/**
 * Separation of duty for a candidate created through the public API, evaluated against ANY client (module client or a transaction): the
 * approving reviewer must be neither the actor who submitted it, nor the one who completed the action, nor the one who verified the outcome.
 * Fail closed when the submitter or the server records cannot be established.
 */
export async function apiReviewerIsConflicted(client: typeof db, candidate: Pick<ApiIntakeRow, "id" | "businessId" | "sourceOwnerDecisionId" | "sourceActionId" | "sourceOutcomeId"> & { workspaceId: string }, reviewerId: string): Promise<boolean> {
  const submitterId = await findSubmitterId(client as unknown as SubmitterReader, candidate.workspaceId, candidate.id);
  // Independence is established only from identities the server actually recorded: an unknown submitter, task completer or outcome verifier fails closed.
  if (!submitterId || submitterId === reviewerId) return true;
  const facts = await resolveServerRecordFacts(client, { workspaceId: candidate.workspaceId, businessId: candidate.businessId, ownerDecisionId: candidate.sourceOwnerDecisionId, actionId: candidate.sourceActionId, outcomeId: candidate.sourceOutcomeId });
  if (!facts.referencesVerified || !facts.completedByUserId || !facts.verifiedByActorId) return true;
  return facts.completedByUserId === reviewerId || facts.verifiedByActorId === reviewerId;
}

/**
 * Eligibility for a candidate created through the public API. Everything comes from server records: the references must verify against the
 * server's own process-execution chain, the latest review must be an APPROVED one by an actor independent of the submitter, the task
 * completer and the outcome verifier, and the unchanged classifier decides. A candidate held for any reason other than "awaiting
 * verification / human approval" (a recorded violation, conflicting evidence, a terminal classification) is never advanced.
 */
async function assessApiIntake(workspaceId: string, candidateId: string): Promise<{ a: { eligible: boolean; reviewerId: string | null; verdict: string }; outcomeId: string }> {
  const c = (await db.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
    select: { id: true, businessId: true, eligibilityStatus: true, rejectionReasons: true, evidenceSourceType: true, sourceOwnerDecisionId: true, sourceActionId: true, sourceOutcomeId: true },
  })) as ApiIntakeRow | null;
  if (!c) throw new NotFoundError("ControlledLearningCandidate", candidateId);
  const none = { outcomeId: c.sourceOutcomeId, a: { eligible: false, reviewerId: null as string | null, verdict: "LEARNING_INELIGIBLE_UNVERIFIED" } };
  const reasons = (JSON.parse(c.rejectionReasons || "[]") as string[]);
  const heldOnlyForVerification = reasons.every((r) => API_INTAKE_HOLD_REASONS.has(r));
  const status = c.eligibilityStatus as ControlledLearningEligibilityStatus;
  const advanceable = status === "LEARNING_INELIGIBLE_UNVERIFIED" || ELIGIBLE.has(status);
  if (!heldOnlyForVerification || !advanceable) return none;
  // One learning signal per outcome: when a server-bridge candidate exists for the same outcome in this business, that candidate is the governed
  // one and this API candidate never becomes eligible alongside it.
  const bridged = await db.controlledLearningCandidate.findFirst({
    where: { workspaceId, businessId: c.businessId, sourceOutcomeId: c.sourceOutcomeId, sourceActionId: c.sourceActionId, id: { not: c.id }, NOT: { auditFingerprint: { startsWith: API_INTAKE_FINGERPRINT_PREFIX } } },
    select: { id: true },
  });
  if (bridged) return none;
  const review = await latestLearningReview(workspaceId, c.id);
  if (!review || review.decision !== "APPROVED") return none;
  const facts = await resolveServerRecordFacts(db, { workspaceId, businessId: c.businessId, ownerDecisionId: c.sourceOwnerDecisionId, actionId: c.sourceActionId, outcomeId: c.sourceOutcomeId });
  if (!facts.referencesVerified) return none;
  // An approval older than the evidence it relies on (re-verification, re-completion) does not authorise that evidence: a fresh review is required.
  const evidenceAt = [facts.outcomeRecordedAt, facts.actionCompletedAt].filter((d): d is Date => d != null);
  if (evidenceAt.length < 2 || evidenceAt.some((d) => d.getTime() > review.reviewedAt.getTime())) return none;
  if (await apiReviewerIsConflicted(db, { ...c, workspaceId }, review.reviewerId)) return none;
  const verdict = classifyLearningCandidate({
    workspaceId, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: c.evidenceSourceType as never,
    publicSourceFullTextVerified: false, originatingWorkspaceId: workspaceId, involvesSafetyRelatedFailure: false, hasConflictingEvidence: false,
    candidateRecord: {
      ownerDecisionId: c.sourceOwnerDecisionId, ownerDecisionVerdict: "approved", ownerDecisionWorkspaceId: workspaceId,
      actionId: c.sourceActionId, actionWasTaken: true, actionWorkspaceId: workspaceId,
      outcomeId: c.sourceOutcomeId, outcomeWindowElapsed: true, outcomeWorkspaceId: workspaceId,
      humanApprovedBy: review.reviewerId, humanApprovedAt: review.reviewedAt.toISOString(), humanReviewWorkspaceId: workspaceId,
    },
  } as never);
  return { outcomeId: c.sourceOutcomeId, a: { eligible: verdict.eligible, reviewerId: review.reviewerId, verdict: verdict.status } };
}

/** Pure read: re-run the unchanged gate with the facts and the latest review now on record. An approval older than any attestation is stale (PENDING). */
async function assess(workspaceId: string, candidate: { id: string; metadata: string }): Promise<{ a: Assessment; outcomeId: string }> {
  const meta = JSON.parse(candidate.metadata || "{}") as { domain?: string; outcomeId?: string; verificationClassification?: OwnerOutcomeClassificationName };
  if (meta.domain !== "process_execution" || !meta.outcomeId || !meta.verificationClassification) throw new ConflictError("Candidate is not a process-execution learning candidate", { candidateId: candidate.id });
  const outcome = await db.ownerActionOutcome.findFirst({ where: { id: meta.outcomeId, workspaceId }, select: { taskKey: true, externalEventFlag: true } });
  if (!outcome?.taskKey) throw new NotFoundError("OwnerActionOutcome", meta.outcomeId);
  const task = await db.processExecutionTask.findFirst({ where: { workspaceId, taskKey: outcome.taskKey }, select: { id: true, requiredEvidence: true } });
  if (!task) throw new NotFoundError("ProcessExecutionTask", outcome.taskKey);
  const review = await latestLearningReview(workspaceId, candidate.id);
  const newest = (await db.outcomeLearningFact.findFirst({ where: { workspaceId, outcomeId: meta.outcomeId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } })) as { createdAt: Date } | null;
  const stale = !!review && !!newest && newest.createdAt > review.reviewedAt;
  let approval = review ? APPROVAL_BY_DECISION[review.decision] ?? OwnerLearningApproval.PENDING : OwnerLearningApproval.PENDING;
  if (approval === OwnerLearningApproval.APPROVED && stale) approval = OwnerLearningApproval.PENDING;
  const stored = await recoverProcessLearningFacts(workspaceId, { ...task, outcomeId: meta.outcomeId }, { externalEventFlag: outcome.externalEventFlag });
  const gate = buildProcessLearningGateInput({
    ...Object.fromEntries(Object.entries(stored).filter(([, v]) => v != null)),
    ownerLearningApproval: approval, classification: meta.verificationClassification,
  });
  const reviewerId = approval === OwnerLearningApproval.APPROVED ? review!.reviewerId : null;
  if (!gate.ok) return { outcomeId: meta.outcomeId, a: { ok: false, unprovenFacts: gate.missing, eligible: false, reviewerId } };
  const verdict = determineLearningEligibility(gate.input);
  return { outcomeId: meta.outcomeId, a: { ok: true, verdict, eligible: LEARNING_ELIGIBLE_STATUSES.has(verdict) && approval === OwnerLearningApproval.APPROVED, reviewerId } };
}

/** Read-only verdict (audited); does not change the candidate. */
export async function reassessLearningEligibility(workspaceId: string, actorId: string, candidateId: string) {
  const candidate = await db.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { id: true, metadata: true, sourceOwnerDecisionId: true, sourceActionId: true, sourceOutcomeId: true, evidenceSourceType: true } });
  if (!candidate) throw new NotFoundError("ControlledLearningCandidate", candidateId);
  const isFinance = (JSON.parse(candidate.metadata || "{}") as { domain?: string }).domain === "finance";
  const isApi = !isFinance && (await isApiIntakeCandidate(workspaceId, candidate.id));
  const { a, outcomeId } = isFinance ? await assessFinance(workspaceId, candidate) : isApi ? await assessApiIntake(workspaceId, candidate.id) : await assess(workspaceId, candidate);
  await emitAuditEvent({
    eventName: AUDIT_EVENTS.OWNER_OUTCOME_LEARNING_REASSESSED, actorId, entityType: "controlled_learning_candidate", entityId: candidateId, workspaceId,
    payload: { outcomeId, ...a }, visibility: "internal",
  });
  return a;
}

/**
 * Read-only verdict on whether the candidate's CURRENT server evidence and latest review establish eligibility, with the authoritative
 * outcome time. Never changes the candidate (a promoted record is immutable); used by admission, which is a new action. `applicable` is false
 * for candidates with no governed evidence path.
 */
export async function liveEligibility(workspaceId: string, candidateId: string): Promise<{ applicable: boolean; eligible: boolean; outcomeRecordedAt: Date | null }> {
  const c = (await db.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
    select: { id: true, businessId: true, metadata: true, auditFingerprint: true, sourceOwnerDecisionId: true, sourceActionId: true, sourceOutcomeId: true, evidenceSourceType: true },
  })) as (ApiIntakeRow & { metadata: string; auditFingerprint: string }) | null;
  if (!c) return { applicable: false, eligible: false, outcomeRecordedAt: null };
  const meta = JSON.parse(c.metadata || "{}") as { domain?: string; verificationId?: string; outcomeId?: string };
  const failed = { applicable: true, eligible: false, outcomeRecordedAt: null };
  try {
    if (meta.domain === "finance") {
      const { a } = await assessFinance(workspaceId, c as never);
      const v = meta.verificationId ? await db.ownerFinanceVerification.findFirst({ where: { id: meta.verificationId, workspaceId }, select: { verifiedAt: true } }) : null;
      return { applicable: true, eligible: a.eligible === true, outcomeRecordedAt: v?.verifiedAt ?? null };
    }
    if (isApiIntakeFingerprint(c.auditFingerprint)) {
      const { a } = await assessApiIntake(workspaceId, c.id);
      const facts = await resolveServerRecordFacts(db, { workspaceId, businessId: c.businessId, ownerDecisionId: c.sourceOwnerDecisionId, actionId: c.sourceActionId, outcomeId: c.sourceOutcomeId });
      return { applicable: true, eligible: a.eligible === true, outcomeRecordedAt: facts.outcomeRecordedAt };
    }
    if (meta.domain === "process_execution") {
      const { a } = await assess(workspaceId, c);
      const o = meta.outcomeId ? await db.ownerActionOutcome.findFirst({ where: { id: meta.outcomeId, workspaceId }, select: { verifiedAt: true } }) : null;
      return { applicable: true, eligible: a.eligible === true, outcomeRecordedAt: o?.verifiedAt ?? null };
    }
  } catch {
    return failed;     // evidence that cannot be read is not evidence
  }
  return { applicable: false, eligible: false, outcomeRecordedAt: null };
}

const ELIGIBLE = new Set(["LEARNING_ELIGIBLE_VERIFIED_OUTCOME", "LEARNING_ELIGIBLE_HUMAN_REVIEWED"]);

/**
 * The governed eligibility transition. The candidate's stored eligibilityStatus is what admission reads, so it must follow the evidence:
 * eligible only while the unchanged gate says eligible AND the latest review is a non-stale APPROVED; any later rejection, withdrawn proof,
 * corrected attestation or stale approval demotes it. Terminal rejections are never overturned. Optimistic concurrency; every change is audited
 * on the candidate trail and the audit chain (history is never rewritten).
 */
/**
 * Finance candidates reach the same governed transition: the unchanged classifier is re-run with the latest APPROVED review as the
 * human approval, and only for an INDEPENDENT verification of a completed action reviewed by someone who neither completed the action
 * nor recorded the verification. Anything else stays (or returns to) awaiting human approval.
 */
/**
 * Separation of duty for a finance learning review, evaluated against ANY client (the module client or a transaction): the reviewer must be
 * neither the actor who completed the action nor the actor who recorded the verification. Fail closed when either record cannot be read.
 */
export async function financeReviewerIsConflicted(client: typeof db, workspaceId: string, metadata: string, reviewerId: string): Promise<boolean> {
  const verificationId = (JSON.parse(metadata || "{}") as { verificationId?: string }).verificationId;
  if (!verificationId) return true;
  const v = await client.ownerFinanceVerification.findFirst({ where: { id: verificationId, workspaceId }, select: { recordedByActorId: true, action: { select: { completedByActorId: true } } } });
  return !v?.action || reviewerId === v.action.completedByActorId || reviewerId === v.recordedByActorId;
}

async function assessFinance(workspaceId: string, candidate: { id: string; metadata: string; sourceOwnerDecisionId: string; sourceActionId: string; sourceOutcomeId: string; evidenceSourceType: string }, now: Date = new Date()): Promise<{ a: { eligible: boolean; reviewerId: string | null; verdict: string }; outcomeId: string }> {
  const meta = JSON.parse(candidate.metadata || "{}") as { verificationId?: string };
  const outcomeId = candidate.sourceOutcomeId;
  const none = { outcomeId, a: { eligible: false, reviewerId: null, verdict: "LEARNING_INELIGIBLE_UNVERIFIED" } };
  if (!meta.verificationId) return none;
  const v = await db.ownerFinanceVerification.findFirst({
    where: { id: meta.verificationId, workspaceId },
    select: { status: true, independence: true, recordedByActorId: true, baselineSource: true, beforeValue: true, measuredBeforeValue: true,
      action: { select: { id: true, status: true, completedAt: true, completedByActorId: true, findingId: true } } },
  });
  const review = await latestLearningReview(workspaceId, candidate.id);
  if (!v?.action || !review || review.decision !== "APPROVED") return none;
  if (v.independence !== "INDEPENDENT" || v.action.status !== "completed") return none;
  if (review.reviewerId === v.action.completedByActorId || review.reviewerId === v.recordedByActorId) return none; // separation of duty

  // Classifier facts come from persisted records, never from favourable defaults. Missing evidence stays "not established".
  // Owner decision: the owner's own ACCEPTED/MODIFIED decision on this action (owner_decision_records); legacy actions with none stay ineligible.
  const decision = await db.ownerDecisionRecord.findFirst({
    where: { workspaceId, candidateSource: "domain_action", sourceId: v.action.id }, orderBy: { sequence: "desc" },
    select: { id: true, decisionState: true, observationWindowDays: true },
  });
  const approved = decision != null && (decision.decisionState === "ACCEPTED" || decision.decisionState === "MODIFIED");
  // Observation window: the window the owner committed to, counted from completion. Unknown window or completion = not elapsed.
  const windowElapsed = !!decision?.observationWindowDays && !!v.action.completedAt &&
    now.getTime() - v.action.completedAt.getTime() >= decision.observationWindowDays * 86_400_000;
  // Conflict: a disputed/inconclusive/unverified verification, or an owner-reported baseline that contradicts the measured one.
  const contradictsMeasured = v.baselineSource === "OWNER_REPORTED" && v.beforeValue != null && v.measuredBeforeValue != null && v.beforeValue !== v.measuredBeforeValue;
  const conflicting = !["verified_improved", "verified_not_improved"].includes(v.status) || contradictsMeasured;
  // Safety: the deterministic safety rule already withholds learning from critical findings; the same persisted severity marks the outcome safety-related.
  const finding = v.action.findingId ? await db.ownerFinanceFinding.findFirst({ where: { id: v.action.findingId, workspaceId }, select: { severity: true } }) : null;
  const safetyRelated = finding?.severity === "critical";
  const verdict = classifyLearningCandidate({
    workspaceId, sourceLabel: "SYNTHETIC_ONLY_CANDIDATE", evidenceOrigin: candidate.evidenceSourceType as never,
    publicSourceFullTextVerified: false, originatingWorkspaceId: workspaceId, involvesSafetyRelatedFailure: safetyRelated, hasConflictingEvidence: conflicting,
    candidateRecord: {
      ownerDecisionId: decision?.id ?? candidate.sourceOwnerDecisionId, ownerDecisionVerdict: approved ? "approved" : "none", ownerDecisionWorkspaceId: workspaceId,
      actionId: candidate.sourceActionId, actionWasTaken: true, actionWorkspaceId: workspaceId,
      outcomeId, outcomeWindowElapsed: windowElapsed, outcomeWorkspaceId: workspaceId,
      humanApprovedBy: review.reviewerId, humanApprovedAt: review.reviewedAt.toISOString(), humanReviewWorkspaceId: workspaceId,
    },
  } as never);
  return { outcomeId, a: { eligible: verdict.eligible, reviewerId: review.reviewerId, verdict: verdict.status } };
}

export async function reconcileCandidateEligibility(workspaceId: string, actorId: string, candidateId: string): Promise<{ from: string; to: string; changed: boolean }> {
  const candidate = (await db.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { id: true, businessId: true, auditFingerprint: true, metadata: true, eligibilityStatus: true, promotionLocked: true, sourceOwnerDecisionId: true, sourceActionId: true, sourceOutcomeId: true, evidenceSourceType: true } })) as
    { id: string; businessId: string; auditFingerprint: string | null; metadata: string; eligibilityStatus: string; promotionLocked: boolean; sourceOwnerDecisionId: string; sourceActionId: string; sourceOutcomeId: string; evidenceSourceType: string } | null;
  if (!candidate) throw new NotFoundError("ControlledLearningCandidate", candidateId);
  const from = candidate.eligibilityStatus;
  if (ELIGIBILITY_IS_TERMINAL[from as ControlledLearningEligibilityStatus]) return { from, to: from, changed: false };
  const isFinance = (JSON.parse(candidate.metadata || "{}") as { domain?: string }).domain === "finance";
  const isApi = !isFinance && (await isApiIntakeCandidate(workspaceId, candidate.id));
  if (candidate.promotionLocked) return { from, to: from, changed: false }; // a promoted candidate is immutable; admission checks live evidence read-only (liveEligibility)
  // The decisive evidence is versioned BEFORE it is assessed: the transition below commits only if that version still holds under the locks.
  const evidenceVersion = await decisiveEvidenceVersion(db as never, { ...candidate, workspaceId });
  const { a, outcomeId } = isFinance ? await assessFinance(workspaceId, candidate) : isApi ? await assessApiIntake(workspaceId, candidate.id) : await assess(workspaceId, candidate);
  let to = from;
  if (a.eligible && a.reviewerId) {
    to = "LEARNING_ELIGIBLE_HUMAN_REVIEWED"; // classifier rule CL-RULE-15: human approval present, evidence owner-supplied, window elapsed
  } else if (ELIGIBLE.has(from)) {
    to = "LEARNING_INELIGIBLE_UNVERIFIED"; // approval withdrawn / evidence changed => back to awaiting human approval
  }
  if (to === from) return { from, to, changed: false };
  const data: { eligibilityStatus: string; outcomeRecordedAt?: Date; rejectionReasons?: string } = { eligibilityStatus: to };
  if (isApi) {
    // The server's own record of the outcome time, and the hold reasons that now match the stored status.
    if (to === "LEARNING_ELIGIBLE_HUMAN_REVIEWED") {
      const row = await db.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { businessId: true } });
      const facts = await resolveServerRecordFacts(db, { workspaceId, businessId: row!.businessId, ownerDecisionId: candidate.sourceOwnerDecisionId, actionId: candidate.sourceActionId, outcomeId: candidate.sourceOutcomeId });
      if (facts.outcomeRecordedAt) data.outcomeRecordedAt = facts.outcomeRecordedAt;
      data.rejectionReasons = "[]";
    } else {
      data.rejectionReasons = JSON.stringify(["AWAITING_HUMAN_APPROVAL"]);
    }
  }
  // The transition, its candidate audit entry and the audit-chain event commit together: no eligibility change exists without its audit trail.
  const applied = await db.$transaction(async (tx: Prisma.TransactionClient) => {
    // Same lock order as promotion and admission (outcome, then candidate row): the transition is strictly ordered before or after a promotion.
    const { lockOutcome, outcomeLockKey, lockCandidateRow } = await import("@/services/controlled-learning-candidate.service");
    await lockOutcome(tx as never, outcomeLockKey(workspaceId, candidate.businessId, candidate.sourceActionId, candidate.sourceOutcomeId));
    await lockCandidateRow(tx as never, workspaceId, candidateId);
    // Re-read under the lock: a promotion that committed after the unlocked read above makes the record immutable.
    const locked = await tx.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { promotionLocked: true } });
    if (!locked || locked.promotionLocked) return false;
    if (evidenceVersion && !(await evidenceUnchangedUnderLock(tx as never, { ...candidate, workspaceId }, evidenceVersion))) {
      throw new ConflictError(EVIDENCE_CHANGED_VIOLATION, { candidateId });
    }
    const res = await tx.controlledLearningCandidate.updateMany({ where: { id: candidateId, workspaceId, eligibilityStatus: from, promotionLocked: false }, data });
    if (res.count !== 1) throw new ConflictError("Candidate eligibility changed concurrently; reassess", { candidateId });
    await tx.controlledLearningCandidateAuditEntry.create({
      data: { workspaceId, candidateId, action: "ELIGIBILITY_TRANSITION", actorId, detail: `eligibilityStatus ${from} -> ${to} (outcome ${outcomeId})`, timestamp: new Date() },
    });
    await emitAuditEvent({
      eventName: AUDIT_EVENTS.OWNER_OUTCOME_LEARNING_REASSESSED, actorId, entityType: "controlled_learning_candidate", entityId: candidateId, workspaceId,
      payload: { outcomeId, from, to, ...a }, visibility: "internal",
    }, tx as never);
    return true;
  });
  return applied ? { from, to, changed: true } : { from, to: from, changed: false };
}
