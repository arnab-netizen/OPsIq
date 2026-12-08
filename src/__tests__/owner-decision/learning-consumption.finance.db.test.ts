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
import { recordOwnerDecision } from "@/services/owner-outcome/owner-decision.service";
import { admitCandidate } from "@/services/controlled-learning-admission.service";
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
    await db.controlledLearningAdmission.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.ownerDecisionRecord.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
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

  it("the next diagnosis moves only after review, admission (observation window) and promotion of enough independently verified outcomes", async () => {
    const c1 = await diagnose();
    const actions = await db.ownerFinanceAction.findMany({ where: { cycleId: c1.id }, include: { finding: true } });
    const target = actions.find((a: any) => a.finding && a.finding.severity !== "critical");
    expect(target).toBeTruthy();
    const code = target!.findingCode; const baseline = target!.confidence;

    // One governed outcome: an action the owner ACCEPTED (persisted decision with an observation window), completed by staff
    // `daysAgo` days ago, then verified by someone else. opts shape the persisted evidence the classifier reads.
    async function outcome(o: { decide?: boolean; windowDays?: number; disputed?: boolean; daysAgo?: number } = {}) {
      const id = randomUUID();
      await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId: biz, cycleId: c1.id, findingId: target!.findingId, recommendationCode: target!.recommendationCode, findingCode: code, title: "t", description: "d", ownerRole: "owner", status: "assigned", priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date() } });
      if (o.decide !== false) await recordOwnerDecision(ws, owner, biz, { candidateId: `domain_action:finance:${id}`, state: "ACCEPTED", contract: { observationWindowDays: o.windowDays ?? 14, targetDirection: "up" } } as any);
      await db.ownerFinanceAction.update({ where: { id }, data: { status: "completed", completedAt: new Date(Date.now() - (o.daysAgo ?? 20) * DAY), completedByActorId: staff, completionNotes: "done", completionEvidence: ["e"] } });
      const { verification } = await recordFinanceVerification(id, { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15, evidence: ["bank statement"], disputed: o.disputed } as any, verifier, ws);
      const sig = await db.ownerFinanceOutcomeSignal.findFirst({ where: { workspaceId: ws, verificationId: verification.id } });
      expect(sig).toMatchObject({ findingCode: code });
      return sig!.learningCandidateId!;
    }
    const review = (id: string, reviewerId: string, decision: "APPROVED" | "REJECTED" | "DEFERRED") =>
      createReview(db as any, { workspaceId: ws, candidateId: id, reviewerId, decision, reviewNotes: "n", reviewedAt: new Date() } as any);
    const promote = (id: string) => promoteLearningCandidate(db as any, ws, id, { approvedBy: owner, approvedAt: new Date().toISOString(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE" } as any);
    const admit = (id: string, at: Date) => admitCandidate(db as any, { workspaceId: ws, candidateId: id, admittedBy: owner, admittedAt: at, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" });
    const confidenceNow = async () => { const c = await diagnose(); return (await db.ownerFinanceAction.findFirst({ where: { cycleId: c.id, findingCode: code } }))!.confidence; };

    const good: string[] = [];
    for (let i = 0; i < MIN_SAMPLE; i++) good.push(await outcome());

    // Unapproved outcomes do not move the diagnosis
    expect(await confidenceNow()).toBeCloseTo(baseline, 6);

    // Evidence the classifier must not read favourably, even with owner approval: no owner decision on record (legacy),
    // a disputed verification (conflicting evidence), an observation window that has not elapsed
    for (const bad of [await outcome({ decide: false }), await outcome({ disputed: true }), await outcome({ windowDays: 90 })]) {
      await review(bad, owner, "APPROVED");
      expect((await reconcileCandidateEligibility(ws, owner, bad)).changed).toBe(false);
      expect((await promote(bad)).promoted).toBe(false);
    }

    // Reviewer separation, rejected/deferred reviews and tenant isolation
    const first = good[0];
    for (const who of [staff, verifier]) {
      await review(first, who, "APPROVED");
      expect((await reconcileCandidateEligibility(ws, owner, first)).changed).toBe(false);
      expect((await promote(first)).promoted).toBe(false);
    }
    for (const d of ["REJECTED", "DEFERRED"] as const) {
      await review(first, owner, d);
      expect((await reconcileCandidateEligibility(ws, owner, first)).changed).toBe(false);
      expect((await promote(first)).promoted).toBe(false);
    }
    await expect(reconcileCandidateEligibility(randomUUID(), owner, first)).rejects.toThrow();

    // An outcome whose independence cannot be established (unknown completer) is not eligible even with owner approval
    const uid = randomUUID();
    await db.ownerFinanceAction.create({ data: { id: uid, workspaceId: ws, businessId: biz, cycleId: c1.id, findingId: target!.findingId, recommendationCode: target!.recommendationCode, findingCode: code, title: "u", description: "d", ownerRole: "owner", status: "completed", completedAt: new Date(Date.now() - 20 * DAY), completionNotes: "done", completionEvidence: ["e"], priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date() } });
    const uv = (await recordFinanceVerification(uid, { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15, evidence: ["bank statement"] } as any, verifier, ws)).verification;
    const unknownCand = (await db.ownerFinanceOutcomeSignal.findFirst({ where: { workspaceId: ws, verificationId: uv.id } }))!.learningCandidateId!;
    await review(unknownCand, owner, "APPROVED");
    expect((await reconcileCandidateEligibility(ws, owner, unknownCand)).changed).toBe(false);
    expect((await promote(unknownCand)).promoted).toBe(false);

    // Proper approval -> eligible. A review rejected AFTER eligibility was stored blocks promotion at runtime (stale status is revalidated)
    for (const id of good) {
      await review(id, owner, "APPROVED");
      expect(await reconcileCandidateEligibility(ws, owner, id)).toMatchObject({ to: "LEARNING_ELIGIBLE_HUMAN_REVIEWED" });
    }
    await review(first, owner, "REJECTED");
    expect((await promote(first)).promoted).toBe(false);
    expect((await db.controlledLearningCandidate.findFirst({ where: { id: first } }))!.promotionLocked).toBe(false);
    await review(first, owner, "APPROVED");

    // Concurrent promotion: exactly one wins, one PROMOTED audit entry
    const races = await Promise.all([promote(first), promote(first)]);
    expect(races.filter((r) => r.promoted)).toHaveLength(1);
    expect(await db.controlledLearningCandidateAuditEntry.count({ where: { workspaceId: ws, candidateId: first, action: "PROMOTED" } })).toBe(1);
    for (const id of good.slice(1)) expect((await promote(id)).promoted).toBe(true);

    // Review withdrawal racing promotion: ordered by the candidate row lock, never a promotion on a withdrawn review, and the
    // lock and its PROMOTED audit entry are one atomic outcome (a promotion that did not commit leaves neither).
    for (let i = 0; i < 4; i++) {
      const id = await outcome();
      await review(id, owner, "APPROVED");
      await reconcileCandidateEligibility(ws, owner, id);
      const [pr] = await Promise.all([promote(id), review(id, owner, "REJECTED")]);
      const row = (await db.controlledLearningCandidate.findFirst({ where: { id } }))!;
      const audits = await db.controlledLearningCandidateAuditEntry.count({ where: { workspaceId: ws, candidateId: id, action: "PROMOTED" } });
      expect(row.promotionLocked).toBe(pr.promoted);
      expect(audits).toBe(pr.promoted ? 1 : 0);
      if (pr.promoted) { // promotion won the lock: the rejection is ordered after it
        const rev = await db.controlledLearningReview.findMany({ where: { candidateId: id }, orderBy: { createdAt: "asc" } });
        expect(rev.map((r: any) => r.decision)).toEqual(["APPROVED", "REJECTED"]);
      } else {
        expect(pr.violations.join()).toMatch(/no longer APPROVED|not eligible|does not allow/i);
      }
    }

    // Independent-review identity is re-verified under the promotion lock: a conflicted APPROVED review (the action completer) that lands
    // after the pre-lock reconcile but before the lock must block promotion (deterministic: the test holds the row lock while it inserts).
    {
      const id = await outcome();
      await review(id, owner, "APPROVED");
      await reconcileCandidateEligibility(ws, owner, id);
      // The shared pool has max 1 connection, so the lock is held on a separate connection (a second app instance).
      const { Client } = await import("pg");
      const holder = new Client({ connectionString: process.env.DATABASE_URL }); await holder.connect();
      let pending: ReturnType<typeof promote> | undefined;
      try {
        await holder.query("BEGIN");
        await holder.query(`SELECT id FROM controlled_learning_candidates WHERE id = $1 FOR UPDATE`, [id]);
        pending = promote(id); // reconcile (sees only the owner's approval), then blocks on the row lock
        await new Promise((r) => setTimeout(r, 2500));
        await holder.query(`INSERT INTO controlled_learning_reviews (id, "workspaceId", "candidateId", "reviewerId", decision, "reviewNotes", "reviewedAt", "updatedAt") VALUES ($1,$2,$3,$4,'APPROVED','conflicted',now() + interval '5 seconds',now())`, [randomUUID(), ws, id, staff]);
        await holder.query("COMMIT");
      } finally { await holder.end(); }
      const conflicted = await pending!;
      expect(conflicted.promoted).toBe(false);
      expect(conflicted.violations.join()).toMatch(/separation|not independent|no longer/i);
      expect((await db.controlledLearningCandidate.findFirst({ where: { id } }))!.promotionLocked).toBe(false);
    }

    // Promoted but NOT admitted: the observation-window gate is not passed, so nothing is consumed
    expect(await confidenceNow()).toBeCloseTo(baseline, 6);

    // Admission enforces the 30-day window from the recorded outcome: refused now, accepted once it has elapsed
    expect((await admit(good[0], new Date())).admitted).toBe(false);
    const elapsed = new Date(Date.now() + 31 * DAY);
    for (const id of good.slice(0, MIN_SAMPLE - 1)) expect((await admit(id, elapsed)).admitted).toBe(true);
    expect(await confidenceNow()).toBeCloseTo(baseline, 6); // below the minimum sample

    expect((await admit(good[MIN_SAMPLE - 1], elapsed)).admitted).toBe(true);
    expect(await confidenceNow()).toBeGreaterThan(baseline); // consumed
  }, 180_000);
});
