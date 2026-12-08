/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows are untyped */
/**
 * Approved governed learning is CONSUMED by a subsequent Finance diagnosis, and unapproved learning is not.
 * Real services only: independent verifications → outcome signals + learning candidates (bridge) → human promotion
 * (canonical path) → the next diagnosis's action confidence for that finding changes by the governed modifier.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-decision/learning-consumption.finance.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { recordFinanceVerification } from "@/services/owner-finance/verification.service";
import { promoteLearningCandidate } from "@/services/controlled-learning-candidate.service";
import { createReview } from "@/services/controlled-learning-review.service";
import { reconcileCandidateEligibility } from "@/services/owner-mode/outcome-learning-fact.service";
import { MIN_SAMPLE } from "@/domain/owner-finance/outcome-signals";

const DAY = 86_400_000; const iso = (d: Date) => d.toISOString().slice(0, 10);

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] governed learning consumed by the next Finance diagnosis", () => {
  const ws = randomUUID(); const biz = randomUUID(); const owner = randomUUID(); const staff = randomUUID(); const verifier = randomUUID();
  beforeAll(async () => {
    await db.workspace.create({ data: { id: ws, name: "lc", slug: `lc-${ws.slice(0, 8)}` } });
    await db.clientAccount.create({ data: { id: ws, name: "lc", updatedAt: new Date() } });
    for (const u of [owner, staff, verifier]) {
      await db.user.create({ data: { id: u, email: `${u}@example.com`, isActive: true, updatedAt: new Date() } });
      await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: "admin", isActive: true } });
      await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: ws, isActive: true } });
    }
    await db.ownerBusiness.create({ data: { id: biz, workspaceId: ws, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
  });
  afterAll(async () => {
    await db.ownerFinanceOutcomeSignal.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.controlledLearningReview.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.controlledLearningCandidateAuditEntry.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.controlledLearningCandidate.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    for (const m of ["ownerFinanceVerification", "ownerFinanceAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerBusiness", "auditEvent"]) await (db as any)[m].deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.userRoleAssignment.deleteMany({ where: { scopeId: ws } });
    await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
    await db.clientAccount.deleteMany({ where: { id: ws } });
    await db.workspace.deleteMany({ where: { id: ws } });
    await db.user.deleteMany({ where: { id: { in: [owner, staff, verifier] } } });
  });

  let snapshotId = "";
  /** The SAME evidence every time, so any difference between diagnoses comes from governed learning alone. */
  async function diagnose() {
    if (!snapshotId) {
      const end = new Date(Date.now() - 40 * DAY); const p = { periodStart: iso(new Date(end.getTime() - 20 * DAY)), periodEnd: iso(end), currency: "INR" };
      await createCashflowSnapshot(biz, { ...p, bankBalance: 0 } as any, owner, ws);
      snapshotId = (await createFinancialSnapshot(biz, { ...p, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as any, owner, ws)).id;
    }
    return runFinanceDiagnosis(biz, snapshotId, owner, ws);
  }

  it("the next diagnosis moves only after human approval of enough independently verified outcomes", async () => {
    const c1 = await diagnose();
    const actions = await db.ownerFinanceAction.findMany({ where: { cycleId: c1.id }, include: { finding: true } });
    const target = actions.find((a: any) => a.finding && a.finding.severity !== "critical");
    expect(target).toBeTruthy();
    const code = target!.findingCode; const baseline = target!.confidence;

    // MIN_SAMPLE independently verified, successful outcomes for this finding (each completed by staff, verified by someone else)
    const candidateIds: string[] = [];
    for (let i = 0; i < MIN_SAMPLE; i++) {
      const id = randomUUID();
      await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId: biz, cycleId: c1.id, findingId: target!.findingId, recommendationCode: target!.recommendationCode, findingCode: code, title: `t${i}`, description: "d", ownerRole: "owner", status: "completed", completedAt: new Date(), completedByActorId: staff, completionNotes: "done", completionEvidence: ["e"], priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date() } });
      const { verification } = await recordFinanceVerification(id, { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15, evidence: ["bank statement"] } as any, verifier, ws);
      const sig = await db.ownerFinanceOutcomeSignal.findFirst({ where: { workspaceId: ws, verificationId: verification.id } });
      expect(sig).toMatchObject({ findingCode: code, reachedTarget: true });
      candidateIds.push(sig!.learningCandidateId!);
    }

    // Admitted but unapproved: the next diagnosis does not consume them
    const c2 = await diagnose();
    const before = await db.ownerFinanceAction.findFirst({ where: { cycleId: c2.id, findingCode: code } });
    expect(before!.confidence).toBeCloseTo(baseline, 6);

    const review = (id: string, reviewerId: string, decision: "APPROVED" | "REJECTED" | "DEFERRED") =>
      createReview(db as any, { workspaceId: ws, candidateId: id, reviewerId, decision, reviewNotes: "n", reviewedAt: new Date() } as any);
    const status = async (id: string) => (await db.controlledLearningCandidate.findFirst({ where: { id } }))!.eligibilityStatus;
    const promote = (id: string) => promoteLearningCandidate(db as any, ws, id, { approvedBy: owner, approvedAt: new Date().toISOString(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE" } as any);
    const first = candidateIds[0];

    // Gates stay intact: approval by the person who completed the action, or who recorded the verification, does not make it eligible
    for (const who of [staff, verifier]) {
      await review(first, who, "APPROVED");
      expect((await reconcileCandidateEligibility(ws, owner, first)).changed).toBe(false);
      expect((await promote(first)).promoted).toBe(false);
    }
    // A rejection or deferral is never eligibility
    for (const d of ["REJECTED", "DEFERRED"] as const) {
      await review(first, owner, d);
      expect((await reconcileCandidateEligibility(ws, owner, first)).changed).toBe(false);
      expect((await promote(first)).promoted).toBe(false);
    }
    // Another tenant cannot move this candidate
    await expect(reconcileCandidateEligibility(randomUUID(), owner, first)).rejects.toThrow();

    // An outcome whose independence cannot be established (unknown completer) is not eligible even with owner approval
    const uid = randomUUID();
    await db.ownerFinanceAction.create({ data: { id: uid, workspaceId: ws, businessId: biz, cycleId: c1.id, findingId: target!.findingId, recommendationCode: target!.recommendationCode, findingCode: code, title: "u", description: "d", ownerRole: "owner", status: "completed", completedAt: new Date(), completionNotes: "done", completionEvidence: ["e"], priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date() } });
    const uv = (await recordFinanceVerification(uid, { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15, evidence: ["bank statement"] } as any, verifier, ws)).verification;
    const unknownCand = (await db.ownerFinanceOutcomeSignal.findFirst({ where: { workspaceId: ws, verificationId: uv.id } }))!.learningCandidateId!;
    await review(unknownCand, owner, "APPROVED");
    expect((await reconcileCandidateEligibility(ws, owner, unknownCand)).changed).toBe(false);
    expect((await promote(unknownCand)).promoted).toBe(false);

    // Proper approval by an independent owner, through the actual review -> reconcile -> promotion path
    for (const id of candidateIds) {
      await review(id, owner, "APPROVED");
      expect(await reconcileCandidateEligibility(ws, owner, id)).toMatchObject({ to: "LEARNING_ELIGIBLE_HUMAN_REVIEWED" });
    }
    // Below the sample requirement: promoted outcomes do not yet move the recommendation
    for (const id of candidateIds.slice(0, MIN_SAMPLE - 1)) expect((await promote(id)).promoted).toBe(true);
    const cBelow = await diagnose();
    expect((await db.ownerFinanceAction.findFirst({ where: { cycleId: cBelow.id, findingCode: code } }))!.confidence).toBeCloseTo(baseline, 6);
    expect((await promote(candidateIds[MIN_SAMPLE - 1])).promoted).toBe(true);
    expect(await status(candidateIds[0])).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");

    // Consumed: the same finding's confidence now carries the governed modifier
    const c3 = await diagnose();
    const after = await db.ownerFinanceAction.findFirst({ where: { cycleId: c3.id, findingCode: code } });
    expect(after!.confidence).toBeGreaterThan(baseline);
  }, 120_000);
});
