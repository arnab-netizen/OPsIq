/**
 * Verified-outcome side effects are durably recoverable; outcome participants include workers/recorders — real PostgreSQL (throwaway DB only).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/outcome-side-effect-recovery.db.test.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { findOutcomesMissingReassessment, recoverVerifiedOutcomeSideEffects } from "@/services/owner-mode/owner-outcome-verification.service";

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
      verifiedByActorId: o.verifiedBy === undefined ? verifier : o.verifiedBy, verifiedAt: new Date(Date.now() - 3600_000),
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

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] verified-outcome side-effect recovery", () => {
  beforeAll(async () => {
    for (const id of [completer, verifier]) {
      await db.user.upsert({ where: { id }, update: {}, create: { id, email: `sr-${id}@test.local`, name: "SR", isActive: true, updatedAt: new Date() } });
    }
    for (const id of [ws, otherWs]) {
      await db.clientAccount.upsert({ where: { id }, update: {}, create: { id, name: `SR ${id}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    }
    businessId = (await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "SR", businessType: "generic_local_service", createdBy: completer } })).id;
  });

  it("finds a verified outcome with no reassessment and recovers it idempotently", async () => {
    const { outcomeId } = await seed({ approval: "none" });
    const gaps = await findOutcomesMissingReassessment(ws, 50);
    expect(JSON.stringify(gaps)).toContain(outcomeId);
    const first = await recoverVerifiedOutcomeSideEffects(ws, verifier);
    expect(first.errors).toEqual([]);
    expect(first.recovered).toBeGreaterThanOrEqual(1);
    const ev = await db.ownerReassessmentEvent.findMany({ where: { workspaceId: ws, outcomeId, trigger: "verified_outcome" } });
    expect(ev.length).toBe(1);
    await recoverVerifiedOutcomeSideEffects(ws, verifier);
    const again = await db.ownerReassessmentEvent.findMany({ where: { workspaceId: ws, outcomeId, trigger: "verified_outcome" } });
    expect(again.length).toBe(1);
    expect(JSON.stringify(await findOutcomesMissingReassessment(ws, 50))).not.toContain(outcomeId);
  });
});
