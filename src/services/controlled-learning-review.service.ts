import type { PrismaClient } from "@/generated/prisma/client";
import { lockCandidateRow } from "@/services/controlled-learning-candidate.service";
import { assertWorkspaceScopedQuery } from "@/domain/owner-mode/security-rules";

export type ReviewDecision = "APPROVED" | "REJECTED" | "DEFERRED";

const VALID_DECISIONS: ReviewDecision[] = ["APPROVED", "REJECTED", "DEFERRED"];

export interface CreateReviewInput {
  workspaceId: string;
  candidateId: string;
  reviewerId: string;
  decision: ReviewDecision;
  reviewNotes: string;
  reviewedAt: Date;
}

export interface ReviewRecord {
  id: string;
  workspaceId: string;
  candidateId: string;
  reviewerId: string;
  decision: string;
  reviewNotes: string;
  reviewedAt: Date;
  createdAt: Date;
  updatedAt?: Date;
}

export interface CreateReviewResult {
  violations?: string[];
  id?: string;
  workspaceId?: string;
  candidateId?: string;
  reviewerId?: string;
  decision?: string;
  reviewNotes?: string;
  reviewedAt?: Date;
  createdAt?: Date;
}

export async function createReview(
  prisma: PrismaClient,
  input: CreateReviewInput
): Promise<CreateReviewResult> {
  assertWorkspaceScopedQuery({ workspaceId: input.workspaceId });
  const { workspaceId, candidateId, reviewerId, decision, reviewNotes, reviewedAt } = input;

  if (!VALID_DECISIONS.includes(decision)) {
    return {
      violations: [`Invalid decision: "${decision}". Must be one of APPROVED, REJECTED, DEFERRED`],
    };
  }

  const candidate = await (prisma as any).controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
  });

  if (!candidate) {
    return { violations: ["Candidate not found or wrong workspace"] };
  }

  type Tx = { controlledLearningReview: { create(a: unknown): Promise<ReviewRecord> }; $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };
  const p = prisma as unknown as Tx & { $transaction?: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T> };
  const insert = (c: Tx) => c.controlledLearningReview.create({
    data: {
      workspaceId,
      candidateId,
      reviewerId,
      decision,
      reviewNotes,
      reviewedAt,
    },
    select: {
      id: true,
      workspaceId: true,
      candidateId: true,
      reviewerId: true,
      decision: true,
      reviewNotes: true,
      reviewedAt: true,
      createdAt: true,
    },
  });

  // Same candidate row lock as promotion: a review decision and a promotion are strictly ordered.
  const review = typeof p.$transaction === "function"
    ? await p.$transaction(async (tx) => { await lockCandidateRow(tx, workspaceId, candidateId); return insert(tx); })
    : await insert(p);

  try {
    await (prisma as any).controlledLearningCandidateAuditEntry.create({
      data: {
        workspaceId,
        candidateId,
        action: `REVIEW_${decision}`,
        actorId: reviewerId,
        detail: `Review recorded: decision=${decision} by reviewer=${reviewerId}`,
        timestamp: reviewedAt,
      },
    });
  } catch (auditErr) {
    console.error("[audit] Failed to write review audit entry", { candidateId, workspaceId, auditErr });
  }

  return review;
}

export async function listReviewsForCandidate(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string
): Promise<ReviewRecord[]> {
  assertWorkspaceScopedQuery({ workspaceId });
  const candidate = await (prisma as any).controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
  });

  if (!candidate) {
    return [];
  }

  return (prisma as any).controlledLearningReview.findMany({
    where: { workspaceId, candidateId },
    orderBy: { reviewedAt: "desc" },
  });
}

export async function listReviewsForWorkspace(
  prisma: PrismaClient,
  workspaceId: string
): Promise<ReviewRecord[]> {
  assertWorkspaceScopedQuery({ workspaceId });
  return (prisma as any).controlledLearningReview.findMany({
    where: { workspaceId },
    orderBy: { reviewedAt: "desc" },
  });
}

export async function getReview(
  prisma: PrismaClient,
  workspaceId: string,
  reviewId: string
): Promise<ReviewRecord | null> {
  assertWorkspaceScopedQuery({ workspaceId });
  const review = await (prisma as any).controlledLearningReview.findFirst({
    where: { id: reviewId, workspaceId },
  });

  return review ?? null;
}
