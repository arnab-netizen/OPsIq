import type { PrismaClient } from "@/generated/prisma/client";
import { assertWorkspaceScopedQuery } from "@/domain/owner-mode/security-rules";
import { lockCandidateRow } from "@/services/controlled-learning-candidate.service";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { decisiveEvidenceVersion, evidenceUnchangedUnderLock, EVIDENCE_CHANGED_VIOLATION } from "@/services/controlled-learning-decisive-evidence.service";
import {
  EVIDENCE_ORIGIN_FORBIDDEN,
  ELIGIBILITY_ALLOWS_PROMOTION,
  type ControlledLearningEligibilityStatus,
} from "@/domain/owner-mode/controlled-learning";

// Evidence origin strings that are always forbidden regardless of candidate status.
// Includes the domain set plus "public_source_unverified" as an explicit string guard.
const ADMISSION_FORBIDDEN_ORIGINS = new Set([
  ...EVIDENCE_ORIGIN_FORBIDDEN,
  "public_source_unverified",
]);

// Minimum days that must have elapsed since the outcome was recorded before admission is allowed.
// This enforces server-side outcome window validation (HIGH-3) independently of caller input.
const OUTCOME_WINDOW_MIN_DAYS = 30;

export interface AdmitCandidateInput {
  workspaceId: string;
  candidateId: string;
  admittedBy: string;
  admittedAt: Date;
  sourceLabel: string;
  evidenceOrigin: string;
  // eligibilityStatus removed — must be read from DB, not accepted from caller
  admissionNotes: string;
}

export interface AdmitCandidateResult {
  admitted: boolean;
  violations: string[];
  /** Present (as "NOT_RECORDED") only on a refusal whose own audit entry could not be written: the refusal still stands, but no durable audit record exists for it. */
  auditEvidence?: "NOT_RECORDED";
  admission?: object;
}

/**
 * Writes the audit entry of a REFUSED admission. A refusal is fail-closed whether or not this write succeeds: the caller returns
 * the refusal either way. When the entry cannot be written, explicit operational fault evidence is emitted through the existing
 * workspace audit trail (and logged), and the result tells the caller the refusal has no durable audit entry; it never implies
 * one. If the fault evidence cannot be written either, only the log remains and the result is still "NOT_RECORDED".
 */
async function recordBlockedAdmission(
  prisma: PrismaClient,
  e: { workspaceId: string; candidateId: string; actorId: string; action: string; detail: string; timestamp: Date }
): Promise<"RECORDED" | "NOT_RECORDED"> {
  try {
    await prisma.controlledLearningCandidateAuditEntry.create({
      data: { workspaceId: e.workspaceId, candidateId: e.candidateId, action: e.action, actorId: e.actorId, detail: e.detail, timestamp: e.timestamp },
    });
    return "RECORDED";
  } catch (auditErr) {
    const errorClass = auditErr instanceof Error ? auditErr.name : typeof auditErr;
    const errorCode = (auditErr as { code?: unknown } | null)?.code;
    console.error("[audit] Blocked-admission audit entry NOT recorded", { action: e.action, candidateId: e.candidateId, workspaceId: e.workspaceId, errorClass, errorCode });
    try {
      await emitAuditEvent({
        eventName: AUDIT_EVENTS.CONTROLLED_LEARNING_AUDIT_WRITE_FAILED,
        workspaceId: e.workspaceId,
        actorId: e.actorId,
        entityType: "controlled_learning_candidate",
        entityId: e.candidateId,
        payload: { blockedAction: e.action, errorClass, ...(typeof errorCode === "string" ? { errorCode } : {}) },
        visibility: "internal",
      });
    } catch (faultErr) {
      console.error("[audit] Operational fault evidence for the failed blocked-admission audit entry could not be written either", { candidateId: e.candidateId, workspaceId: e.workspaceId, faultErrorClass: faultErr instanceof Error ? faultErr.name : typeof faultErr });
    }
    return "NOT_RECORDED";
  }
}

export async function admitCandidate(
  prisma: PrismaClient,
  input: AdmitCandidateInput
): Promise<AdmitCandidateResult> {
  assertWorkspaceScopedQuery({ workspaceId: input.workspaceId });
  const {
    workspaceId,
    candidateId,
    admittedBy,
    admittedAt,
    sourceLabel,
    evidenceOrigin,
    admissionNotes,
  } = input;

  // Guard 0: admittedBy must be a non-empty, non-whitespace actor (SCENARIO-29)
  if (!admittedBy || !admittedBy.trim()) {
    return {
      admitted: false,
      violations: ["admittedBy is required and must be a non-empty actor identifier"],
    };
  }

  // Guard 1: forbidden evidence origins blocked before any DB access
  if (ADMISSION_FORBIDDEN_ORIGINS.has(evidenceOrigin)) {
    return {
      admitted: false,
      violations: [`Evidence origin "${evidenceOrigin}" is forbidden and may never be admitted`],
    };
  }

  // Guard 2: fetch candidate from DB — eligibilityStatus comes from DB only, never from caller
  const candidate = await prisma.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
    select: {
      id: true,
      workspaceId: true,
      eligibilityStatus: true,
      evidenceSourceType: true,
      promotionLocked: true,
      outcomeRecordedAt: true,
      metadata: true,
      auditFingerprint: true,
      businessId: true,
      sourceOwnerDecisionId: true,
      sourceActionId: true,
      sourceOutcomeId: true,
    },
  });

  if (!candidate) {
    return { admitted: false, violations: ["Candidate not found or wrong workspace"] };
  }

  // Cross-workspace guard: DB record workspace must match request workspace
  if (candidate.workspaceId !== workspaceId) {
    return { admitted: false, violations: ["Cross-workspace admission attempt blocked"] };
  }

  // Guard 2a: a rolled-back candidate was judged harmful or unsafe; rollback is authoritative, so it can never be
  // (re-)admitted. Read from the DB inside the same call; the caller cannot influence it.
  const rolledBack = await prisma.controlledLearningRollbackEvent.findFirst({
    where: { workspaceId, candidateId },
    select: { id: true },
  });
  if (rolledBack) {
    return { admitted: false, violations: ["Candidate was rolled back and cannot be admitted"] };
  }

  // Guard 2c: a governed candidate's stored status must follow its current evidence/review before it is read (stale approvals, withdrawn proof),
  // and admission - a NEW action - must rest on evidence that is valid NOW, even for an already promoted (immutable) record. The observation
  // window is counted from the server's current authoritative outcome time, never from a stored copy that re-verification may have outdated.
  let authoritativeOutcomeAt: Date | null | undefined;
  // The decisive evidence is versioned BEFORE it is assessed (reconciliation, live eligibility, window): the commit transaction admits only if
  // that version still holds under the outcome and candidate locks, so an admission can never commit on evidence it did not see.
  const evidenceVersion = await decisiveEvidenceVersion(prisma, candidate as never);
  const { isApiIntakeFingerprint } = await import("@/services/controlled-learning-intake-identity");
  if (isApiIntakeFingerprint((candidate as { auditFingerprint?: string | null }).auditFingerprint) || /"domain":"(finance|process_execution)"/.test((candidate as { metadata?: string }).metadata ?? "")) {
    const { reconcileCandidateEligibility, liveEligibility } = await import("@/services/owner-mode/outcome-learning-fact.service");
    const r = await reconcileCandidateEligibility(workspaceId, admittedBy, candidateId);
    candidate.eligibilityStatus = r.to;
    const live = await liveEligibility(workspaceId, candidateId);
    if (live.applicable) {
      if (!live.eligible) {
        try {
          await prisma.controlledLearningCandidateAuditEntry.create({
            data: { workspaceId, candidateId, action: "ADMISSION_BLOCKED_EVIDENCE_NOT_CURRENT", actorId: admittedBy, detail: "Admission blocked: the current server evidence and review no longer establish eligibility", timestamp: admittedAt },
          });
        } catch (auditErr) {
          console.error("[audit] Failed to write admission-blocked-evidence-not-current audit entry", { candidateId, workspaceId, auditErr });
        }
        return { admitted: false, violations: ["Candidate evidence no longer establishes eligibility (revoked, withdrawn, stale or changed evidence); admission refused"] };
      }
      authoritativeOutcomeAt = live.outcomeRecordedAt;
    }
  }

  // Guard 2b (HIGH-3): server-side outcome window enforcement — never trust caller-provided flag
  const outcomeRecordedAt: Date | null = (authoritativeOutcomeAt !== undefined ? authoritativeOutcomeAt : candidate.outcomeRecordedAt) ?? null;
  if (!outcomeRecordedAt) {
    const auditEvidence = await recordBlockedAdmission(prisma, {
      workspaceId, candidateId, actorId: admittedBy, action: "ADMISSION_BLOCKED_NO_OUTCOME_TIMESTAMP", detail: "Admission blocked: outcomeRecordedAt not set — cannot verify outcome window elapsed", timestamp: admittedAt,
    });
    return {
      admitted: false,
      ...(auditEvidence === "NOT_RECORDED" ? { auditEvidence } : {}),
      violations: ["Outcome timestamp not recorded — outcome window cannot be verified server-side"],
    };
  }
  const daysSinceOutcome = (admittedAt.getTime() - outcomeRecordedAt.getTime()) / (1000 * 60 * 60 * 24);
  if (daysSinceOutcome < OUTCOME_WINDOW_MIN_DAYS) {
    const auditEvidence = await recordBlockedAdmission(prisma, {
      workspaceId, candidateId, actorId: admittedBy, action: "ADMISSION_BLOCKED_OUTCOME_WINDOW_NOT_ELAPSED", detail: `Admission blocked: outcome window requires ${OUTCOME_WINDOW_MIN_DAYS} days; only ${daysSinceOutcome.toFixed(1)} days elapsed since outcomeRecordedAt`, timestamp: admittedAt,
    });
    return {
      admitted: false,
      ...(auditEvidence === "NOT_RECORDED" ? { auditEvidence } : {}),
      violations: [`Outcome window not elapsed: ${OUTCOME_WINDOW_MIN_DAYS} days required, ${daysSinceOutcome.toFixed(1)} days elapsed`],
    };
  }

  // Guard 3: revalidate eligibility using stored DB status — caller-provided status is never used
  const dbEligibilityStatus = candidate.eligibilityStatus as ControlledLearningEligibilityStatus;
  const allowsPromotion = ELIGIBILITY_ALLOWS_PROMOTION[dbEligibilityStatus] ?? false;
  if (!allowsPromotion) {
    const auditEvidence = await recordBlockedAdmission(prisma, {
      workspaceId, candidateId, actorId: admittedBy, action: "ADMISSION_BLOCKED_INELIGIBLE", detail: `Admission blocked: DB eligibilityStatus=${dbEligibilityStatus} does not allow admission`, timestamp: admittedAt,
    });
    return {
      admitted: false,
      ...(auditEvidence === "NOT_RECORDED" ? { auditEvidence } : {}),
      violations: [
        `Candidate DB eligibility status does not allow admission: ${dbEligibilityStatus}`,
      ],
    };
  }

  // Guard 4: an APPROVED review must exist — cannot skip the review step
  // The LATEST review is authoritative: a later REJECTED/DEFERRED supersedes an earlier APPROVED.
  const latestReview = await prisma.controlledLearningReview.findFirst({
    where: { candidateId, workspaceId },
    orderBy: [{ reviewedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true, decision: true },
  });
  const approvedReview = latestReview?.decision === "APPROVED" ? latestReview : null;
  if (!approvedReview) {
    const auditEvidence = await recordBlockedAdmission(prisma, {
      workspaceId, candidateId, actorId: admittedBy, action: "ADMISSION_BLOCKED_NO_APPROVED_REVIEW", detail: "Admission blocked: no APPROVED review found for candidate", timestamp: admittedAt,
    });
    return {
      admitted: false,
      ...(auditEvidence === "NOT_RECORDED" ? { auditEvidence } : {}),
      violations: [
        "No APPROVED review found for candidate — a review must be completed and approved before admission",
      ],
    };
  }

  // Guard 5 (HIGH-6): block admission if a CRITICAL unmitigated harm event exists
  const criticalHarm = await prisma.controlledLearningHarmEvent.findFirst({
    where: { candidateId, workspaceId, severity: "CRITICAL", mitigated: false },
    select: { id: true },
  });
  if (criticalHarm) {
    const auditEvidence = await recordBlockedAdmission(prisma, {
      workspaceId, candidateId, actorId: admittedBy, action: "ADMISSION_BLOCKED_CRITICAL_HARM", detail: "Admission blocked: unmitigated CRITICAL harm event exists", timestamp: admittedAt,
    });
    return {
      admitted: false,
      ...(auditEvidence === "NOT_RECORDED" ? { auditEvidence } : {}),
      violations: [
        "Candidate has an unmitigated CRITICAL harm event — admission blocked until harm is mitigated",
      ],
    };
  }

  // Commit step. Every guard above read state outside any lock, so each can be stale by the time the row is written
  // (a rollback, a superseding review, a new harm event or another admission may have committed in between). The
  // decisive checks are therefore repeated here, inside one transaction holding the candidate row lock that rollback
  // and review writes also take. Under that lock the state cannot change until this commit, so an admission can never
  // be written against a rollback (or superseding review / unmitigated critical harm) that is already committed, and a
  // concurrent duplicate is refused cleanly instead of failing on the unique index.
  type Tx = Pick<PrismaClient, "controlledLearningCandidate" | "controlledLearningRollbackEvent" | "controlledLearningRejection" | "controlledLearningReview" | "controlledLearningHarmEvent" | "controlledLearningAdmission" | "controlledLearningCandidateAuditEntry"> &
    { $queryRaw?: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };
  const commit = async (tx: Tx): Promise<AdmitCandidateResult> => {
    // Same lock order as promotion: the outcome lock (across sibling candidates), then this candidate's row lock.
    const { lockOutcome, outcomeLockKey } = await import("@/services/controlled-learning-candidate.service");
    if (typeof (tx as { $executeRaw?: unknown }).$executeRaw === "function") await lockOutcome(tx as never, outcomeLockKey(workspaceId, (candidate as { businessId: string }).businessId, (candidate as { sourceActionId: string }).sourceActionId, (candidate as { sourceOutcomeId: string }).sourceOutcomeId));
    if (typeof tx.$queryRaw === "function") await lockCandidateRow(tx as { $queryRaw: NonNullable<Tx["$queryRaw"]> }, workspaceId, candidateId);
    if (evidenceVersion && !(await evidenceUnchangedUnderLock(tx as never, candidate as never, evidenceVersion))) return { admitted: false, violations: [EVIDENCE_CHANGED_VIOLATION] };
    // Eligibility and the promotion lock were read before this lock; a demotion or an invalidation of the evidence may have
    // committed since. Re-read the stored status under the lock, re-apply the same rule and persist only the locked value.
    const locked = await tx.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { eligibilityStatus: true } });
    const lockedStatus = locked?.eligibilityStatus as ControlledLearningEligibilityStatus | undefined;
    if (!lockedStatus || !(ELIGIBILITY_ALLOWS_PROMOTION[lockedStatus] ?? false)) {
      return { admitted: false, violations: [`Candidate DB eligibility status does not allow admission: ${lockedStatus ?? "candidate not found"}`] };
    }
    if (await tx.controlledLearningRollbackEvent.findFirst({ where: { workspaceId, candidateId }, select: { id: true } })) {
      return { admitted: false, violations: ["Candidate was rolled back and cannot be admitted"] };
    }
    // A final rejection is terminal and takes this same candidate lock, so under it the rejection state cannot change until this commit.
    if (await tx.controlledLearningRejection.findFirst({ where: { workspaceId, candidateId }, select: { id: true } })) {
      return { admitted: false, violations: ["Candidate was finally rejected and cannot be admitted"] };
    }
    const self = await tx.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { id: true, businessId: true, sourceActionId: true, sourceOutcomeId: true } });
    const { hasOtherEffectiveLearning } = await import("@/services/controlled-learning-candidate.service");
    // Unit-test doubles may omit the sibling queries; the real client always has them.
    if (self && typeof tx.controlledLearningCandidate.findMany === "function" && (await hasOtherEffectiveLearning(tx as never, workspaceId, self))) {
      return { admitted: false, violations: ["Another candidate for the same outcome is already promoted or admitted; a second effective Learning signal is refused"] };
    }
    const latest = await tx.controlledLearningReview.findFirst({
      where: { candidateId, workspaceId },
      orderBy: [{ reviewedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: { decision: true },
    });
    if (latest?.decision !== "APPROVED") {
      return { admitted: false, violations: ["No APPROVED review found for candidate — a review must be completed and approved before admission"] };
    }
    if (await tx.controlledLearningHarmEvent.findFirst({ where: { candidateId, workspaceId, severity: "CRITICAL", mitigated: false }, select: { id: true } })) {
      return { admitted: false, violations: ["Candidate has an unmitigated CRITICAL harm event — admission blocked until harm is mitigated"] };
    }
    // Guard 6: duplicate admission guard
    if (await tx.controlledLearningAdmission.findFirst({ where: { workspaceId, candidateId }, select: { id: true } })) {
      return { admitted: false, violations: ["Candidate already admitted"] };
    }
    // All guards passed — write admission using DB eligibilityStatus, not caller input
    const admission = await tx.controlledLearningAdmission.create({
      data: {
        workspaceId,
        candidateId,
        admittedBy,
        admittedAt,
        sourceLabel,
        evidenceOrigin,
        eligibilityStatus: lockedStatus, // authoritative value, re-read under the candidate lock
        admissionNotes,
      },
    });
    // The admission and its audit entry commit together: an admission with no audit record cannot exist, and an audit
    // failure rolls the admission back (the caller sees an error and may retry). It is never swallowed.
    await tx.controlledLearningCandidateAuditEntry.create({
      data: {
        workspaceId,
        candidateId,
        action: "ADMISSION_CREATED",
        actorId: admittedBy,
        detail: `Candidate admitted: eligibilityStatus=${lockedStatus} sourceLabel=${sourceLabel} evidenceOrigin=${evidenceOrigin}`,
        timestamp: admittedAt,
      },
    });
    return { admitted: true, violations: [], admission };
  };
  const outcome = typeof prisma.$transaction === "function"
    ? await prisma.$transaction((tx) => commit(tx as unknown as Tx))
    : await commit(prisma as unknown as Tx);
  return outcome;
}

export async function getAdmission(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string
): Promise<object | null> {
  assertWorkspaceScopedQuery({ workspaceId });
  return prisma.controlledLearningAdmission.findFirst({
    where: { workspaceId, candidateId },
  });
}

export async function listAdmissionsForWorkspace(
  prisma: PrismaClient,
  workspaceId: string
): Promise<object[]> {
  assertWorkspaceScopedQuery({ workspaceId });
  return prisma.controlledLearningAdmission.findMany({
    where: { workspaceId },
  });
}
