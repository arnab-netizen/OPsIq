import type { PrismaClient } from "@/generated/prisma/client";
import { lockCandidateRow } from "@/services/controlled-learning-candidate.service";
import { assertWorkspaceScopedQuery } from "@/domain/owner-mode/security-rules";

const VALID_ROLLBACK_CODES = [
  "REGRESSION_DETECTED",
  "HARM_DETECTED",
  "MANUAL_OVERRIDE",
  "POLICY_VIOLATION",
] as const;
type RollbackCode = typeof VALID_ROLLBACK_CODES[number];

export interface RecordRollbackEventInput {
  workspaceId: string;
  candidateId: string;
  rolledBackBy: string;
  rolledBackAt: Date;
  rollbackReason: string;
  rollbackCode: RollbackCode;
}

export interface RecordRollbackEventResult {
  recorded: boolean;
  violations: string[];
  event?: object;
}

export async function recordRollbackEvent(
  prisma: PrismaClient,
  input: RecordRollbackEventInput
): Promise<RecordRollbackEventResult> {
  assertWorkspaceScopedQuery({ workspaceId: input.workspaceId });
  const violations: string[] = [];

  if (!VALID_ROLLBACK_CODES.includes(input.rollbackCode)) {
    violations.push(`Invalid rollbackCode: ${input.rollbackCode}. Must be one of ${VALID_ROLLBACK_CODES.join(", ")}`);
  }

  if (!input.workspaceId) violations.push("workspaceId is required");
  if (!input.candidateId) violations.push("candidateId is required");
  if (!input.rolledBackBy) violations.push("rolledBackBy is required");
  if (!input.rollbackReason) violations.push("rollbackReason is required");

  if (violations.length > 0) {
    return { recorded: false, violations };
  }

  const candidate = await prisma.controlledLearningCandidate.findFirst({
    where: { id: input.candidateId, workspaceId: input.workspaceId },
  });

  if (!candidate) {
    return { recorded: false, violations: ["Candidate not found in workspace"] };
  }

  // The rollback event and its audit entry commit together. A rollback with no audit record cannot exist, and an
  // audit failure rolls the whole rollback back (the caller sees an error and may retry); it is never swallowed.
  const write = async (c: Pick<PrismaClient, "controlledLearningRollbackEvent" | "controlledLearningCandidateAuditEntry"> & { $queryRaw?: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> }) => {
    // Serialise with admission and review on the candidate row (the same lock they take), explicitly rather than
    // relying on the foreign-key row lock the insert happens to take.
    if (typeof c.$queryRaw === "function") await lockCandidateRow(c as { $queryRaw: NonNullable<typeof c.$queryRaw> }, input.workspaceId, input.candidateId);
    const created = await c.controlledLearningRollbackEvent.create({
      data: {
        workspaceId: input.workspaceId,
        candidateId: input.candidateId,
        rolledBackBy: input.rolledBackBy,
        rolledBackAt: input.rolledBackAt,
        rollbackReason: input.rollbackReason,
        rollbackCode: input.rollbackCode,
      },
    });
    await c.controlledLearningCandidateAuditEntry.create({
      data: {
        workspaceId: input.workspaceId,
        candidateId: input.candidateId,
        action: `ROLLBACK_${input.rollbackCode}`,
        actorId: input.rolledBackBy,
        detail: `Rollback recorded: code=${input.rollbackCode} reason=${input.rollbackReason}`,
        timestamp: input.rolledBackAt,
      },
    });
    return created;
  };
  const event = typeof prisma.$transaction === "function" ? await prisma.$transaction((tx) => write(tx)) : await write(prisma);

  return { recorded: true, violations: [], event };
}

export async function listRollbackEventsForCandidate(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string
): Promise<object[]> {
  assertWorkspaceScopedQuery({ workspaceId });
  return prisma.controlledLearningRollbackEvent.findMany({
    where: { workspaceId, candidateId },
    orderBy: { createdAt: "desc" },
  });
}

export async function listRollbackEventsForWorkspace(
  prisma: PrismaClient,
  workspaceId: string
): Promise<object[]> {
  assertWorkspaceScopedQuery({ workspaceId });
  return prisma.controlledLearningRollbackEvent.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
  });
}

export async function hasBeenRolledBack(
  prisma: PrismaClient,
  workspaceId: string,
  candidateId: string
): Promise<boolean> {
  assertWorkspaceScopedQuery({ workspaceId });
  const event = await prisma.controlledLearningRollbackEvent.findFirst({
    where: { workspaceId, candidateId },
  });
  return event !== null;
}
