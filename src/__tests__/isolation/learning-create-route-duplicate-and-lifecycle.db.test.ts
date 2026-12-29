/**
 * Create-route corrective evidence (#768 review), through the REAL route handlers and services on a disposable loopback database:
 *  1. terminal classifications are never downgraded by missing server verification;
 *  2. duplicate recovery is business-scoped and discloses nothing across businesses; an API submission can never occupy the identity
 *     of a server-bridge candidate, and the bridges relink only candidates they created;
 *  3. a legitimate server-verified API candidate completes the independent human-review lifecycle to eligibility and promotion through
 *     governed, server-recorded facts - never through a request assertion.
 * Engineering evidence only: not hosted, not production.
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/learning-create-route-duplicate-and-lifecycle.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, addMember, type Fixture, type Identity } from "./two-workspace-fixture";
import { classifyLearningCandidate, ELIGIBILITY_IS_TERMINAL, type ControlledLearningEligibilityStatus } from "@/domain/owner-mode/controlled-learning";
import { determineAndCreateLearningCandidate } from "@/services/owner-mode/owner-outcome-verification.service";
import { bridgeVerificationToLearning } from "@/services/owner-finance/learning-bridge.service";

const CANDS = "@/app/api/owner/learning-candidates/route";
const PROMOTE = "@/app/api/owner/learning-candidates/[candidateId]/promote/route";
const REASSESS = "@/app/api/owner/learning-candidates/[candidateId]/reassess/route";
const REVIEWS = "@/app/api/owner/learning-reviews/route";
const ADM = "@/app/api/owner/learning-admissions/route";
const UNVERIFIED = "LEARNING_INELIGIBLE_UNVERIFIED";
const HUMAN = "LEARNING_ELIGIBLE_HUMAN_REVIEWED";
const DAY = 86_400_000;

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] create route: terminal preservation, business-scoped duplicates, bridge identity, review lifecycle", () => {
  let f: Fixture; let madeAccount = false; let scopedA: Identity; let reviewer: Identity;
  const created: string[] = []; const outcomes: string[] = []; const tasks: string[] = []; const approvals: string[] = [];
  const fin = { signals: [] as string[], verifs: [] as string[], actions: [] as string[], cycles: [] as string[], snaps: [] as string[] };

  function body(over: { business?: string; rec?: Record<string, unknown>; input?: Record<string, unknown> } = {}) {
    return {
      businessId: over.business ?? f.bizA, evidenceSummary: `dup-lifecycle ${f.tag}`,
      classificationInput: {
        sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", publicSourceFullTextVerified: false,
        originatingWorkspaceId: f.w1, involvesSafetyRelatedFailure: false, hasConflictingEvidence: false,
        candidateRecord: {
          ownerDecisionId: randomUUID(), ownerDecisionVerdict: "approved", ownerDecisionWorkspaceId: f.w1,
          actionId: randomUUID(), actionWasTaken: true, actionWorkspaceId: f.w1,
          outcomeId: randomUUID(), outcomeWindowElapsed: true, outcomeWorkspaceId: f.w1,
          humanApprovedBy: "asserted", humanApprovedAt: new Date().toISOString(), humanReviewWorkspaceId: f.w1, ...over.rec,
        },
        ...over.input,
      },
    };
  }
  const post = (as: Identity | null, b: unknown) => callRoute(CANDS, "POST", as, { path: "/api/owner/learning-candidates", body: b });
  const track = (r: { json: Record<string, unknown> | null }) => { if (r.json?.candidateId) created.push(String(r.json.candidateId)); return r; };
  const row = (id: string) => db.controlledLearningCandidate.findUnique({ where: { id }, select: { eligibilityStatus: true, rejectionReasons: true, businessId: true, metadata: true, promotionLocked: true, auditFingerprint: true } });

  async function seedChain(over: { outcomeVerified?: boolean; businessId?: string } = {}) {
    const verifiedAt = new Date(Date.now() - 40 * DAY); const taskKey = `dl_${randomUUID().slice(0, 8)}`; const taskId = randomUUID(); const outcomeId = randomUUID();
    const approval = await db.ownerApprovalMemory.create({ data: { workspaceId: f.w1, scope: `dl-${randomUUID()}`, contentHash: randomUUID(), riskClass: "LOW", approvalStatus: "approved", approvedByUserId: f.owner1.userId } as never });
    approvals.push(approval.id);
    await db.ownerActionOutcome.create({ data: { id: outcomeId, workspaceId: f.w1, businessId: over.businessId ?? f.bizA, outcomeStatus: "worked", taskKey, taskType: "process_execution",
      verificationStatus: "verified", verificationClassification: "SUCCESS", verifiedAt: over.outcomeVerified === false ? null : verifiedAt, verifiedByActorId: f.owner1.userId } as never });
    outcomes.push(outcomeId);
    await db.processExecutionTask.create({ data: { id: taskId, workspaceId: f.w1, businessId: over.businessId ?? f.bizA, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "gap",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "COMPLETED", requiredEvidence: ["a"], evidenceRefs: [],
      completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Fix it", severity: "MEDIUM", priorityRank: 2, costEstimate: 100,
      completedAt: new Date(Date.now() - 41 * DAY), completedByUserId: f.owner1.userId, outcomeId, approvalMemoryId: approval.id, updatedAt: new Date() } as never });
    tasks.push(taskId);
    return { decisionId: approval.id, actionId: taskId, outcomeId, taskKey };
  }
  const chainRec = (c: { decisionId: string; actionId: string; outcomeId: string }) => ({ ownerDecisionId: c.decisionId, actionId: c.actionId, outcomeId: c.outcomeId });

  beforeAll(async () => {
    f = await buildFixture();
    if (!(await db.clientAccount.findFirst({ where: { id: f.w1 }, select: { id: true } }))) {
      await db.clientAccount.create({ data: { id: f.w1, name: `DupLifecycle ${f.tag}`, updatedAt: new Date() } as never }); madeAccount = true;
    }
    scopedA = await addMember(f, "dlA", { workspaceId: f.w1, role: "approver", grant: "admin_or_portfolio_manager" });
    reviewer = await addMember(f, "dlR", { workspaceId: f.w1, role: "approver", grant: "admin_or_portfolio_manager" });
    for (const u of [scopedA, reviewer]) await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: u.userId, businessId: f.bizA } as never });
  }, 180_000);
  afterAll(async () => {
    if (!f) return;
    const w = { workspaceId: f.w1 };
    await db.controlledLearningReview.deleteMany({ where: w }); await db.controlledLearningCandidateAuditEntry.deleteMany({ where: w });
    await db.ownerFinanceOutcomeSignal.deleteMany({ where: { id: { in: fin.signals } } });
    await db.controlledLearningCandidate.deleteMany({ where: { workspaceId: f.w1, OR: [{ id: { in: created } }, { sourceOutcomeId: { in: [...outcomes, ...fin.verifs] } }] } });
    await db.ownerFinanceVerification.deleteMany({ where: { id: { in: fin.verifs } } }); await db.ownerFinanceAction.deleteMany({ where: { id: { in: fin.actions } } });
    await db.ownerFinanceCycle.deleteMany({ where: { id: { in: fin.cycles } } }); await db.ownerFinancialSnapshot.deleteMany({ where: { id: { in: fin.snaps } } });
    await db.processExecutionTask.deleteMany({ where: { id: { in: tasks } } }); await db.ownerActionOutcome.deleteMany({ where: { id: { in: outcomes } } });
    await db.ownerApprovalMemory.deleteMany({ where: { id: { in: approvals } } });
    await db.membershipBusinessScope.deleteMany({ where: { userId: { in: [scopedA.userId, reviewer.userId] } } });
    if (madeAccount) await db.clientAccount.deleteMany({ where: { id: f.w1 } });
    await f.cleanup();
  }, 180_000);

  // ── 1. Terminal preservation ────────────────────────────────────────────────────────────────────────────────────────────────────────
  const terminalCases: Array<[string, Record<string, unknown>]> = [
    ["AI-generated evidence", { evidenceOrigin: "ai_generated" }],
    ["synthetic benchmark evidence", { evidenceOrigin: "synthetic_benchmark" }],
    ["safety-related failure", { involvesSafetyRelatedFailure: true }],
    ["cross-tenant origin", { originatingWorkspaceId: randomUUID() }],
  ];
  for (const [label, input] of terminalCases) {
    it(`terminal classification is preserved when references are unverified: ${label}`, async () => {
      const b = body({ input }); const rec = b.classificationInput.candidateRecord;
      // What the classifier says on its own for the same submission with the server's (unestablished) facts and no human approval.
      const expected = classifyLearningCandidate({ workspaceId: f.w1, ...b.classificationInput, candidateRecord: { ...rec, ownerDecisionVerdict: "deferred", actionWasTaken: false, outcomeWindowElapsed: false, humanApprovedBy: null, humanApprovedAt: null } } as never);
      expect(ELIGIBILITY_IS_TERMINAL[expected.status as ControlledLearningEligibilityStatus]).toBe(true);
      const r = track(await post(f.owner1, b)); expect(r.status).toBe(201);
      const id = String(r.json?.candidateId); const stored = (await row(id))!;
      expect(stored.eligibilityStatus).toBe(expected.status);
      const reasons = JSON.parse(stored.rejectionReasons) as string[];
      for (const reason of expected.rejectionReasons) expect(reasons).toContain(reason);
      // No prohibited downstream transition: not promotable, not admissible, not re-assessable into eligibility.
      expect((await callRoute(PROMOTE, "POST", f.owner1, { path: "/x", body: { sourceLabel: "HUMAN_VERIFIED_CANDIDATE" }, params: { candidateId: id } })).status).toBe(422);
      expect((await callRoute(ADM, "POST", f.owner1, { path: "/x", body: { candidateId: id, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" } })).status).toBe(422);
      await callRoute(REASSESS, "POST", f.owner1, { path: "/x", params: { candidateId: id } });
      expect((await row(id))!.eligibilityStatus).toBe(expected.status);
    });
  }

  // ── 2. Duplicate recovery and business isolation ────────────────────────────────────────────────────────────────────────────────────
  it("a restricted actor submitting an identical tuple for ITS OWN business never receives another business's candidate", async () => {
    const tuple = { ownerDecisionId: randomUUID(), actionId: randomUUID(), outcomeId: randomUUID() };
    const other = track(await post(f.owner1, body({ business: f.bizB, rec: tuple }))); expect(other.status).toBe(201);
    const foreignId = String(other.json?.candidateId);
    expect((await post(scopedA, body({ business: f.bizB, rec: tuple }))).status).toBe(404);          // control: no access to business B
    const mine = track(await post(scopedA, body({ business: f.bizA, rec: tuple })));
    expect(JSON.stringify(mine.json)).not.toContain(foreignId);                                          // never discloses the other business's candidate
    expect(mine.status).toBe(201); expect(String(mine.json?.candidateId)).not.toBe(foreignId);
    expect((await row(String(mine.json?.candidateId)))!.businessId).toBe(f.bizA);
    expect((await row(foreignId))!.businessId).toBe(f.bizB);                                             // nothing misattributed
  });

  it("an actor with access to both businesses gets no cross-business duplicate: each business has its own candidate", async () => {
    const tuple = { ownerDecisionId: randomUUID(), actionId: randomUUID(), outcomeId: randomUUID() };
    const a = track(await post(f.owner1, body({ business: f.bizA, rec: tuple }))); const bb = track(await post(f.owner1, body({ business: f.bizB, rec: tuple })));
    expect(a.status).toBe(201); expect(bb.status).toBe(201);
    expect(a.json?.candidateId).not.toBe(bb.json?.candidateId);
    expect((await row(String(bb.json?.candidateId)))!.businessId).toBe(f.bizB);
  });

  it("an authorised duplicate returns HTTP 200, duplicate:true, the identical id, and exactly one candidate with one creation audit entry", async () => {
    const tuple = { ownerDecisionId: randomUUID(), actionId: randomUUID(), outcomeId: randomUUID() };
    const first = track(await post(scopedA, body({ rec: tuple }))); const second = track(await post(scopedA, body({ rec: tuple })));
    expect(first.status).toBe(201); expect(second.status).toBe(200); expect(second.json?.duplicate).toBe(true);
    expect(second.json?.candidateId).toBe(first.json?.candidateId);
    expect(await db.controlledLearningCandidate.count({ where: { workspaceId: f.w1, sourceOwnerDecisionId: tuple.ownerDecisionId } })).toBe(1);
    expect(await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: String(first.json?.candidateId), action: { in: ["SUBMITTED", "REJECTED"] } } })).toBe(1);
  });

  it("concurrent identical submissions converge on one candidate and one creation audit entry (no server error)", async () => {
    const tuple = { ownerDecisionId: randomUUID(), actionId: randomUUID(), outcomeId: randomUUID() };
    const rs = (await Promise.all([post(f.owner1, body({ rec: tuple })), post(f.owner1, body({ rec: tuple })), post(f.owner1, body({ rec: tuple }))])).map(track);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(rs.map((r) => r.json?.candidateId)).size).toBe(1);
    expect(await db.controlledLearningCandidate.count({ where: { workspaceId: f.w1, sourceOwnerDecisionId: tuple.ownerDecisionId } })).toBe(1);
    expect(await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: String(rs[0].json?.candidateId), action: { in: ["SUBMITTED", "REJECTED"] } } })).toBe(1);
  });

  it("an unverified API submission cannot occupy the identity of a process-execution bridge candidate (reservation obstruction)", async () => {
    const c = await seedChain({ outcomeVerified: false });                                              // the outcome is not verified yet
    const api = track(await post(f.owner1, body({ rec: chainRec(c) }))); expect(api.status).toBe(201);
    await db.ownerActionOutcome.update({ where: { id: c.outcomeId }, data: { verifiedAt: new Date(Date.now() - 40 * DAY) } });
    const bridgeId = await determineAndCreateLearningCandidate(f.w1, c.outcomeId, "SUCCESS", f.owner1.userId);
    expect(bridgeId).toBeTruthy(); expect(bridgeId).not.toBe(api.json?.candidateId);
    expect(JSON.parse((await row(String(bridgeId)))!.metadata).domain).toBe("process_execution");        // the bridge's own governed candidate
    expect((await db.ownerActionOutcome.findUnique({ where: { id: c.outcomeId }, select: { learningCandidateId: true } }))?.learningCandidateId).toBe(bridgeId);
  });

  it("an unverified API submission cannot be relinked by the finance bridge in place of its own candidate", async () => {
    const snapshotId = randomUUID(); const cycleId = randomUUID(); const actionId = randomUUID(); const verificationId = randomUUID();
    await db.ownerFinancialSnapshot.create({ data: { id: snapshotId, workspaceId: f.w1, businessId: f.bizA, periodStart: new Date("2026-01-01"), periodEnd: new Date("2026-01-31"), currency: "INR", dataConfidenceScore: 80, missingCriticalData: [], updatedAt: new Date() } as never }); fin.snaps.push(snapshotId);
    await db.ownerFinanceCycle.create({ data: { id: cycleId, workspaceId: f.w1, businessId: f.bizA, snapshotId, sequenceNumber: 1, status: "open", overallHealthScore: 70, survivalRiskScore: 20, growthOpportunityScore: 30, dataConfidenceScore: 80, survivalState: "SAFE", generatedAt: new Date(), updatedAt: new Date() } as never }); fin.cycles.push(cycleId);
    await db.ownerFinanceAction.create({ data: { id: actionId, workspaceId: f.w1, businessId: f.bizA, cycleId, recommendationCode: "FINREC_CASH", findingCode: "FIN_CASH_GAP", title: "t", description: "d", ownerRole: "owner", status: "completed", completedAt: new Date(Date.now() - 41 * DAY), priorityScore: 50, effortScore: 30, expectedImpactScore: 50, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "before/after", expectedTimeframeDays: 30, updatedAt: new Date() } as never }); fin.actions.push(actionId);
    await db.ownerFinanceVerification.create({ data: { id: verificationId, workspaceId: f.w1, businessId: f.bizA, actionId, verificationMetric: "cashReserve", beforeValue: 60, afterValue: 80, targetDirection: "up", targetValue: 70, status: "verified_improved", verifiedAt: new Date(), confidence: 0.8, evidence: [], updatedAt: new Date() } as never }); fin.verifs.push(verificationId);
    const api = track(await post(f.owner1, body({ rec: { ownerDecisionId: cycleId, actionId, outcomeId: verificationId } }))); expect(api.status).toBe(201);
    const res = await bridgeVerificationToLearning(verificationId, f.w1, f.owner1.userId);
    if (res.signalId) fin.signals.push(res.signalId);
    expect(res.candidateId).toBeTruthy(); expect(res.candidateId).not.toBe(api.json?.candidateId);
    expect(JSON.parse((await row(String(res.candidateId)))!.metadata).domain).toBe("finance");
    expect((await row(String(api.json?.candidateId)))!.eligibilityStatus).toBe(UNVERIFIED);              // the API candidate is untouched
  });

  it("a verified chain that already has its bridge candidate returns that candidate (200, duplicate:true) instead of a parallel one", async () => {
    const c = await seedChain(); const bridgeId = await determineAndCreateLearningCandidate(f.w1, c.outcomeId, "SUCCESS", f.owner1.userId);
    expect(bridgeId).toBeTruthy(); created.push(String(bridgeId));
    const r = track(await post(f.owner1, body({ rec: chainRec(c) })));
    expect(r.status).toBe(200); expect(r.json?.duplicate).toBe(true); expect(r.json?.candidateId).toBe(bridgeId);
    expect(await db.controlledLearningCandidate.count({ where: { workspaceId: f.w1, sourceOutcomeId: c.outcomeId } })).toBe(1);
    // A restricted actor of another business never receives it.
    expect((await post(scopedA, body({ business: f.bizB, rec: chainRec(c) }))).status).toBe(404);
  });

  it("an API candidate yields to the bridge candidate created later for the same outcome: it can never become eligible alongside it", async () => {
    const c = await seedChain(); const api = track(await post(f.owner1, body({ rec: chainRec(c) }))); const apiId = String(api.json?.candidateId);
    const bridgeId = await determineAndCreateLearningCandidate(f.w1, c.outcomeId, "SUCCESS", f.owner1.userId); created.push(String(bridgeId));
    expect(bridgeId).not.toBe(apiId);
    await callRoute(REVIEWS, "POST", reviewer, { path: "/x", body: { candidateId: apiId, decision: "APPROVED", reviewNotes: "n" } });
    await callRoute(REASSESS, "POST", reviewer, { path: "/x", params: { candidateId: apiId } });
    expect((await row(apiId))!.eligibilityStatus).toBe(UNVERIFIED);
  });

  it("racing submissions from independent connections converge on one candidate and one creation audit entry", async () => {
    const { PrismaClient } = await import("@/generated/prisma/client"); const { PrismaPg } = await import("@prisma/adapter-pg");
    const { createLearningCandidate } = await import("@/services/controlled-learning-candidate.service");
    const clients = [0, 1, 2, 3].map(() => new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) }));
    try {
      const tuple = { ownerDecisionId: randomUUID(), actionId: randomUUID(), outcomeId: randomUUID() };
      const mk = (c: InstanceType<typeof PrismaClient>) => createLearningCandidate(c, {
        workspaceId: f.w1, businessId: f.bizA, evidenceSummary: "race", actorId: f.owner1.userId, referencesVerified: false,
        classificationInput: { workspaceId: f.w1, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", publicSourceFullTextVerified: false, originatingWorkspaceId: f.w1, involvesSafetyRelatedFailure: false, hasConflictingEvidence: false,
          candidateRecord: { ownerDecisionId: tuple.ownerDecisionId, ownerDecisionVerdict: "deferred", ownerDecisionWorkspaceId: f.w1, actionId: tuple.actionId, actionWasTaken: false, actionWorkspaceId: f.w1, outcomeId: tuple.outcomeId, outcomeWindowElapsed: false, outcomeWorkspaceId: f.w1, humanApprovedBy: null, humanApprovedAt: null, humanReviewWorkspaceId: f.w1 } },
      } as never);
      const rs = await Promise.allSettled(clients.map(mk));
      expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of rs.filter((r) => r.status === "rejected")) expect((r as PromiseRejectedResult).reason?.code).toBe("P2002");
      const rows = await db.controlledLearningCandidate.findMany({ where: { workspaceId: f.w1, sourceOwnerDecisionId: tuple.ownerDecisionId }, select: { id: true } });
      expect(rows).toHaveLength(1); created.push(rows[0].id);
      expect(await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: rows[0].id } })).toBe(1);
    } finally { await Promise.all(clients.map((c) => c.$disconnect())); }
  });

  // ── 3. The independent human-review lifecycle for a legitimate verified API candidate ──────────────────────────────────────────────────
  const review = (as: Identity, id: string, decision: string) => callRoute(REVIEWS, "POST", as, { path: "/x", body: { candidateId: id, decision, reviewNotes: "n" } });
  const reassess = (as: Identity, id: string) => callRoute(REASSESS, "POST", as, { path: "/x", params: { candidateId: id } });
  const promote = (as: Identity, id: string) => callRoute(PROMOTE, "POST", as, { path: "/x", body: { sourceLabel: "HUMAN_VERIFIED_CANDIDATE" }, params: { candidateId: id } });

  it("lifecycle: verified references + independent APPROVED review -> reassess makes it eligible -> promotion succeeds; every shortcut is refused", async () => {
    const c = await seedChain(); const api = track(await post(f.owner1, body({ rec: chainRec(c) }))); expect(api.status).toBe(201);
    const id = String(api.json?.candidateId); expect(api.json?.eligible).toBe(false); expect((await row(id))!.eligibilityStatus).toBe(UNVERIFIED);
    expect((await promote(f.owner1, id)).status).toBe(422);                                              // no promotion before review
    // The submitter (and the task completer / outcome verifier, here the same actor) cannot approve their own candidate into eligibility.
    expect((await review(f.owner1, id, "APPROVED")).status).toBe(201); await reassess(f.owner1, id);
    expect((await row(id))!.eligibilityStatus).toBe(UNVERIFIED); expect((await promote(f.owner1, id)).status).toBe(422);
    // A review that is not an approval changes nothing.
    expect((await review(reviewer, id, "DEFERRED")).status).toBe(201); await reassess(reviewer, id);
    expect((await row(id))!.eligibilityStatus).toBe(UNVERIFIED);
    // An independent approval (a different actor than submitter, task completer and outcome verifier) makes it eligible.
    expect((await review(reviewer, id, "APPROVED")).status).toBe(201);
    const re = await reassess(reviewer, id); expect(re.status).toBe(200);
    expect((await row(id))!.eligibilityStatus).toBe(HUMAN);
    // A later rejection withdraws eligibility (history is never rewritten).
    expect((await review(reviewer, id, "REJECTED")).status).toBe(201); await reassess(reviewer, id);
    expect((await row(id))!.eligibilityStatus).toBe(UNVERIFIED);
    expect((await review(reviewer, id, "APPROVED")).status).toBe(201); await reassess(reviewer, id);
    expect((await row(id))!.eligibilityStatus).toBe(HUMAN);
    const p = await promote(reviewer, id); expect(p.status).toBe(200); expect((await row(id))!.promotionLocked).toBe(true);
  });

  it("lifecycle: an independent approval cannot make an UNVERIFIED-reference candidate eligible", async () => {
    const api = track(await post(f.owner1, body())); const id = String(api.json?.candidateId);     // invented references
    expect((await review(reviewer, id, "APPROVED")).status).toBe(201); await reassess(reviewer, id);
    expect((await row(id))!.eligibilityStatus).toBe(UNVERIFIED); expect((await promote(reviewer, id)).status).toBe(422);
  });

  it("lifecycle: an independent approval cannot override a recorded violation or a terminal classification", async () => {
    const c = await seedChain(); const conflicting = track(await post(f.owner1, body({ rec: chainRec(c), input: { hasConflictingEvidence: true } })));
    const cid = String(conflicting.json?.candidateId); const before = (await row(cid))!.eligibilityStatus;
    await review(reviewer, cid, "APPROVED"); await reassess(reviewer, cid);
    expect((await row(cid))!.eligibilityStatus).toBe(before); expect((await promote(reviewer, cid)).status).toBe(422);
    const c2 = await seedChain(); const ai = track(await post(f.owner1, body({ rec: chainRec(c2), input: { evidenceOrigin: "ai_generated" } })));
    const aid = String(ai.json?.candidateId); const aBefore = (await row(aid))!.eligibilityStatus;
    await review(reviewer, aid, "APPROVED"); await reassess(reviewer, aid);
    expect((await row(aid))!.eligibilityStatus).toBe(aBefore); expect((await promote(reviewer, aid)).status).toBe(422);
  });
});
