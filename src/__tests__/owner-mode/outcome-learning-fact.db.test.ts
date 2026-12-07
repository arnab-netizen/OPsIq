/**
 * OutcomeLearningFact — append-only positive learning-gate facts + eligibility reassessment — real PostgreSQL (throwaway DB only).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/outcome-learning-fact.db.test.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { determineAndCreateLearningCandidate } from "@/services/owner-mode/owner-outcome-verification.service";
import { attestOutcomeFact, currentOutcomeFacts, reassessLearningEligibility } from "@/services/owner-mode/outcome-learning-fact.service";
import { recoverProcessLearningFacts } from "@/services/owner-mode/process-learning-facts.service";

const ws = randomUUID();
const otherWs = randomUUID();
const completer = randomUUID();
const verifier = randomUUID();
let businessId: string;

async function seed() {
  const taskKey = `of_${randomUUID().slice(0, 8)}`;
  const outcomeId = randomUUID();
  const approvalMemoryId = randomUUID();
  await db.ownerApprovalMemory.create({ data: { id: approvalMemoryId, workspaceId: ws, scope: `process_task:${taskKey}`, contentHash: randomUUID(), riskClass: "LOW", approvalStatus: "approved", approvedByUserId: verifier } as any });
  await db.ownerActionOutcome.create({
    data: { id: outcomeId, workspaceId: ws, businessId, taskKey, outcomeStatus: "worked", taskType: "process_execution", verificationStatus: "verified", verificationClassification: "SUCCESS", verifiedByActorId: verifier, verifiedAt: new Date(), actualMetricName: "dso", beforeValue: 60, afterValue: 40 } as any,
  });
  const taskId = randomUUID();
  await db.processExecutionTask.create({
    data: { id: taskId, workspaceId: ws, businessId, taskKey, sourceFamily: "PROCESS_CORRECTION", sourceFindingKey: "k", executionRoute: "CREATE_OWNER_APPROVAL_TASK", actionOwner: "OWNER", approvalLevel: "OWNER_APPROVAL_REQUIRED", status: "OUTCOME_RECORDED", requiredEvidence: [], evidenceRefs: [], completionCriteria: "x", reassessmentTrigger: "x", riskIfIgnored: "x", ownerVisibleSummary: "t", severity: "HIGH", priorityRank: 1, completedByUserId: completer, completedAt: new Date(), outcomeId, outcomeRecordedAt: new Date(), approvalMemoryId, updatedAt: new Date() } as any,
  });
  const candidateId = (await determineAndCreateLearningCandidate(ws, outcomeId, "SUCCESS", verifier))!;
  return { outcomeId, taskId, candidateId };
}
const att = (outcomeId: string, factKey: any, value: string, actor = verifier, extra: Record<string, unknown> = {}) =>
  attestOutcomeFact(ws, actor, outcomeId, { factKey, value, evidenceRef: "doc:invoice-run-2026-11", ...extra } as any);

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] OutcomeLearningFact", () => {
  beforeAll(async () => {
    for (const id of [completer, verifier]) await db.user.upsert({ where: { id }, update: {}, create: { id, email: `of-${id}@test.local`, name: "OF", isActive: true, updatedAt: new Date() } });
    for (const id of [ws, otherWs]) await db.clientAccount.upsert({ where: { id }, update: {}, create: { id, name: `OF ${id}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    businessId = (await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "OF", businessType: "generic_local_service", createdBy: completer } })).id;
  });

  it("independent attestations flip exactly the three facts; owner approval comes only from the review; AI-mutation stays unproven", async () => {
    const { outcomeId, candidateId } = await seed();
    const before = await reassessLearningEligibility(ws, verifier, candidateId);
    expect(before.ok).toBe(false);
    expect((before as any).unprovenFacts).toEqual(expect.arrayContaining(["implementationQuality", "attributionStatus", "profitImpact"]));
    await att(outcomeId, "QUALITY", "HIGH_QUALITY");
    await att(outcomeId, "ATTRIBUTION", "DIRECT");
    await att(outcomeId, "PROFIT_CONFIDENCE", "MEASURED");
    await db.controlledLearningReview.create({ data: { workspaceId: ws, candidateId, reviewerId: verifier, decision: "APPROVED", reviewNotes: "ok", reviewedAt: new Date() } as any });
    const after = await reassessLearningEligibility(ws, verifier, candidateId);
    expect(after.ok).toBe(false);
    expect((after as any).unprovenFacts).toEqual(["aiMutationStatus"]);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "owner.outcome_learning_reassessed", entityId: candidateId } })).toBe(2);
  });

  it("self-attested favourable facts are stored but never reach the gate; adverse ones always do", async () => {
    const { outcomeId, taskId } = await seed();
    const row = await att(outcomeId, "QUALITY", "HIGH_QUALITY", completer);
    expect(row.provenance).toBe("SELF_ATTESTED");
    await att(outcomeId, "ATTRIBUTION", "CONFLICTED", completer);
    const facts = await recoverProcessLearningFacts(ws, { id: taskId, requiredEvidence: [], outcomeId }, { externalEventFlag: false });
    expect(facts.implementationQuality).toBeNull();
    expect(facts.attributionStatus).toBe("CONFLICTED");
  });

  it("append-only: UPDATE/DELETE blocked; correction supersedes the head; stale head and duplicate root conflict", async () => {
    const { outcomeId } = await seed();
    const first = await att(outcomeId, "QUALITY", "ACCEPTABLE");
    await expect(db.$executeRawUnsafe(`UPDATE outcome_learning_facts SET value='POOR' WHERE id='${first.id}'::uuid`)).rejects.toThrow(/append-only/);
    await expect(db.$executeRawUnsafe(`DELETE FROM outcome_learning_facts WHERE id='${first.id}'::uuid`)).rejects.toThrow(/append-only/);
    await expect(att(outcomeId, "QUALITY", "POOR")).rejects.toThrow(/head changed/);
    const second = await att(outcomeId, "QUALITY", "POOR", verifier, { supersedesId: first.id });
    const heads = await currentOutcomeFacts(ws, outcomeId);
    expect(heads.map((h) => h.id)).toEqual([second.id]);
    expect(await db.outcomeLearningFact.count({ where: { workspaceId: ws, outcomeId } })).toBe(2);
    await expect(att(outcomeId, "QUALITY", "WEAK", verifier, { supersedesId: first.id })).rejects.toThrow(/head changed/);
  });

  it("tenant isolation and validation: other workspace cannot attest or read; invalid value/blank evidence rejected", async () => {
    const { outcomeId } = await seed();
    await att(outcomeId, "QUALITY", "ACCEPTABLE");
    await expect(attestOutcomeFact(otherWs, verifier, outcomeId, { factKey: "QUALITY", value: "ACCEPTABLE", evidenceRef: "x" } as any)).rejects.toThrow(/not found/i);
    expect(await currentOutcomeFacts(otherWs, outcomeId)).toEqual([]);
    const { attestOutcomeFactSchema } = await import("@/services/owner-mode/outcome-learning-fact.service");
    expect(attestOutcomeFactSchema.safeParse({ factKey: "QUALITY", value: "DIRECT", evidenceRef: "x" }).success).toBe(false);
    expect(attestOutcomeFactSchema.safeParse({ factKey: "QUALITY", value: "POOR", evidenceRef: "  " }).success).toBe(false);
  });
});
