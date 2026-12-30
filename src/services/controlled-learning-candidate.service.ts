/**
 * Phase 29 Slice 2: DB/Runtime service for ControlledLearningCandidate
 *
 * All entry points enforce workspace scoping.
 * Cross-tenant access throws immediately.
 * Promotion requires human approvedBy + approvedAt (SEC-005).
 * Records are append-only: promoted records cannot be mutated.
 * All mutations emit audit entries.
 */

import { decisiveEvidenceVersion, evidenceUnchangedUnderLock, EVIDENCE_CHANGED_VIOLATION } from "@/services/controlled-learning-decisive-evidence.service";
import { ConflictError } from "@/infra/errors";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  classifyLearningCandidate,
  validateCandidatePromotion,
  buildCandidateAuditEntry,
  assertCandidateImmutable,
  ControlledLearningCandidateInput,
  ControlledLearningPromotionInput,
  CandidateAuditEntry,
  ControlledLearningEligibilityStatus,
  ELIGIBILITY_IS_TERMINAL,
} from "../domain/owner-mode/controlled-learning";
import { assertWorkspaceScopedQuery } from "../domain/owner-mode/security-rules";
import { assertBusinessInWorkspace } from "./owner-mode/business-scope";
import { apiIntakeFingerprint, isApiIntakeFingerprint } from "./controlled-learning-intake-identity";

// ─── Input Types ──────────────────────────────────────────────────────────────

export interface CreateLearningCandidateInput {
  workspaceId: string;
  businessId: string;
  sourceRecommendationId?: string;
  evidenceSummary: string;
  metadata?: Record<string, unknown>;
  classificationInput: ControlledLearningCandidateInput;
  // HIGH-3: Caller-supplied timestamp of when the business outcome was recorded.
  // Stored server-side so admission service can enforce the 30-day outcome window
  // without trusting the caller-controlled outcomeWindowElapsed boolean.
  outcomeRecordedAt?: Date;
  /** Authenticated actor submitting the candidate (verified session, never a request field). Recorded in the audit trail. */
  actorId?: string;
  /**
   * API intake only: whether the server verified the referenced decision, action and outcome against its own records
   * (see controlled-learning-server-record-facts.service). When explicitly false the candidate is held at the non-terminal
   * "awaiting verification" status with the reason recorded, whatever the submitted record claims. Server bridges that
   * construct their own verified records leave it unset.
   */
  referencesVerified?: boolean;
}

export interface PromoteLearningCandidateInput {
  approvedBy: string;
  approvedAt: string;
  sourceLabel: ControlledLearningPromotionInput["sourceLabel"];
}

// ─── Fingerprint ──────────────────────────────────────────────────────────────

export function computeAuditFingerprint(
  workspaceId: string,
  sourceOwnerDecisionId: string,
  sourceActionId: string,
  sourceOutcomeId: string
): string {
  return [workspaceId, sourceOwnerDecisionId, sourceActionId, sourceOutcomeId].join("::");
}

/**
 * One effective Learning signal per outcome. Another candidate for the same workspace, business, action and outcome that is already promoted
 * (or admitted) and was not rolled back makes a second promotion or admission a duplicate effective signal; it is refused.
 */
export async function hasOtherEffectiveLearning(
  c: { controlledLearningCandidate: PrismaClient["controlledLearningCandidate"]; controlledLearningAdmission: PrismaClient["controlledLearningAdmission"]; controlledLearningRollbackEvent: PrismaClient["controlledLearningRollbackEvent"] },
  workspaceId: string,
  self: { id: string; businessId: string; sourceActionId: string; sourceOutcomeId: string }
): Promise<boolean> {
  const siblings = await c.controlledLearningCandidate.findMany({
    where: { workspaceId, businessId: self.businessId, sourceActionId: self.sourceActionId, sourceOutcomeId: self.sourceOutcomeId, id: { not: self.id } },
    select: { id: true, promotionLocked: true },
  });
  if (siblings.length === 0) return false;
  const ids = siblings.map((s) => s.id);
  const rolledBack = new Set((await c.controlledLearningRollbackEvent.findMany({ where: { workspaceId, candidateId: { in: ids } }, select: { candidateId: true } })).map((r) => r.candidateId));
  const admitted = new Set((await c.controlledLearningAdmission.findMany({ where: { workspaceId, candidateId: { in: ids } }, select: { candidateId: true } })).map((r) => r.candidateId));
  return siblings.some((s) => !rolledBack.has(s.id) && (s.promotionLocked || admitted.has(s.id)));
}

/**
 * Serialises every effective-Learning decision (promotion, admission) for one underlying outcome across DIFFERENT candidate ids. A row lock
 * on one candidate cannot order two siblings, so each takes this transaction-scoped advisory lock first (always before its own row lock, so
 * lock order is identical everywhere and cannot deadlock); the sibling check that follows then sees the other's committed effect.
 */
export function outcomeLockKey(workspaceId: string, businessId: string, actionId: string, outcomeId: string): string {
  return `learning-outcome:${workspaceId}:${businessId}:${actionId}:${outcomeId}`;
}
export async function lockOutcome(tx: { $executeRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> }, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** Row lock serialising promotion against review decisions for one candidate (released at commit). */
export async function lockCandidateRow(tx: { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> }, workspaceId: string, candidateId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM controlled_learning_candidates WHERE id = ${candidateId} AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
}

// ─── createLearningCandidate ──────────────────────────────────────────────────

export async function createLearningCandidate(
  prisma: PrismaClient,
  input: CreateLearningCandidateInput
): Promise<{ id: string; eligibilityStatus: string; eligible: boolean }> {
  assertWorkspaceScopedQuery({ workspaceId: input.workspaceId });

  if (input.classificationInput.workspaceId !== input.workspaceId) {
    throw new Error(
      "Cross-tenant violation: classificationInput.workspaceId does not match input.workspaceId"
    );
  }

  // The business must be a real business inside the verified workspace; refused before anything is written.
  await assertBusinessInWorkspace(prisma as never, input.workspaceId, input.businessId);

  const classification = classifyLearningCandidate(input.classificationInput);
  if (input.referencesVerified === false) {
    // Missing server verification can only hold a candidate back, never weaken a prohibition: a terminal classification (cross-tenant,
    // AI-generated, synthetic, safety-related) and every recorded rejection reason are preserved as classified.
    if (!ELIGIBILITY_IS_TERMINAL[classification.status as ControlledLearningEligibilityStatus]) classification.status = "LEARNING_INELIGIBLE_UNVERIFIED";
    classification.eligible = false;
    if (!classification.rejectionReasons.includes("REFERENCES_NOT_VERIFIED_BY_SERVER")) classification.rejectionReasons.push("REFERENCES_NOT_VERIFIED_BY_SERVER");
  }

  const rec = input.classificationInput.candidateRecord;
  const fingerprint =
    input.referencesVerified !== undefined
      ? apiIntakeFingerprint(input.workspaceId, input.businessId, rec.ownerDecisionId, rec.actionId, rec.outcomeId)
      : computeAuditFingerprint(input.workspaceId, rec.ownerDecisionId, rec.actionId, rec.outcomeId);

  const now = new Date().toISOString();

  const auditAction = classification.eligible ? "SUBMITTED" : "REJECTED";
  const auditDetail = classification.eligible
    ? `Candidate submitted with status ${classification.status}`
    : `Candidate rejected: ${classification.rejectionReasons.join(", ")}`;

  // The candidate and its audit entry commit together: a meaningful mutation never exists without its audit event. Inside a
  // caller's transaction (the server bridges) the writes join it; on a plain client they open their own. Unit-test doubles may
  // omit $transaction; the real client always has it.
  const write = async (c: PrismaClient) => {
    const created = await c.controlledLearningCandidate.create({
      data: {
        workspaceId: input.workspaceId,
        businessId: input.businessId,
        sourceRecommendationId: input.sourceRecommendationId ?? null,
        sourceOwnerDecisionId: rec.ownerDecisionId,
        sourceActionId: rec.actionId,
        sourceOutcomeId: rec.outcomeId,
        outcomeRecordedAt: input.outcomeRecordedAt ?? null,
        eligibilityStatus: classification.status,
        rejectionReasons: JSON.stringify(classification.rejectionReasons),
        evidenceSourceType: input.classificationInput.evidenceOrigin,
        evidenceSummary: input.evidenceSummary,
        humanReviewed: false,
        promotionLocked: false,
        auditFingerprint: fingerprint,
        metadata: JSON.stringify(input.metadata ?? {}),
      },
    });
    await c.controlledLearningCandidateAuditEntry.create({
      data: {
        workspaceId: input.workspaceId,
        candidateId: created.id,
        action: auditAction,
        actorId: input.actorId ?? null,
        detail: auditDetail,
        timestamp: new Date(now),
      },
    });
    return created;
  };
  const candidate = typeof prisma.$transaction === "function"
    ? await prisma.$transaction((tx) => write(tx as unknown as PrismaClient))
    : await write(prisma);

  return {
    id: candidate.id,
    eligibilityStatus: classification.status,
    eligible: classification.eligible,
  };
}

// ─── classifyAndCreateLearningCandidate ──────────────────────────────────────

export async function classifyAndCreateLearningCandidate(
  prisma: PrismaClient,
  input: CreateLearningCandidateInput
): Promise<{ id: string; eligibilityStatus: string; eligible: boolean }> {
  return createLearningCandidate(prisma, input);
}

// ─── getLearningCandidate ─────────────────────────────────────────────────────

export async function getLearningCandidate(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string
): Promise<unknown | null> {
  assertWorkspaceScopedQuery({ workspaceId });

  return prisma.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
  });
}

// ─── listLearningCandidatesForWorkspace ───────────────────────────────────────

export async function listLearningCandidatesForWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  opts: { businessId?: string } = {}
): Promise<unknown[]> {
  assertWorkspaceScopedQuery({ workspaceId });

  // Selected-business view: the business must belong to the verified workspace (a foreign or unknown id is refused,
  // not silently returned as an empty list). Without a businessId the caller is explicitly asking for every
  // business in its own workspace.
  if (opts.businessId !== undefined) {
    await assertBusinessInWorkspace(prisma as never, workspaceId, opts.businessId);
  }

  return prisma.controlledLearningCandidate.findMany({
    where: opts.businessId !== undefined ? { workspaceId, businessId: opts.businessId } : { workspaceId },
    orderBy: { createdAt: "desc" },
  });
}

// ─── promoteLearningCandidate ─────────────────────────────────────────────────

export async function promoteLearningCandidate(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string,
  promotionInput: PromoteLearningCandidateInput
): Promise<{ promoted: boolean; violations: string[] }> {
  assertWorkspaceScopedQuery({ workspaceId });

  const candidate = await prisma.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
  });

  if (!candidate) {
    return { promoted: false, violations: ["Candidate not found or wrong workspace"] };
  }

  if (candidate.promotionLocked) {
    return { promoted: false, violations: ["Candidate is already promoted (locked)"] };
  }

  // The decisive evidence is versioned BEFORE any of it is assessed (including by the reconciliation below): the commit transaction
  // promotes only if that version still holds under the outcome and candidate locks, so a promotion can never commit on evidence it did not see.
  const evidenceVersion = await decisiveEvidenceVersion(prisma, candidate as never);
  let eligibilityStatus = candidate.eligibilityStatus as ControlledLearningEligibilityStatus;
  // The stored status must follow CURRENT review and evidence (a later rejection, withdrawn proof or changed verification demotes it)
  // before it is read: re-run the governed reconciliation for the domains that have one.
  const apiIntake = isApiIntakeFingerprint(candidate.auditFingerprint);
  if (apiIntake || (typeof candidate.metadata === "string" && /"domain":"(finance|process_execution)"/.test(candidate.metadata))) {
    const { reconcileCandidateEligibility } = await import("@/services/owner-mode/outcome-learning-fact.service");
    try {
      eligibilityStatus = (await reconcileCandidateEligibility(workspaceId, promotionInput.approvedBy, candidateId)).to as ControlledLearningEligibilityStatus;
    } catch (err) {
      // A concurrent reconciliation/promotion changed the row first: re-read the stored state and let the compare-and-set below decide.
      if (!(err instanceof ConflictError)) throw err;
      const fresh = await (prisma as unknown as { controlledLearningCandidate: { findFirst(a: unknown): Promise<{ eligibilityStatus: string; promotionLocked: boolean } | null> } }).controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { eligibilityStatus: true, promotionLocked: true } });
      if (!fresh || fresh.promotionLocked) return { promoted: false, violations: ["Candidate is already promoted (locked)"] };
      eligibilityStatus = fresh.eligibilityStatus as ControlledLearningEligibilityStatus;
    }
  }
  const allowedStatuses: ControlledLearningEligibilityStatus[] = [
    "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
    "LEARNING_ELIGIBLE_HUMAN_REVIEWED",
  ];
  if (!allowedStatuses.includes(eligibilityStatus)) {
    return {
      promoted: false,
      violations: [`Candidate eligibilityStatus ${eligibilityStatus} does not allow promotion`],
    };
  }

  const promotionResult = validateCandidatePromotion({
    workspaceId,
    candidateId,
    approvedBy: promotionInput.approvedBy,
    approvedAt: promotionInput.approvedAt,
    sourceLabel: promotionInput.sourceLabel,
  });

  if (!promotionResult.approved) {
    return { promoted: false, violations: promotionResult.violations };
  }

  // One transaction: candidate row lock -> latest review re-read -> compare-and-set -> PROMOTED audit entry.
  // createReview takes the same lock, so a concurrent withdrawal (REJECTED/DEFERRED) is ordered strictly before or after promotion:
  // promotion can never commit on a review that was already withdrawn, and the lock and its audit entry are atomic.
  const governed = apiIntake || (typeof candidate.metadata === "string" && /"domain":"(finance|process_execution)"/.test(candidate.metadata));
  const write = async (c: PrismaClient): Promise<{ promoted: boolean; violations: string[] }> => {
    if (typeof c.$executeRaw === "function") await lockOutcome(c, outcomeLockKey(workspaceId, candidate.businessId, candidate.sourceActionId, candidate.sourceOutcomeId));
    if (typeof c.$queryRaw === "function") await lockCandidateRow(c, workspaceId, candidateId);
    // A final rejection is terminal: the rejection takes this same lock, so under it the rejection state cannot change until this commit.
    if (await c.controlledLearningRejection.findFirst({ where: { workspaceId, candidateId }, select: { id: true } })) {
      return { promoted: false, violations: ["Candidate was finally rejected and cannot be promoted"] };
    }
    if (governed) {
      const latest = await c.controlledLearningReview.findFirst({
        where: { candidateId, workspaceId }, orderBy: [{ reviewedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }], select: { decision: true, reviewerId: true },
      });
      if (latest?.decision !== "APPROVED") return { promoted: false, violations: ["The latest review is no longer APPROVED; promotion refused"] };
      // The reviewer's independence is part of the decision being committed: re-verify it on the review that is latest under the lock.
      if (apiIntake) {
        const { apiReviewerIsConflicted } = await import("@/services/owner-mode/outcome-learning-fact.service");
        if (await apiReviewerIsConflicted(c, candidate, latest.reviewerId)) {
          return { promoted: false, violations: ["The latest approving reviewer is not independent of the submission, the action and its verification (separation of duty); promotion refused"] };
        }
      }
      if (/"domain":"finance"/.test(candidate.metadata)) {
        const { financeReviewerIsConflicted } = await import("@/services/owner-mode/outcome-learning-fact.service");
        if (await financeReviewerIsConflicted(c, workspaceId, candidate.metadata, latest.reviewerId)) {
          return { promoted: false, violations: ["The latest approving reviewer is not independent of the action and its verification (separation of duty); promotion refused"] };
        }
      }
    }
    // The specific refusals above name the exact rule; this version check then covers every other decisive row that moved since the preflight.
    if (evidenceVersion && !(await evidenceUnchangedUnderLock(c, candidate as never, evidenceVersion))) return { promoted: false, violations: [EVIDENCE_CHANGED_VIOLATION] };
    if (typeof c.controlledLearningCandidate.findMany === "function" && (await hasOtherEffectiveLearning(c as never, workspaceId, { id: candidate.id, businessId: candidate.businessId, sourceActionId: candidate.sourceActionId, sourceOutcomeId: candidate.sourceOutcomeId }))) {
      return { promoted: false, violations: ["Another candidate for the same outcome is already promoted or admitted; a second effective Learning signal is refused"] };
    }
    // The compare-and-set also binds the CURRENT stored eligibility (read under the row lock by this very statement): a demotion that
    // committed after the pre-lock read above cannot be promoted over.
    const locked = await c.controlledLearningCandidate.updateMany({
      where: { id: candidateId, workspaceId, promotionLocked: false, eligibilityStatus: { in: allowedStatuses } },
      data: {
        promotionLocked: true, promotedAt: new Date(promotionInput.approvedAt), humanReviewed: true, reviewerId: promotionInput.approvedBy,
      },
    });
    if (locked.count !== 1) {
      const now = await c.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { promotionLocked: true, eligibilityStatus: true } });
      if (now && !now.promotionLocked) return { promoted: false, violations: [`Candidate eligibilityStatus ${now.eligibilityStatus} no longer allows promotion`] };
      return { promoted: false, violations: ["Candidate is already promoted (locked)"] };
    }
    await c.controlledLearningCandidateAuditEntry.create({
      data: { workspaceId, candidateId, action: "PROMOTED", actorId: promotionInput.approvedBy, detail: `Promoted by ${promotionInput.approvedBy} at ${promotionInput.approvedAt}`, timestamp: new Date(promotionInput.approvedAt) },
    });
    return { promoted: true, violations: [] };
  };
  // Unit-test doubles may omit $transaction; the real client always has it. A transaction client is a PrismaClient minus connection management.
  return typeof prisma.$transaction === "function" ? prisma.$transaction((tx) => write(tx as unknown as PrismaClient)) : write(prisma);
}

// ─── rejectLearningCandidate ──────────────────────────────────────────────────

export async function rejectLearningCandidate(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string,
  actorId: string | null,
  reason: string
): Promise<{ rejected: boolean; violations: string[] }> {
  assertWorkspaceScopedQuery({ workspaceId });

  const candidate = await prisma.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
  });

  if (!candidate) {
    return { rejected: false, violations: ["Candidate not found or wrong workspace"] };
  }

  if (candidate.promotionLocked) {
    return { rejected: false, violations: ["Cannot reject a promoted (locked) candidate"] };
  }

  await prisma.controlledLearningCandidateAuditEntry.create({
    data: {
      workspaceId,
      candidateId,
      action: "REJECTED",
      actorId,
      detail: reason,
      timestamp: new Date(),
    },
  });

  return { rejected: true, violations: [] };
}

// ─── assertCandidateImmutableInDB ─────────────────────────────────────────────

export async function assertCandidateImmutableInDB(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string,
  proposedStatus: ControlledLearningEligibilityStatus
): Promise<void> {
  assertWorkspaceScopedQuery({ workspaceId });

  const candidate = await prisma.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
  });

  if (!candidate) {
    return; // nothing to assert
  }

  assertCandidateImmutable(
    candidate.eligibilityStatus as ControlledLearningEligibilityStatus,
    proposedStatus
  );
}

// ─── buildLearningCandidateAuditEntry ────────────────────────────────────────

export function buildLearningCandidateAuditEntry(
  workspaceId: string,
  candidateId: string,
  action: CandidateAuditEntry["action"],
  actorId: string | null,
  detail: string,
  now: string
): CandidateAuditEntry {
  return buildCandidateAuditEntry(workspaceId, candidateId, action, actorId, detail, now);
}
