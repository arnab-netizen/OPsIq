/**
 * Owner Finance (Module 2) — idempotent verification-to-learning bridge.
 *
 * Called best-effort after every OwnerFinanceVerification is recorded. Creates:
 * 1. OwnerFinanceOutcomeSignal — lightweight query layer for Bayesian effectiveness.
 * 2. ControlledLearningCandidate — SEC-005 governance record (awaiting human approval).
 *
 * Idempotency: the @@unique([workspaceId, verificationId]) constraint on
 * OwnerFinanceOutcomeSignal makes repeated calls safe — duplicate is detected
 * and skipped before any writes.
 *
 * This service MUST NOT throw. Every failure path returns a result object.
 * The caller (verification.service.ts) catches any unexpected throws.
 */
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { createLearningCandidate } from "@/services/controlled-learning-candidate.service";
import { API_INTAKE_FINGERPRINT_PREFIX } from "@/services/controlled-learning-intake-identity";
import { extractReachedTargetFromVerification } from "@/domain/owner-finance/outcome-signals";
import { Prisma } from "@/generated/prisma/client";
import { toAuditActor } from "@/domain/owner-budget/system-actor";

export interface LearningBridgeResult {
  signalId: string | null;
  candidateId: string | null;
  skipped: boolean;
  reason?: string;
}


/**
 * Create-or-link the learning candidate for one outcome signal, atomically and idempotently. A per-verification advisory transaction lock serialises
 * concurrent bridges/reconcilers; inside it the signal is re-read (already linked -> nothing to do), an EXISTING candidate for the same workspace,
 * action and verification is re-linked rather than duplicated (an interrupted backlink), and only otherwise a candidate (with its audit entry) is
 * created. The candidate, its audit entry and the backlink commit together or not at all. No candidate promotion or review state is touched.
 */
async function ensureLearningCandidate(
  workspaceId: string,
  verificationId: string,
  signalId: string,
  actionId: string,
  candidateInput: Parameters<typeof createLearningCandidate>[1],
): Promise<{ candidateId: string; created: boolean }> {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`finance-learning:${workspaceId}:${verificationId}`}, 0))`;
    const sig = await tx.ownerFinanceOutcomeSignal.findFirst({ where: { id: signalId, workspaceId }, select: { learningCandidateId: true } });
    if (!sig) throw new Error("outcome signal no longer exists");
    if (sig.learningCandidateId) return { candidateId: sig.learningCandidateId, created: false };
    let candidateId: string | null = (await tx.controlledLearningCandidate.findFirst({
      where: { workspaceId, sourceOutcomeId: verificationId, sourceActionId: actionId, auditFingerprint: { not: { startsWith: API_INTAKE_FINGERPRINT_PREFIX } } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    }))?.id ?? null;
    let created = false;
    if (!candidateId) {
      candidateId = (await createLearningCandidate(tx as unknown as Parameters<typeof createLearningCandidate>[0], candidateInput)).id;
      created = true;
    }
    await tx.ownerFinanceOutcomeSignal.update({ where: { id: signalId }, data: { learningCandidateId: candidateId } });
    return { candidateId, created };
  });
}

/**
 * Bridge an OwnerFinanceVerification into the learning infrastructure.
 * Safe to call multiple times for the same verificationId (idempotent).
 */
export async function bridgeVerificationToLearning(
  verificationId: string,
  workspaceId: string,
  actorId: string
): Promise<LearningBridgeResult> {
  // Canonical system-actor contract (F-AUDIT-CRON-ACTOR): the scheduler
  // handler passes SCHEDULER_SYSTEM_ACTOR here, a sentinel that has never
  // corresponded to a real users row. toAuditActor() maps it to
  // {actorType:"system"} with actorId omitted (NULL, FK-exempt); any real
  // human actorId passes through unchanged with actorType:"user".
  const actor = toAuditActor(actorId);

  // Idempotency check — a COMPLETE record (signal AND its learning candidate) returns immediately. A signal whose candidate link is missing is a
  // partial record left by a failure between the persistence stages: it is resumed below (never skipped), through the same canonical path.
  const existing = await db.ownerFinanceOutcomeSignal.findUnique({
    where: { verificationId },
    select: { id: true, learningCandidateId: true },
  });
  if (existing?.learningCandidateId) {
    return {
      signalId: existing.id,
      candidateId: existing.learningCandidateId,
      skipped: true,
      reason: "already_recorded",
    };
  }

  // Fetch verification with its parent action (needed for findingCode, recommendationCode)
  const verification = await db.ownerFinanceVerification.findFirst({
    where: { id: verificationId, workspaceId },
    include: {
      action: {
        select: {
          id: true,
          cycleId: true,
          findingCode: true,
          recommendationCode: true,
          businessId: true,
          verificationMetric: true,
          status: true,
        },
      },
    },
  });

  if (!verification || !verification.action) {
    await emitAuditEvent({
      eventName: AUDIT_EVENTS.OWNER_FINANCE_LEARNING_SIGNAL_SKIPPED,
      ...actor,
      workspaceId,
      entityType: "OwnerFinanceVerification",
      entityId: verificationId,
      payload: { reason: "verification_or_action_not_found" },
    });
    return { signalId: null, candidateId: null, skipped: true, reason: "not_found" };
  }

  const action = verification.action;
  // Never learn from a cancelled action: its recorded verification is not evidence the recommendation was executed and worked.
  if (action.status === "cancelled") {
    await emitAuditEvent({
      eventName: AUDIT_EVENTS.OWNER_FINANCE_LEARNING_SIGNAL_SKIPPED,
      ...actor,
      workspaceId,
      entityType: "OwnerFinanceVerification",
      entityId: verificationId,
      payload: { reason: "action_cancelled" },
    });
    return { signalId: null, candidateId: null, skipped: true, reason: "action_cancelled" };
  }
  const reachedTarget = extractReachedTargetFromVerification({
    status: verification.status,
    afterValue: verification.afterValue,
    targetValue: verification.targetValue,
    targetDirection: verification.targetDirection,
  });

  let signalId: string;
  if (existing) {
    signalId = existing.id;
  } else {
    // Create the outcome signal (query layer).
    // Handle P2002 (unique constraint on verificationId) from a concurrent race:
    // two callers can both pass the findUnique check before either writes; the
    // second writer hits the constraint and we re-check to return gracefully.
    signalId = randomUUID();
    try {
      await db.ownerFinanceOutcomeSignal.create({
        data: {
          id: signalId,
          workspaceId,
          businessId: action.businessId,
          verificationId,
          actionId: action.id,
          findingCode: action.findingCode,
          recommendationCode: action.recommendationCode,
          verificationStatus: verification.status,
          reachedTarget,
          beforeValue: verification.beforeValue,
          afterValue: verification.afterValue,
          recordedAt: verification.verifiedAt ?? new Date(),
        },
      });
    } catch (createErr: unknown) {
      if (
        createErr instanceof Prisma.PrismaClientKnownRequestError &&
        createErr.code === "P2002"
      ) {
        // Concurrent write won the race — re-read to return consistent signalId
        const raceWinner = await db.ownerFinanceOutcomeSignal.findUnique({
          where: { verificationId },
          select: { id: true, learningCandidateId: true },
        });
        return {
          signalId: raceWinner?.id ?? null,
          candidateId: raceWinner?.learningCandidateId ?? null,
          skipped: true,
          reason: "already_recorded",
        };
      }
      throw createErr;
    }
  }

  // Create (or resume) the SEC-005 governance record. Best-effort for the signal (a failure does not roll the signal back), but never silent and never
  // terminal: the incomplete link is audited and the reconciler resumes it (see ensureLearningCandidate and reconcileMissingFinanceLearningSignals).
  let candidateId: string | null = null;
  let recoveredLink = false;
  try {
    const candidateInput: Parameters<typeof createLearningCandidate>[1] = {
    workspaceId,
    businessId: action.businessId,
    evidenceSummary: [
      `Finance verification ${verificationId}:`,
      `finding=${action.findingCode}`,
      `metric=${action.verificationMetric}`,
      `status=${verification.status}`,
      `reachedTarget=${reachedTarget}`,
      `before=${verification.beforeValue ?? "null"}`,
      `after=${verification.afterValue ?? "null"}`,
      `independence=${verification.independence ?? "UNKNOWN"}`,
    ].join(" "),
    metadata: {
      domain: "finance",
      verificationId,
      actionId: action.id,
      cycleId: action.cycleId,
      findingCode: action.findingCode,
      recommendationCode: action.recommendationCode,
      verificationStatus: verification.status,
      reachedTarget,
      signalId,
      // Provenance and uncertainty of the evidence: INDEPENDENT | SELF_ATTESTED | null (unknown, never independent).
      evidenceProvenance: {
        independence: verification.independence ?? null,
        selfAttestReason: verification.selfAttestReason ?? null,
        recordedByActorId: verification.recordedByActorId ?? null,
      },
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
        // Record 1: owner decision = the diagnosis cycle that produced the action
        ownerDecisionId: action.cycleId,
        ownerDecisionVerdict: "approved",
        ownerDecisionWorkspaceId: workspaceId,
        // Record 2: action taken
        actionId: action.id,
        // A verification recorded before the action completed is not a completed-outcome claim.
        actionWasTaken: action.status === "completed",
        actionWorkspaceId: workspaceId,
        // Record 3: outcome window — verification exists so window has elapsed
        outcomeId: verificationId,
        outcomeWindowElapsed: true,
        outcomeWorkspaceId: workspaceId,
        // Record 4: human approval pending (SEC-005 requires separate promotion step)
        humanApprovedBy: null,
        humanApprovedAt: null,
        humanReviewWorkspaceId: workspaceId,
      },
    },
    outcomeRecordedAt: verification.verifiedAt ?? new Date(),
    };
    const ensured = await ensureLearningCandidate(workspaceId, verificationId, signalId, action.id, candidateInput);
    candidateId = ensured.candidateId;
    recoveredLink = Boolean(existing) && ensured.created;
  } catch (err) {
    // Non-sensitive failure record only (error class, no financial values); the signal stays and the link remains resumable.
    try {
      await emitAuditEvent({
        eventName: AUDIT_EVENTS.OWNER_FINANCE_LEARNING_SIGNAL_SKIPPED,
        ...actor,
        workspaceId,
        entityType: "OwnerFinanceOutcomeSignal",
        entityId: signalId,
        payload: { reason: "candidate_link_incomplete", verificationId, errorClass: err instanceof Error ? err.name : "unknown" },
      });
    } catch { /* the audit store being unavailable must not turn a recoverable partial state into a thrown error */ }
  }

  await emitAuditEvent({
    eventName: AUDIT_EVENTS.OWNER_FINANCE_LEARNING_SIGNAL_RECORDED,
    ...actor,
    workspaceId,
    entityType: "OwnerFinanceOutcomeSignal",
    entityId: signalId,
    payload: {
      verificationId,
      actionId: action.id,
      findingCode: action.findingCode,
      recommendationCode: action.recommendationCode,
      verificationStatus: verification.status,
      reachedTarget,
      candidateId,
    },
  });

  // A resumed partial record did not create a new signal: it reports skipped (no new signal) with reason "recovered" so callers can count it.
  if (existing) return { signalId, candidateId, skipped: true, reason: recoveredLink ? "recovered" : "already_recorded" };
  return { signalId, candidateId, skipped: false };
}

// Terminal verification statuses that produce a definitive learning outcome.
// "inconclusive" and "unverified" are intentionally excluded — inconclusive has no
// determined outcome; unverified means the verification hasn't been submitted yet.
const BRIDGEABLE_VERIFICATION_STATUSES = ["verified_improved", "verified_not_improved", "disputed"] as const;

export interface ReconcileResult {
  gapsFound: number;
  gapsBridged: number;
  gapsSkipped: number;
  errors: string[];
}

/**
 * Durable recovery for bridge failures.
 *
 * Finds every OwnerFinanceVerification in terminal status that has no corresponding
 * OwnerFinanceOutcomeSignal, then calls bridgeVerificationToLearning() for each.
 * The bridge is idempotent, so any already-bridged verification is skipped safely.
 *
 * Call from a cron/admin endpoint to recover verifications that were persisted but
 * whose bridge call failed (network error, transient DB error, etc.).
 */
export async function reconcileMissingFinanceLearningSignals(
  workspaceId: string,
  actorId: string
): Promise<ReconcileResult> {
  const gaps = await db.ownerFinanceVerification.findMany({
    where: {
      workspaceId,
      status: { in: [...BRIDGEABLE_VERIFICATION_STATUSES] },
      // Two recoverable gaps: no outcome signal at all, OR a signal whose learning-candidate link was never completed (candidate creation or backlink failed
      // after the signal was saved). A complete record is never selected.
      OR: [{ outcomeSignal: null }, { outcomeSignal: { is: { learningCandidateId: null } } }],
      action: { status: { not: "cancelled" } }, // a cancelled action is never learned from (the bridge skips it), so it is not a recoverable gap
    },
    select: { id: true },
    orderBy: { verifiedAt: "asc" },
  });

  const result: ReconcileResult = {
    gapsFound: gaps.length,
    gapsBridged: 0,
    gapsSkipped: 0,
    errors: [],
  };

  for (const { id: verificationId } of gaps) {
    try {
      const bridgeResult = await bridgeVerificationToLearning(verificationId, workspaceId, actorId);
      if (bridgeResult.skipped && bridgeResult.reason !== "recovered") {
        result.gapsSkipped++;
      } else {
        result.gapsBridged++;
      }
    } catch (err) {
      result.errors.push(
        `verificationId=${verificationId}: ${String(err)}`
      );
    }
  }

  return result;
}
