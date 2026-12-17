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
const proofFor = async (taskKey: string, over: Record<string, unknown> = {}, workspaceId = ws) => {
  const task = await db.processExecutionTask.findFirst({ where: { workspaceId: ws, taskKey } });
  await db.proof.create({ data: { id: randomUUID(), workspaceId, proofType: "document", status: "ACCEPTED", processExecutionTaskId: task!.id, updatedAt: new Date(), ...over } as any });
};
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
    await db.proof.deleteMany({ where: { workspaceId: { in: [ws, otherWs] } } });
    await db.auditEvent.deleteMany({ where: { workspaceId: ws } });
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
    expect(m.processGate.unprovenFacts).toContain("implementationQuality");
    expect(m.processGate.sourcedFacts.proofStatus).toBe("NO_PROOF");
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

  it("sources proof from stored proofs: none, accepted, rejected, tampered/disputed, overridden, and another workspace's proof", async () => {
    const cases: Array<[string, (k: string) => Promise<void>, string]> = [
      ["none", async () => {}, "NO_PROOF"],
      ["accepted", (k) => proofFor(k), "ACCEPTED"],
      ["rejected", (k) => proofFor(k, { status: "REJECTED" }), "REJECTED"],
      ["pending", (k) => proofFor(k, { status: "SUBMITTED" }), "PENDING"],
      ["contradictory: accepted AND tamper-suspected", async (k) => { await proofFor(k); await proofFor(k, { tamperSuspected: true }); }, "DISPUTED"],
      ["accepted but owner-overridden", (k) => proofFor(k, { ownerOverrideStatus: "OVERRIDDEN" }), "OVERRIDDEN_NOT_VERIFIED"],
      ["foreign workspace proof ignored", (k) => proofFor(k, {}, otherWs), "NO_PROOF"],
    ];
    for (const [label, setup, expected] of cases) {
      const { outcomeId, taskKey } = await seed();
      await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey }, data: { requiredEvidence: ["receipt"] } });
      await setup(taskKey);
      const id = await run(outcomeId);
      const m = await meta(id!);
      expect(m.processGate.sourcedFacts.proofStatus, label).toBe(expected);
      expect(m.processGate.sourcedFacts.proofRequired, label).toBe(true);
      // the other five facts have no source, so no case can be gate-eligible
      expect(m.processGate.ok, label).toBe(false);
      expect(m.processGate.unprovenFacts, label).not.toContain("proofStatus");
    }
  });

  it("external-event interference is recorded as conflicted attribution; caller-supplied favourable facts cannot override stored ones", async () => {
    const { outcomeId, taskKey } = await seed();
    await db.ownerActionOutcome.update({ where: { id: outcomeId }, data: { externalEventFlag: true } });
    await proofFor(taskKey, { tamperSuspected: true });
    const id = await determineAndCreateLearningCandidate(ws, outcomeId, "SUCCESS", verifier, { proofStatus: "ACCEPTED" as any, attributionStatus: "DIRECT" as any });
    const m = await meta(id!);
    expect(m.processGate.sourcedFacts.attributionStatus).toBe("CONFLICTED");
    expect(m.processGate.sourcedFacts.proofStatus).toBe("DISPUTED");
  });

  it("owner links a proof to a task once: idempotent, cross-workspace and re-pointing refused, audited", async () => {
    const { linkProofToProcessTask } = await import("@/services/owner-mode/process-learning-facts.service");
    const a = await seed(); const b = await seed();
    const proofId = randomUUID();
    await db.proof.create({ data: { id: proofId, workspaceId: ws, proofType: "document", status: "ACCEPTED", updatedAt: new Date() } as any });
    const first = await linkProofToProcessTask(ws, verifier, proofId, a.taskKey);
    expect((await linkProofToProcessTask(ws, verifier, proofId, a.taskKey)).taskId).toBe(first.taskId);
    await expect(linkProofToProcessTask(ws, verifier, proofId, b.taskKey)).rejects.toThrow(/already linked/i);
    await expect(linkProofToProcessTask(otherWs, verifier, proofId, a.taskKey)).rejects.toThrow(/not found/i);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: proofId, eventName: "owner.process_execution_proof_linked" } })).toBe(1);
  });

  it("fabricates nothing: no approval, revoked approval, another workspace's approval, or a non-terminal class → null", async () => {
    for (const approval of ["none", "revoked", "foreign"] as const) {
      const { outcomeId } = await seed({ approval });
      expect(await run(outcomeId)).toBeNull();
      expect(await db.controlledLearningCandidate.count({ where: { workspaceId: ws, sourceOutcomeId: outcomeId } })).toBe(0);
    }
    expect(await run((await seed()).outcomeId, "INCONCLUSIVE")).toBeNull();
  });

  it("implementation quality is sourced from linked complaint/rework events, negative evidence only", async () => {
    const mk = async (over: Record<string, unknown>) => {
      const { outcomeId, taskKey } = await seed();
      const task = await db.processExecutionTask.findFirst({ where: { workspaceId: ws, taskKey } });
      const proofId = randomUUID();
      await db.proof.create({ data: { id: proofId, workspaceId: ws, proofType: "document", status: "ACCEPTED", processExecutionTaskId: task!.id, updatedAt: new Date() } as any });
      if (over) await db.operationalEvent.create({ data: { id: randomUUID(), workspaceId: ws, relatedProofId: proofId, category: "quality", description: "d", updatedAt: new Date(), ...over } as any });
      return outcomeId;
    };
    const q = async (id: string) => (await meta(((await run(id)) as string))).processGate;
    // live REWORK -> POOR (gate blocks poor execution)
    const g1 = await q(await mk({ eventType: "REWORK" }));
    expect(g1.sourcedFacts.implementationQuality).toBe("POOR");
    expect(JSON.stringify(g1.unprovenFacts ?? [])).not.toContain("implementationQuality");
    // dismissed event proves nothing; no event proves nothing -> quality stays unproven
    const g2 = await q(await mk({ eventType: "REWORK", status: "DISMISSED" }));
    expect(JSON.stringify(g2.unprovenFacts ?? [])).toContain("implementationQuality");
    expect(g2.sourcedFacts.implementationQuality ?? null).toBeNull();
    const { implementationQualityFor } = await import("@/services/owner-mode/process-learning-facts.service");
    expect(implementationQualityFor([{ eventType: "COMPLAINT", severity: "MEDIUM", status: "OPEN" }])).toBe("WEAK");
    expect(implementationQualityFor([])).toBeNull();
  });
});
