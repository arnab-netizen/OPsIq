import type { PrismaClient } from "@/generated/prisma/client";
import { assertWorkspaceScopedQuery } from "@/domain/owner-mode/security-rules";
import { lockCandidateRow } from "@/services/controlled-learning-candidate.service";

export interface RejectCandidateFinalInput {
  workspaceId: string;
  candidateId: string;
  rejectedBy: string;
  rejectedAt: Date;
  rejectionReason: string;
  rejectionCode: string;
}

export interface RejectCandidateFinalResult {
  rejected: boolean;
  violations: string[];
  rejection?: object;
}

export async function rejectCandidateFinal(
  prisma: PrismaClient,
  input: RejectCandidateFinalInput
): Promise<RejectCandidateFinalResult> {
  assertWorkspaceScopedQuery({ workspaceId: input.workspaceId });
  const { workspaceId, candidateId, rejectedBy, rejectedAt, rejectionReason, rejectionCode } =
    input;

  // One transaction under the candidate row lock that promotion, admission, review and rollback also take: every precondition
  // below is read under that lock, so the rejection is strictly ordered before or after each of them and can never coexist with
  // an admission or a promotion. The rejection and its REJECTION_CREATED audit record commit together: if the audit record
  // cannot be written the whole rejection rolls back and the error propagates, so a rejection is never reported as committed
  // without its durable audit record, no half-recorded state exists, and a retry is safe. An already-admitted candidate is
  // reversed through the established rollback mechanism, never by rewriting history.
  const write = async (c: any): Promise<RejectCandidateFinalResult> => {
    if (typeof c.$queryRaw === "function") await lockCandidateRow(c, workspaceId, candidateId);

    const candidate = await c.controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId } });
    if (!candidate) {
      return { rejected: false, violations: ["Candidate not found or wrong workspace"] };
    }
    if (await c.controlledLearningRejection.findFirst({ where: { workspaceId, candidateId } })) {
      return { rejected: false, violations: ["Candidate already rejected"] };
    }
    if (await c.controlledLearningAdmission.findFirst({ where: { workspaceId, candidateId } })) {
      return { rejected: false, violations: ["Candidate already admitted; cannot reject (use the rollback mechanism to reverse an admission)"] };
    }
    if (candidate.promotionLocked) {
      return { rejected: false, violations: ["Cannot finally reject a promoted (locked) candidate"] };
    }

    const created = await c.controlledLearningRejection.create({
      data: { workspaceId, candidateId, rejectedBy, rejectedAt, rejectionReason, rejectionCode },
    });
    await c.controlledLearningCandidateAuditEntry.create({
      data: {
        workspaceId,
        candidateId,
        action: "REJECTION_CREATED",
        actorId: rejectedBy,
        detail: `Final rejection recorded: code=${rejectionCode} reason=${rejectionReason}`,
        timestamp: rejectedAt,
      },
    });
    return { rejected: true, violations: [], rejection: created };
  };
  // Unit-test doubles may omit $transaction; the real client always has it.
  return typeof (prisma as any).$transaction === "function"
    ? (prisma as any).$transaction((tx: unknown) => write(tx))
    : write(prisma);
}

export async function getRejection(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string
): Promise<object | null> {
  assertWorkspaceScopedQuery({ workspaceId });
  return (prisma as any).controlledLearningRejection.findFirst({
    where: { workspaceId, candidateId },
  });
}

export async function listRejectionsForWorkspace(
  prisma: PrismaClient,
  workspaceId: string
): Promise<object[]> {
  assertWorkspaceScopedQuery({ workspaceId });
  return (prisma as any).controlledLearningRejection.findMany({
    where: { workspaceId },
  });
}
