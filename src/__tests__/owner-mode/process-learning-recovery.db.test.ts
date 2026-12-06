/**
 * Process-outcome learning recovers the real owner-decision / action / outcome chain — real PostgreSQL (throwaway DB only).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/process-learning-recovery.db.test.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { determineAndCreateLearningCandidate } from "@/services/owner-mode/owner-outcome-verification.service";

const ws = randomUUID();
const otherWs = randomUUID();
const completer = randomUUID();
const verifier = randomUUID();
let businessId: string;

async function seed(o: { approval?: "approved" | "revoked" | "none" | "foreign"; completedBy?: string | null; verifiedBy?: string | null } = {}) {
  const taskKey = `lr_${randomUUID().slice(0, 8)}`;
  const outcomeId = randomUUID();
  let approvalMemoryId: string | null = null;
  const approval = o.approval ?? "approved";
  if (approval !== "none") {
    approvalMemoryId = randomUUID();
    await db.ownerApprovalMemory.create({
      data: {
        id: approvalMemoryId,
        workspaceId: approval === "foreign" ? otherWs : ws,
        scope: `process_task:${taskKey}`, contentHash: randomUUID(), riskClass: "LOW",
        approvalStatus: approval === "revoked" ? "revoked" : "approved",
        approvedByUserId: verifier,
      } as any,
    });
  }
  await db.ownerActionOutcome.create({
    data: {
      id: outcomeId, workspaceId: ws, businessId, taskKey, outcomeStatus: "worked", taskType: "process_execution",
      verificationStatus: "verified", verificationClassification: "SUCCESS",
      verifiedByActorId: o.verifiedBy === undefined ? verifier : o.verifiedBy, verifiedAt: new Date(),
      actualMetricName: "dso", beforeValue: 60, afterValue: 40,
    } as any,
  });
  await db.processExecutionTask.create({
    data: {
      id: randomUUID(), workspaceId: ws, businessId, taskKey, sourceFamily: "PROCESS_CORRECTION", sourceFindingKey: "k",
      executionRoute: "CREATE_OWNER_APPROVAL_TASK", actionOwner: "OWNER", approvalLevel: "OWNER_APPROVAL_REQUIRED",
      status: "OUTCOME_RECORDED", requiredEvidence: [], evidenceRefs: [], completionCriteria: "x", reassessmentTrigger: "x",
      riskIfIgnored: "x", ownerVisibleSummary: "t", severity: "HIGH", priorityRank: 1,
      completedByUserId: o.completedBy === undefined ? completer : o.completedBy, completedAt: new Date(),
      outcomeId, outcomeRecordedAt: new Date(), approvalMemoryId, updatedAt: new Date(),
    } as any,
  });
  return { outcomeId, taskKey };
}
const run = (outcomeId: string, cls: any = "SUCCESS") => determineAndCreateLearningCandidate(ws, outcomeId, cls, verifier);
const meta = async (id: string) => JSON.parse(((await db.controlledLearningCandidate.findUnique({ where: { id } })) as any).metadata);

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] process-outcome learning recovers real relationships", () => {
  beforeAll(async () => {
    for (const id of [completer, verifier]) {
      await db.user.upsert({ where: { id }, update: {}, create: { id, email: `lr-${id}@test.local`, name: "LR", isActive: true, updatedAt: new Date() } });
    }
    for (const id of [ws, otherWs]) {
      await db.clientAccount.upsert({ where: { id }, update: {}, create: { id, name: `LR ${id}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    }
    businessId = (await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "LR", businessType: "generic_local_service", createdBy: completer } })).id;
  });
  afterAll(async () => {
    await db.controlledLearningCandidateAuditEntry.deleteMany({ where: { workspaceId: ws } });
    await db.controlledLearningCandidate.deleteMany({ where: { workspaceId: ws } });
    await db.processExecutionTask.deleteMany({ where: { workspaceId: ws } });
    await db.ownerActionOutcome.deleteMany({ where: { workspaceId: ws } });
    await db.ownerApprovalMemory.deleteMany({ where: { workspaceId: { in: [ws, otherWs] } } });
  });

  it("links the stored approval, task and outcome; marks independent provenance; leaves unproven gate facts visible and promotion locked", async () => {
    const { outcomeId, taskKey } = await seed();
    const id = await run(outcomeId);
    expect(id).toBeTruthy();
    const c = (await db.controlledLearningCandidate.findUnique({ where: { id: id! } })) as any;
    const task = await db.processExecutionTask.findFirst({ where: { workspaceId: ws, taskKey } });
    expect(c.sourceOutcomeId).toBe(outcomeId);
    expect(c.sourceActionId).toBe(task!.id);
    expect(c.sourceOwnerDecisionId).toBe(task!.approvalMemoryId);
    expect(c.promotionLocked).toBe(false);
    const m = await meta(id!);
    expect(m.evidenceProvenance.independence).toBe("INDEPENDENT");
    expect(m.processGate.ok).toBe(false);
    expect(m.processGate.unprovenFacts).toContain("proofStatus");
    expect((await db.ownerActionOutcome.findUnique({ where: { id: outcomeId } }))!.learningCandidateId).toBe(id);
  });

  it("is idempotent: a repeat returns the same candidate and creates no second", async () => {
    const { outcomeId } = await seed();
    const a = await run(outcomeId);
    const b = await run(outcomeId);
    expect(b).toBe(a);
    expect(await db.controlledLearningCandidate.count({ where: { workspaceId: ws, sourceOutcomeId: outcomeId } })).toBe(1);
  });

  it("same actor completes and verifies → SELF_ATTESTED; missing actor → unknown (null), never independent", async () => {
    const self = await run((await seed({ completedBy: verifier })).outcomeId);
    expect((await meta(self!)).evidenceProvenance.independence).toBe("SELF_ATTESTED");
    const unknown = await run((await seed({ completedBy: null })).outcomeId);
    expect((await meta(unknown!)).evidenceProvenance.independence).toBeNull();
  });

  it("fabricates nothing: no approval, revoked approval, another workspace's approval, or a non-terminal class → null", async () => {
    for (const approval of ["none", "revoked", "foreign"] as const) {
      const { outcomeId } = await seed({ approval });
      expect(await run(outcomeId)).toBeNull();
      expect(await db.controlledLearningCandidate.count({ where: { workspaceId: ws, sourceOutcomeId: outcomeId } })).toBe(0);
    }
    expect(await run((await seed()).outcomeId, "INCONCLUSIVE")).toBeNull();
  });
});
