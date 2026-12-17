import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { assertWorkspaceScopedQuery } from "@/domain/owner-mode/security-rules";

const MAX_RETENTION_DAYS = 3650; // 10 years

interface SetRetentionPolicyInput {
  workspaceId: string;
  retentionDays: number;
  appliedBy: string;
  appliedAt: Date;
  policyNotes: string;
}

interface RetentionPolicyResult {
  set: boolean;
  violations: string[];
  policy?: object;
}

export async function setRetentionPolicy(
  prisma: PrismaClient,
  input: SetRetentionPolicyInput
): Promise<RetentionPolicyResult> {
  assertWorkspaceScopedQuery({ workspaceId: input.workspaceId });
  const violations: string[] = [];

  if (!input.workspaceId) violations.push("workspaceId is required");
  if (!input.appliedBy) violations.push("appliedBy is required");
  if (
    typeof input.retentionDays !== "number" ||
    !Number.isInteger(input.retentionDays) ||
    input.retentionDays <= 0
  ) {
    violations.push("retentionDays must be a positive integer");
  } else if (input.retentionDays > MAX_RETENTION_DAYS) {
    violations.push(`retentionDays must not exceed ${MAX_RETENTION_DAYS} (10 years)`);
  }

  if (violations.length > 0) {
    return { set: false, violations };
  }

  // Policy write and its audit evidence commit together (hash-chained via emitAuditEvent); no swallowed failure.
  const policy = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const saved = await tx.controlledLearningRetentionPolicy.upsert({
      where: { workspaceId: input.workspaceId },
      update: {
        retentionDays: input.retentionDays,
        appliedBy: input.appliedBy,
        appliedAt: input.appliedAt,
        policyNotes: input.policyNotes ?? "",
      },
      create: {
        workspaceId: input.workspaceId,
        retentionDays: input.retentionDays,
        appliedBy: input.appliedBy,
        appliedAt: input.appliedAt,
        policyNotes: input.policyNotes ?? "",
      },
    });
    // actorId is omitted (requires User FK; appliedBy is an email string, not a User UUID).
    await emitAuditEvent(
      {
        eventName: AUDIT_EVENTS.CONTROLLED_LEARNING_RETENTION_POLICY_SET,
        workspaceId: input.workspaceId,
        entityType: "ControlledLearningRetentionPolicy",
        payload: { retentionDays: input.retentionDays, appliedBy: input.appliedBy },
      },
      tx,
    );
    return saved;
  });

  return { set: true, violations: [], policy };
}

export async function getRetentionPolicy(
  prisma: PrismaClient,
  workspaceId: string
): Promise<object | null> {
  assertWorkspaceScopedQuery({ workspaceId });
  return prisma.controlledLearningRetentionPolicy.findFirst({
    where: { workspaceId },
  });
}
