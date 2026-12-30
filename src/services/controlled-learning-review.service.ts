import type { PrismaClient } from "@/generated/prisma/client";
import { lockCandidateRow } from "@/services/controlled-learning-candidate.service";
import { assertWorkspaceScopedQuery } from "@/domain/owner-mode/security-rules";

export type ReviewDecision = "APPROVED" | "REJECTED" | "DEFERRED";

/**
 * Whether a review is independent of whoever submitted the candidate.
 *   SELF        reviewer is the same authenticated actor that submitted the candidate (legitimate for a sole operator,
 *               but never to be presented as independent verification)
 *   INDEPENDENT reviewer differs from the recorded submitter
 *   UNKNOWN     the submitter was not recorded (candidates created before attribution existed)
 */
export type ReviewIndependence = "SELF" | "INDEPENDENT" | "UNKNOWN";

export function classifyReviewIndependence(submitterId: string | null | undefined, reviewerId: string): ReviewIndependence {
  if (!submitterId) return "UNKNOWN";
  return submitterId === reviewerId ? "SELF" : "INDEPENDENT";
}

export type SubmitterReader = { controlledLearningCandidateAuditEntry: { findFirst(args: unknown): Promise<{ actorId: string | null } | null> } };

export async function findSubmitterId(db: SubmitterReader, workspaceId: string, candidateId: string): Promise<string | null> {
  const entry = await db.controlledLearningCandidateAuditEntry.findFirst({
    where: { workspaceId, candidateId, action: { in: ["SUBMITTED", "REJECTED"] } },
    orderBy: { timestamp: "asc" },
    select: { actorId: true },
  });
  return entry?.actorId ?? null;
}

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
  independence?: ReviewIndependence;
}

export interface CreateReviewResult {
  independence?: ReviewIndependence;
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

  const candidate = await prisma.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
  });

  if (!candidate) {
    return { violations: ["Candidate not found or wrong workspace"] };
  }

  type Tx = {
    controlledLearningReview: { create(a: unknown): Promise<ReviewRecord> };
    controlledLearningCandidateAuditEntry: { create(a: unknown): Promise<unknown> };
    $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown>;
  };
  const p = prisma as unknown as Tx & { $transaction?: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T> };
  const insert = async (c: Tx) => {
    const independence = classifyReviewIndependence(await findSubmitterId(c as unknown as SubmitterReader, workspaceId, candidateId), reviewerId);
    const created = await c.controlledLearningReview.create({
      data: { workspaceId, candidateId, reviewerId, decision, reviewNotes, reviewedAt },
      select: { id: true, workspaceId: true, candidateId: true, reviewerId: true, decision: true, reviewNotes: true, reviewedAt: true, createdAt: true },
    });
    // The review and its audit entry commit together: a decision with no audit record cannot exist.
    await c.controlledLearningCandidateAuditEntry.create({
      data: { workspaceId, candidateId, action: `REVIEW_${decision}`, actorId: reviewerId, detail: `Review recorded: decision=${decision} by reviewer=${reviewerId} independence=${independence}`, timestamp: reviewedAt },
    });
    return { ...created, independence };
  };

  // Same candidate row lock as promotion: a review decision and a promotion are strictly ordered.
  const review = typeof p.$transaction === "function"
    ? await p.$transaction(async (tx) => { await lockCandidateRow(tx, workspaceId, candidateId); return insert(tx); })
    : await insert(p);

  return review;
}

export async function listReviewsForCandidate(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string
): Promise<ReviewRecord[]> {
  assertWorkspaceScopedQuery({ workspaceId });
  const candidate = await prisma.controlledLearningCandidate.findFirst({
    where: { id: candidateId, workspaceId },
  });

  if (!candidate) {
    return [];
  }

  const reviews = await prisma.controlledLearningReview.findMany({
    where: { workspaceId, candidateId },
    orderBy: { reviewedAt: "desc" },
  });
  const submitterId = await findSubmitterId(prisma as unknown as SubmitterReader, workspaceId, candidateId);
  return reviews.map((r) => ({ ...r, independence: classifyReviewIndependence(submitterId, r.reviewerId) }));
}

export async function listReviewsForWorkspace(
  prisma: PrismaClient,
  workspaceId: string
): Promise<ReviewRecord[]> {
  assertWorkspaceScopedQuery({ workspaceId });
  return prisma.controlledLearningReview.findMany({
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
  const review = await prisma.controlledLearningReview.findFirst({
    where: { id: reviewId, workspaceId },
  });

  return review ?? null;
}
