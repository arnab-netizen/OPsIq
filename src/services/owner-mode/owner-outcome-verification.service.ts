/**
 * Phase 3 — Owner Execution and Outcome Closure Engine
 * Outcome verification service.
 *
 * Provides:
 *   1. classifyOutcomeVerification()   — pure, deterministic classification (no DB)
 *   2. assertVerificationSeparationOfDuty() — throws if actor tries to self-verify
 *   3. verifyOwnerActionOutcome()       — atomic DB write + audit (optimistic lock)
 *   4. triggerPostVerificationSideEffects() — best-effort post-commit side effects
 *   5. determineAndCreateLearningCandidate() — wires learning gate to outcome verification
 *
 * All DB writes for verification are atomic: the verification update and its audit event
 * are committed in a single Prisma $transaction. Side effects (reassessment, learning)
 * run best-effort AFTER the transaction commits and do NOT roll it back.
 *
 * Workspace isolation is enforced: outcomeId lookups always include workspaceId.
 */

import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { determineLearningEligibility } from "@/domain/execution/learning-gate";
import { buildProcessLearningGateInput, type ProcessLearningFacts } from "@/domain/execution/process-learning-gate-inputs";
import { recoverProcessLearningFacts } from "@/services/owner-mode/process-learning-facts.service";
import { createReassessmentEvent } from "@/services/owner-mode/reassessment-event.service";
import { hasEligibleIndependentVerifier } from "@/services/workspace/verifier-eligibility.service";

// ─── Classification types ────────────────────────────────────────────────────

export type OwnerOutcomeVerificationClass =
  | "SUCCESS"
  | "PARTIAL_SUCCESS"
  | "NO_MEASURABLE_IMPACT"
  | "FAILURE"
  | "NEGATIVE_IMPACT"
  | "INCONCLUSIVE"
  | "EXTERNAL_EVENT_INTERFERENCE"
  | "OBSERVATION_WINDOW_OPEN"
  | "INSUFFICIENT_EVIDENCE";

// Verification status written to the outcome row
export type OutcomeVerificationStatus =
  | "unverified"
  | "observation_window_open"
  | "insufficient_evidence"
  | "verified"
  | "disputed";

// Outcome classifications that produce a terminal "verified" status
const TERMINAL_VERIFIED_CLASSES = new Set<OwnerOutcomeVerificationClass>([
  "SUCCESS",
  "PARTIAL_SUCCESS",
  "NO_MEASURABLE_IMPACT",
  "FAILURE",
  "NEGATIVE_IMPACT",
  "INCONCLUSIVE",
  "EXTERNAL_EVENT_INTERFERENCE",
]);

// ─── Row shape (minimal — only fields used by classification and verification) ─

export interface OutcomeRowForClassification {
  id: string;
  workspaceId: string;
  businessId: string;
  outcomeStatus: string;
  ownerReportedResult: string | null;
  actualMetricName: string | null;
  beforeValue: number | null;
  afterValue: number | null;
  measurementPeriodEnd: Date | null;
  evidenceQuality: string | null;
  externalEventFlag: boolean;
  observationWindowDays: number | null;
  verificationClassification: string | null;
  taskKey: string | null;
  // Set by the recording actor — used for separation-of-duty
  createdAt: Date;
}

export interface TaskRowForClassification {
  id: string;
  workspaceId: string;
  taskKey: string;
  targetValue: number | null;
  /**
   * Intended direction of the target metric. ProcessExecutionTask persists none today, so this is absent in
   * production and the classifier fails closed on numeric target judgments (never defaults to "higher is better").
   */
  targetDirection?: "up" | "down" | null;
  verificationWindowDays: number | null;
  outcomeRecordedAt: Date | null;
  // actorId of the outcome recorder — derived from completedByUserId
  completedByUserId: string | null;
}

// ─── Custom errors ──────────────────────────────────────────────────────────

export class OutcomeNotFoundError extends Error {
  readonly code = "OUTCOME_NOT_FOUND";
  readonly statusCode = 404;
  constructor(outcomeId: string) {
    super(`OwnerActionOutcome not found: ${outcomeId}`);
    this.name = "OutcomeNotFoundError";
  }
}

export class OutcomeAlreadyVerifiedError extends Error {
  readonly code = "OUTCOME_ALREADY_VERIFIED";
  readonly statusCode = 409;
  constructor(outcomeId: string) {
    super(`OwnerActionOutcome already verified: ${outcomeId}`);
    this.name = "OutcomeAlreadyVerifiedError";
  }
}

export class SeparationOfDutyViolationError extends Error {
  readonly code = "SEPARATION_OF_DUTY_VIOLATION";
  readonly statusCode = 403;
  constructor() {
    super("The actor who recorded this outcome cannot verify it (separation of duty)");
    this.name = "SeparationOfDutyViolationError";
  }
}

export class ObservationWindowOpenError extends Error {
  readonly code = "OBSERVATION_WINDOW_OPEN";
  readonly statusCode = 409;
  constructor(remainingDays: number) {
    super(`Observation window is still open (${remainingDays} day(s) remaining)`);
    this.name = "ObservationWindowOpenError";
  }
}

export class InsufficientEvidenceError extends Error {
  readonly code = "INSUFFICIENT_EVIDENCE";
  readonly statusCode = 409;
  constructor() {
    super("Cannot verify outcome: insufficient evidence or owner-reported result");
    this.name = "InsufficientEvidenceError";
  }
}

// ─── 1. Pure classification function ────────────────────────────────────────

/**
 * Deterministically classify an outcome. Rules are first-match in priority order.
 * The function is pure: same inputs → same output; no DB access, no wall-clock.
 *
 * @param outcome  — the stored OwnerActionOutcome row
 * @param task     — optional ProcessExecutionTask (needed for metric comparison)
 * @param now      — reference instant for window checks (defaults to real Date.now())
 */
export function classifyOutcomeVerification(
  outcome: OutcomeRowForClassification,
  task?: TaskRowForClassification | null,
  now: Date = new Date()
): OwnerOutcomeVerificationClass {
  const { outcomeStatus, evidenceQuality, ownerReportedResult } = outcome;

  // Rule 1 — observation window from outcome itself
  if (outcome.observationWindowDays != null) {
    if (outcome.measurementPeriodEnd == null || outcome.measurementPeriodEnd > now) {
      return "OBSERVATION_WINDOW_OPEN";
    }
  }

  // Rule 1b — verification window from task (overrides early)
  if (task?.verificationWindowDays != null && task.outcomeRecordedAt != null) {
    const windowMs = task.verificationWindowDays * 24 * 60 * 60 * 1000;
    const elapsed = now.getTime() - task.outcomeRecordedAt.getTime();
    if (elapsed < windowMs) {
      return "OBSERVATION_WINDOW_OPEN";
    }
  }

  // Rule 2 — no evidence and no reported result
  if (evidenceQuality === "none" && ownerReportedResult == null) {
    return "INSUFFICIENT_EVIDENCE";
  }

  // Rule 2b — an external event interfered. A before/after change may well be measurable; what is lost is
  // attribution, so this is its own class (never "no measurable impact", never success or failure).
  if (outcome.externalEventFlag || outcomeStatus === "external_event_interference") {
    return "EXTERNAL_EVENT_INTERFERENCE";
  }

  // Rule 3 — outcome made things worse
  if (outcomeStatus === "made_worse") {
    return "NEGATIVE_IMPACT";
  }

  // Rule 4 — outcome did not work
  if (outcomeStatus === "did_not_work") {
    return "FAILURE";
  }

  // Rule 5 — unmeasurable or externally interfered
  if (outcomeStatus === "not_measurable") {
    return "NO_MEASURABLE_IMPACT";
  }

  // Rule 6 — too early or invalid
  if (outcomeStatus === "too_early_to_judge" || outcomeStatus === "invalid_test") {
    return "INCONCLUSIVE";
  }

  // Rule 6b — a numeric target judgment needs the intended direction. It is never defaulted to "higher is
  // better"; without it the result cannot be called a success, so it fails closed.
  const direction = task?.targetDirection === "up" || task?.targetDirection === "down" ? task.targetDirection : null;
  if (
    outcomeStatus === "worked" &&
    outcome.afterValue != null &&
    task?.targetValue != null &&
    direction === null
  ) {
    return "INCONCLUSIVE";
  }

  // Rule 7 — metric-based partial success (direction-aware: improvement < 20% of the target delta)
  if (
    direction !== null &&
    outcome.beforeValue != null &&
    outcome.afterValue != null &&
    task?.targetValue != null
  ) {
    const sign = direction === "up" ? 1 : -1;
    const actualImprovement = sign * (outcome.afterValue - outcome.beforeValue);
    const targetImprovement = sign * (task.targetValue - outcome.beforeValue);
    if (targetImprovement > 0 && actualImprovement / targetImprovement < 0.2) {
      return "PARTIAL_SUCCESS";
    }
  }

  // Rule 8 — owner-reported partial
  if (outcomeStatus === "partially_worked" || outcomeStatus === "executed_differently") {
    return "PARTIAL_SUCCESS";
  }

  // Rule 9 — success: worked with optional metric validation
  if (outcomeStatus === "worked") {
    if (
      direction !== null &&
      outcome.afterValue != null &&
      task?.targetValue != null &&
      (direction === "up" ? outcome.afterValue < task.targetValue : outcome.afterValue > task.targetValue)
    ) {
      return "PARTIAL_SUCCESS";
    }
    return "SUCCESS";
  }

  // Rule 10 — fallback
  return "INCONCLUSIVE";
}

// ─── 2. Separation-of-duty guard ────────────────────────────────────────────

/**
 * Assert that the verification actor is not the same as the outcome recorder.
 * Throws SeparationOfDutyViolationError when violated.
 *
 * We treat the outcome's task completedByUserId as the "recorder" identity.
 * If it's unset (e.g., recorded via API without task context), we skip the check
 * to avoid false blocks on outcomes created by non-task flows.
 */
export function assertVerificationSeparationOfDuty(
  recorderActorId: string | null | undefined,
  verificationActorId: string
): void {
  if (recorderActorId && recorderActorId === verificationActorId) {
    throw new SeparationOfDutyViolationError();
  }
}

// ─── Dependency injection types ──────────────────────────────────────────────

export interface VerifyOutcomeDeps {
  db: typeof db;
  uuid: () => string;
  now: () => Date;
}

async function resolveVerifyDeps(): Promise<VerifyOutcomeDeps> {
  return { db, uuid: () => randomUUID(), now: () => new Date() };
}

// ─── 3. Atomic verification persistence ─────────────────────────────────────

export interface VerifyOutcomeResult {
  ok: boolean;
  verificationClassification: OwnerOutcomeVerificationClass;
  verificationStatus: OutcomeVerificationStatus;
  /**
   * True only when the verifying actor is proven to be the same actor who completed
   * the underlying task (task.completedByUserId) AND no other eligible independent
   * verifier existed in the workspace at verification time (see
   * hasEligibleIndependentVerifier). This is the sole-operator exception to
   * separation-of-duty (PR G) — never set true for an ordinary independent
   * verification, and never used to claim independence that didn't happen.
   */
  selfVerified?: boolean;
  reason?: string;
  code?: string;
}

/**
 * Verify an OwnerActionOutcome atomically.
 *
 * Steps (all inside $transaction):
 *  1. Load outcome (workspace-isolated)
 *  2. Load associated task for metric context
 *  3. Check observation window (throws ObservationWindowOpenError if too early)
 *  4. classifyOutcomeVerification() — deterministic
 *  5. assertVerificationSeparationOfDuty()
 *  6. updateMany where verificationClassification IS NULL (optimistic lock)
 *  7. emitAuditEvent inside transaction
 *
 * Returns { ok, verificationClassification, verificationStatus }.
 * Side effects (reassessment, learning) are triggered AFTER commit by the caller.
 */
export async function verifyOwnerActionOutcome(
  workspaceId: string,
  outcomeId: string,
  verificationActorId: string,
  verificationNotes: string | null,
  injected?: VerifyOutcomeDeps
): Promise<VerifyOutcomeResult> {
  const deps = injected ?? (await resolveVerifyDeps());
  const now = deps.now();

  return deps.db.$transaction(async (tx: typeof db) => {
    // 1. Load outcome — workspace-isolated
    const outcome = await tx.ownerActionOutcome.findFirst({
      where: { id: outcomeId, workspaceId },
    }) as OutcomeRowForClassification | null;

    if (!outcome) throw new OutcomeNotFoundError(outcomeId);
    if (outcome.verificationClassification != null) throw new OutcomeAlreadyVerifiedError(outcomeId);

    // 2. Load associated task for metric context + window check
    let task: TaskRowForClassification | null = null;
    if (outcome.taskKey) {
      task = await tx.processExecutionTask.findFirst({
        where: { workspaceId, taskKey: outcome.taskKey },
        select: {
          id: true,
          workspaceId: true,
          taskKey: true,
          targetValue: true,
          verificationWindowDays: true,
          outcomeRecordedAt: true,
          completedByUserId: true,
        },
      }) as TaskRowForClassification | null;
    }

    // 3. Observation window guard (task-level)
    if (task?.verificationWindowDays != null && task.outcomeRecordedAt != null) {
      const windowMs = task.verificationWindowDays * 24 * 60 * 60 * 1000;
      const elapsed = now.getTime() - task.outcomeRecordedAt.getTime();
      if (elapsed < windowMs) {
        const remainingMs = windowMs - elapsed;
        const remainingDays = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));
        throw new ObservationWindowOpenError(remainingDays);
      }
    }

    // 4. Classify
    const verificationClassification = classifyOutcomeVerification(outcome, task, now);

    // 4a. Guard: non-terminal classifications must not write to DB or transition the task.
    // Throwing here causes applyProcessExecutionAction to return INVALID_TRANSITION without
    // updating the task status, preserving the ability to verify once the window closes.
    if (!TERMINAL_VERIFIED_CLASSES.has(verificationClassification)) {
      if (verificationClassification === "OBSERVATION_WINDOW_OPEN") {
        let remainingDays = 0;
        if (outcome.observationWindowDays != null && outcome.measurementPeriodEnd != null) {
          const remainingMs = outcome.measurementPeriodEnd.getTime() - now.getTime();
          remainingDays = Math.max(0, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
        }
        throw new ObservationWindowOpenError(remainingDays);
      }
      // INSUFFICIENT_EVIDENCE: cannot write a terminal classification; reject without writing
      throw new InsufficientEvidenceError();
    }

    // 5. Separation-of-duty (use task's completedByUserId as the recorder)
    const recorderActorId = task?.completedByUserId ?? null;

    // Solo-operator exception (PR G): the pure assertVerificationSeparationOfDuty()
    // guard above is intentionally unconditional (recorder === verifier always
    // throws — see its own doc comment and unit tests). Before invoking it, check
    // whether the strict rule's justification actually holds: is there another
    // eligible independent verifier in this workspace at all? When one exists,
    // fall through to the guard unchanged — separation of duty is preserved
    // exactly as today. When none exists (a genuine single-operator workspace),
    // permit the same actor to close their own loop, but the write below marks
    // this outcome as self-verified — never as an independently verified one.
    let selfVerified = false;
    if (recorderActorId && recorderActorId === verificationActorId) {
      const eligibleVerifierExists = await hasEligibleIndependentVerifier(
        tx as unknown as import("@/services/workspace/verifier-eligibility.service").VerifierEligibilityDb,
        workspaceId,
        recorderActorId
      );
      if (!eligibleVerifierExists) {
        selfVerified = true;
      }
    }
    if (!selfVerified) {
      // Unchanged path for every case except the proven, eligibility-checked
      // solo-operator exception above: different actors (no-op), unknown
      // recorder (no-op, same as before PR G), or same actor with another
      // eligible verifier available (throws, exactly as today).
      assertVerificationSeparationOfDuty(recorderActorId, verificationActorId);
    }

    // Determine status
    const verificationStatus: OutcomeVerificationStatus = TERMINAL_VERIFIED_CLASSES.has(
      verificationClassification
    ) ? "verified" : (verificationClassification === "OBSERVATION_WINDOW_OPEN" ? "observation_window_open" : "insufficient_evidence");

    // 6. Optimistic lock: update only when verificationClassification IS NULL
    const updated = await tx.ownerActionOutcome.updateMany({
      where: { id: outcomeId, workspaceId, verificationClassification: null },
      data: {
        verificationClassification,
        verificationStatus,
        verifiedByActorId: verificationActorId,
        verifiedAt: now,
        verificationNotes: verificationNotes ?? null,
        updatedAt: now,
      },
    });

    // If count === 0 a concurrent verifier won — treat as already verified
    if (updated.count === 0) {
      throw new OutcomeAlreadyVerifiedError(outcomeId);
    }

    // 7. Audit inside transaction — failure rolls back verification
    const auditEventKey =
      verificationClassification === "INCONCLUSIVE" ||
      verificationClassification === "NO_MEASURABLE_IMPACT"
        ? AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_OUTCOME_VERIFIED
        : AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_OUTCOME_VERIFIED;

    await emitAuditEvent(
      {
        eventName: auditEventKey,
        actorId: verificationActorId,
        entityType: "owner_action_outcome",
        entityId: outcomeId,
        workspaceId,
        payload: {
          verificationClassification,
          verificationStatus,
          taskKey: outcome.taskKey ?? null,
          businessId: outcome.businessId,
          notes: verificationNotes ?? null,
          // PR G — truthful self-verification distinction. selfVerified is true ONLY
          // when the verifying actor equals task.completedByUserId AND no other
          // eligible independent verifier existed in the workspace (see
          // hasEligibleIndependentVerifier above). This is never set true for an
          // ordinary independent verification, and this event never claims
          // independent verification when selfVerified is true.
          selfVerified,
        },
        visibility: "internal",
      },
      tx
    );

    return { ok: true, verificationClassification, verificationStatus, selfVerified };
  });
}

// ─── 4. Post-verification side effects (best-effort, non-blocking) ──────────

export interface PostVerificationSideEffectResult {
  reassessmentId: string | null;
  learningCandidateId: string | null;
}

/**
 * Trigger reassessment and learning candidate creation after a verified outcome.
 * These are fire-and-forget: failure does not roll back the verification.
 * Always returns — never throws.
 */
export async function triggerPostVerificationSideEffects(
  workspaceId: string,
  businessId: string,
  outcomeId: string,
  taskKey: string | null,
  verificationClassification: OwnerOutcomeVerificationClass,
  actorId: string
): Promise<PostVerificationSideEffectResult> {
  let reassessmentId: string | null = null;
  let learningCandidateId: string | null = null;

  // Reassessment — triggered for all terminal classifications
  try {
    const reopensDiagnosis =
      verificationClassification === "FAILURE" ||
      verificationClassification === "NEGATIVE_IMPACT";

    const event = await createReassessmentEvent({
      workspaceId,
      businessId,
      trigger: "verified_outcome",
      triggerDescription: `Outcome verified: ${verificationClassification}${taskKey ? ` for task ${taskKey}` : ""}`,
      outcomeId,
      actorId,
    });

    reassessmentId = event.id;

    // If we need to mark reopensDiagnosis, update the created event
    if (reopensDiagnosis && !event.deduped) {
      await db.ownerReassessmentEvent.update({
        where: { id: event.id },
        data: { reopensDiagnosis: true },
      });
    }

    await emitAuditEvent({
      eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_REASSESSMENT_TRIGGERED,
      actorId,
      entityType: "owner_reassessment_event",
      entityId: event.id,
      workspaceId,
      payload: { outcomeId, verificationClassification, taskKey },
      visibility: "internal",
    });
  } catch (err) {
    console.error("[phase3] triggerPostVerificationSideEffects: reassessment failed", err);
  }

  // Learning candidate
  try {
    learningCandidateId = await determineAndCreateLearningCandidate(
      workspaceId,
      outcomeId,
      verificationClassification,
      actorId
    );
  } catch (err) {
    console.error("[phase3] triggerPostVerificationSideEffects: learning candidate failed", err);
  }

  return { reassessmentId, learningCandidateId };
}

// ─── 5. Learning candidate creation ─────────────────────────────────────────

/** Classifications that record a verified result a candidate may describe. Everything else never becomes one. */
const LEARNING_CANDIDATE_CLASSES: ReadonlySet<OwnerOutcomeVerificationClass> = new Set([
  "SUCCESS", "PARTIAL_SUCCESS", "FAILURE", "NEGATIVE_IMPACT",
] as OwnerOutcomeVerificationClass[]);

/**
 * Recover the owner-decision / action / outcome chain from persisted records and submit a ControlledLearningCandidate
 * for human review (same contract as the Finance bridge). Returns a real candidate id, or null.
 *
 * Relationships are read, never supplied: owner decision = the task's bound OwnerApprovalMemory (must be an approved
 * record in this workspace), action = the completed ProcessExecutionTask, outcome = the verified OwnerActionOutcome.
 * If any link is missing the result is null. Evidence provenance is derived from the recorded actors only:
 * INDEPENDENT (verifier differs from completer), SELF_ATTESTED (same actor) or null = unknown (an actor is missing).
 *
 * The six process-learning gate facts (proof, quality, attribution, profit, owner approval, AI-mutation) still have no
 * governed source (PROCESS_LEARNING_GATE_FACT_SOURCES), so the gate verdict is recorded on the candidate as
 * `processGate` with the unproven facts listed; a candidate is never promoted here — promotion needs a human reviewer.
 */
export async function determineAndCreateLearningCandidate(
  workspaceId: string,
  outcomeId: string,
  verificationClassification: OwnerOutcomeVerificationClass,
  actorId: string,
  facts: Omit<ProcessLearningFacts, "classification"> = {}
): Promise<string | null> {
  if (!LEARNING_CANDIDATE_CLASSES.has(verificationClassification)) return null;

  const outcome = await db.ownerActionOutcome.findFirst({ where: { id: outcomeId, workspaceId } });
  if (!outcome?.taskKey || !outcome.verifiedAt) return null;
  const task = await db.processExecutionTask.findFirst({ where: { workspaceId, taskKey: outcome.taskKey } });
  if (!task || task.outcomeId !== outcomeId || task.completedAt == null || !task.approvalMemoryId) return null;
  const decision = await db.ownerApprovalMemory.findFirst({
    where: { id: task.approvalMemoryId, workspaceId, approvalStatus: "approved" },
  });
  if (!decision) return null;

  // Stored facts win over caller-supplied ones: a caller can never supply a more favourable proof/attribution than the record states.
  const stored = await recoverProcessLearningFacts(workspaceId, task, { externalEventFlag: outcome.externalEventFlag });
  const gate = buildProcessLearningGateInput({ ...facts, ...Object.fromEntries(Object.entries(stored).filter(([, v]) => v != null)), classification: verificationClassification });
  const gateVerdict = gate.ok ? determineLearningEligibility(gate.input) : null;
  const independence =
    task.completedByUserId && outcome.verifiedByActorId
      ? task.completedByUserId === outcome.verifiedByActorId ? "SELF_ATTESTED" : "INDEPENDENT"
      : null;
  const businessId = outcome.businessId;

  const { createLearningCandidate } = await import("@/services/controlled-learning-candidate.service");
  try {
    const candidate = await createLearningCandidate(db as Parameters<typeof createLearningCandidate>[0], {
      workspaceId,
      businessId,
      evidenceSummary: [
        `Process outcome ${outcomeId}:`,
        `task=${outcome.taskKey}`,
        `family=${task.sourceFamily}`,
        `classification=${verificationClassification}`,
        `metric=${outcome.actualMetricName ?? "null"}`,
        `before=${outcome.beforeValue ?? "null"}`,
        `after=${outcome.afterValue ?? "null"}`,
        `independence=${independence ?? "UNKNOWN"}`,
      ].join(" "),
      metadata: {
        domain: "process_execution",
        outcomeId,
        taskKey: outcome.taskKey,
        sourceFamily: task.sourceFamily,
        verificationClassification,
        submittedByActorId: actorId,
        evidenceProvenance: {
          independence,
          completedByUserId: task.completedByUserId ?? null,
          verifiedByActorId: outcome.verifiedByActorId ?? null,
        },
        processGate: { ...(gate.ok ? { ok: true, verdict: gateVerdict } : { ok: false, unprovenFacts: gate.missing }), sourcedFacts: stored },
      },
      classificationInput: {
        workspaceId,
        sourceLabel: "SYNTHETIC_ONLY_CANDIDATE",
        evidenceOrigin: "owner_manual_entry",
        publicSourceFullTextVerified: false,
        originatingWorkspaceId: workspaceId,
        involvesSafetyRelatedFailure: false,
        hasConflictingEvidence: false,
        candidateRecord: {
          ownerDecisionId: decision.id,
          ownerDecisionVerdict: "approved",
          ownerDecisionWorkspaceId: workspaceId,
          actionId: task.id,
          actionWasTaken: true,
          actionWorkspaceId: workspaceId,
          outcomeId,
          outcomeWindowElapsed: true,
          outcomeWorkspaceId: workspaceId,
          humanApprovedBy: null,
          humanApprovedAt: null,
          humanReviewWorkspaceId: workspaceId,
        },
      },
    } as Parameters<typeof createLearningCandidate>[1]);
    await db.ownerActionOutcome.updateMany({ where: { id: outcomeId, workspaceId, learningCandidateId: null }, data: { learningCandidateId: candidate.id } });
    return candidate.id;
  } catch (err) {
    // Repeat submission for the same decision/action/outcome hits the (workspace, fingerprint) unique key: return the existing one.
    if ((err as { code?: string }).code === "P2002") {
      const existing = await db.controlledLearningCandidate.findFirst({
        where: { workspaceId, sourceOutcomeId: outcomeId }, select: { id: true },
      }) as { id: string } | null;
      return existing?.id ?? null;
    }
    throw err;
  }
}
