/**
 * Create-route server authority, through the REAL route handlers on a disposable loopback database:
 * POST /api/owner/learning-candidates then POST /api/owner/learning-candidates/:id/promote.
 * Invariant: an API-created Learning candidate never becomes eligible from client-supplied approval, action, verification or
 * outcome-window assertions. Eligibility facts and the outcome timestamp come from SERVER records (verified, workspace- and
 * business-scoped); a legitimate submission is kept as an UNVERIFIED candidate; human approval is never accepted from a request body.
 * Engineering evidence only: not hosted, not production.
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/learning-create-route-server-authority.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, type Fixture } from "./two-workspace-fixture";

const CANDS = "@/app/api/owner/learning-candidates/route";
const PROMOTE = "@/app/api/owner/learning-candidates/[candidateId]/promote/route";
const PROMOTABLE = ["LEARNING_ELIGIBLE_VERIFIED_OUTCOME", "LEARNING_ELIGIBLE_HUMAN_REVIEWED"];
const UNVERIFIED = "LEARNING_INELIGIBLE_UNVERIFIED";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] learning create route: server authority over eligibility facts", () => {
  let f: Fixture; let madeAccount = false; const created: string[] = [];
  const outcomes: string[] = []; const tasks: string[] = []; const approvals: string[] = [];

  function body(rec: Record<string, unknown> = {}) {
    return {
      businessId: f.bizA, evidenceSummary: `server authority ${f.tag}`,
      classificationInput: {
        sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", publicSourceFullTextVerified: false,
        originatingWorkspaceId: f.w1, involvesSafetyRelatedFailure: false, hasConflictingEvidence: false,
        candidateRecord: {
          ownerDecisionId: randomUUID(), ownerDecisionVerdict: "approved", ownerDecisionWorkspaceId: f.w1,
          actionId: randomUUID(), actionWasTaken: true, actionWorkspaceId: f.w1,
          outcomeId: randomUUID(), outcomeWindowElapsed: true, outcomeWorkspaceId: f.w1,
          humanApprovedBy: "asserted-approver", humanApprovedAt: new Date().toISOString(), humanReviewWorkspaceId: f.w1,
          ...rec,
        },
      },
    };
  }
  async function submit(b: unknown) {
    const c = await callRoute(CANDS, "POST", f.owner1, { path: "/api/owner/learning-candidates", body: b });
    expect(c.status).toBe(201);
    const id = String(c.json?.candidateId); created.push(id);
    const row = await db.controlledLearningCandidate.findUnique({ where: { id }, select: { eligibilityStatus: true, rejectionReasons: true, outcomeRecordedAt: true, humanReviewed: true, promotionLocked: true } });
    const p = await callRoute(PROMOTE, "POST", f.owner1, { path: `/api/owner/learning-candidates/${id}/promote`, body: { sourceLabel: "HUMAN_VERIFIED_CANDIDATE" }, params: { candidateId: id } });
    const after = await db.controlledLearningCandidate.findUnique({ where: { id }, select: { promotionLocked: true } });
    return { eligible: c.json?.eligible as boolean, status: row!.eligibilityStatus, reasons: JSON.parse(row!.rejectionReasons) as string[], outcomeRecordedAt: row!.outcomeRecordedAt, humanReviewed: row!.humanReviewed, promoteStatus: p.status, lockedAfter: after!.promotionLocked };
  }
  /** A genuine process-execution chain in bizA: approval -> task (completed, linked) -> verified outcome. */
  async function seedChain(over: { taskCompleted?: boolean; outcomeVerified?: boolean; approvalStatus?: string; businessId?: string } = {}) {
    const verifiedAt = new Date(Date.now() - 40 * 86_400_000);
    const taskKey = `sa_${randomUUID().slice(0, 8)}`; const taskId = randomUUID(); const outcomeId = randomUUID();
    const approval = await db.ownerApprovalMemory.create({ data: { workspaceId: f.w1, scope: `sa-${randomUUID()}`, contentHash: randomUUID(), riskClass: "LOW", approvalStatus: over.approvalStatus ?? "approved", approvedByUserId: f.owner1.userId } as never });
    approvals.push(approval.id);
    await db.ownerActionOutcome.create({ data: { id: outcomeId, workspaceId: f.w1, businessId: over.businessId ?? f.bizA, outcomeStatus: "worked", taskKey, taskType: "process_execution",
      verificationStatus: "verified", verificationClassification: "SUCCESS", verifiedAt: over.outcomeVerified === false ? null : verifiedAt, verifiedByActorId: f.owner1.userId } as never });
    outcomes.push(outcomeId);
    await db.processExecutionTask.create({ data: { id: taskId, workspaceId: f.w1, businessId: over.businessId ?? f.bizA, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "gap",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "COMPLETED", requiredEvidence: ["a"], evidenceRefs: [],
      completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Fix it", severity: "MEDIUM", priorityRank: 2, costEstimate: 100,
      completedAt: over.taskCompleted === false ? null : new Date(Date.now() - 41 * 86_400_000), outcomeId, approvalMemoryId: approval.id, updatedAt: new Date() } as never });
    tasks.push(taskId);
    return { decisionId: approval.id, actionId: taskId, outcomeId, verifiedAt };
  }

  beforeAll(async () => {
    f = await buildFixture();
    if (!(await db.clientAccount.findFirst({ where: { id: f.w1 }, select: { id: true } }))) {
      await db.clientAccount.create({ data: { id: f.w1, name: `ServerAuthority ${f.tag}`, updatedAt: new Date() } as never }); madeAccount = true;
    }
  }, 180_000);
  afterAll(async () => {
    if (f) {
      const w = { workspaceId: f.w1 };
      await db.controlledLearningReview.deleteMany({ where: w }); await db.controlledLearningCandidateAuditEntry.deleteMany({ where: w });
      await db.controlledLearningCandidate.deleteMany({ where: { id: { in: created } } });
      await db.processExecutionTask.deleteMany({ where: { id: { in: tasks } } });
      await db.ownerActionOutcome.deleteMany({ where: { id: { in: outcomes } } });
      await db.ownerApprovalMemory.deleteMany({ where: { id: { in: approvals } } });
      if (madeAccount) await db.clientAccount.deleteMany({ where: { id: f.w1 } });
    }
  }, 120_000);

  it("REPRODUCTION: a request asserting approval, action, verification and window over invented ids is NOT eligible, NOT promotable and records no outcome time", async () => {
    const r = await submit(body());
    expect(r.eligible).toBe(false);
    expect(PROMOTABLE).not.toContain(r.status); expect(r.status).toBe(UNVERIFIED);
    expect(r.humanReviewed).toBe(false); expect(r.outcomeRecordedAt).toBeNull();
    expect(r.promoteStatus).toBe(422); expect(r.lockedAfter).toBe(false);
    expect(r.reasons).toContain("REFERENCES_NOT_VERIFIED_BY_SERVER");
  });

  it("a client-supplied humanApprovedBy/humanApprovedAt is ignored even when every reference is a genuine server record", async () => {
    const c = await seedChain();
    const r = await submit(body({ ownerDecisionId: c.decisionId, actionId: c.actionId, outcomeId: c.outcomeId }));
    expect(r.eligible).toBe(false); expect(r.status).toBe(UNVERIFIED);
    expect(r.reasons).toContain("AWAITING_HUMAN_APPROVAL"); expect(r.reasons).not.toContain("REFERENCES_NOT_VERIFIED_BY_SERVER");
    expect(r.humanReviewed).toBe(false); expect(r.promoteStatus).toBe(422); expect(r.lockedAfter).toBe(false);
  });

  it("the outcome timestamp is the SERVER record's verifiedAt, never a client value", async () => {
    const c = await seedChain();
    const r = await submit(body({ ownerDecisionId: c.decisionId, actionId: c.actionId, outcomeId: c.outcomeId, humanApprovedBy: null, humanApprovedAt: null }));
    expect(r.outcomeRecordedAt?.getTime()).toBe(c.verifiedAt.getTime());
  });

  it("server facts override contradicting client claims (client says rejected/not taken/not elapsed; the server records say otherwise)", async () => {
    const c = await seedChain();
    const r = await submit(body({ ownerDecisionId: c.decisionId, actionId: c.actionId, outcomeId: c.outcomeId, ownerDecisionVerdict: "rejected", actionWasTaken: false, outcomeWindowElapsed: false, humanApprovedBy: null, humanApprovedAt: null }));
    expect(r.status).toBe(UNVERIFIED); expect(r.reasons).toEqual(["AWAITING_HUMAN_APPROVAL"]);
  });

  it("server facts override favourable client claims when the server records are not established (task not completed, outcome not verified, approval withdrawn)", async () => {
    for (const over of [{ taskCompleted: false }, { outcomeVerified: false }, { approvalStatus: "revoked" }]) {
      const c = await seedChain(over);
      const r = await submit(body({ ownerDecisionId: c.decisionId, actionId: c.actionId, outcomeId: c.outcomeId }));
      expect(r.eligible, JSON.stringify(over)).toBe(false); expect(PROMOTABLE).not.toContain(r.status);
      expect(r.reasons, JSON.stringify(over)).toContain("REFERENCES_NOT_VERIFIED_BY_SERVER");
      expect(r.promoteStatus, JSON.stringify(over)).toBe(422); expect(r.outcomeRecordedAt).toBeNull();
    }
  });

  it("references that belong to another business are not verified (relationship and ownership)", async () => {
    const c = await seedChain({ businessId: f.bizB });
    const r = await submit(body({ ownerDecisionId: c.decisionId, actionId: c.actionId, outcomeId: c.outcomeId }));
    expect(r.eligible).toBe(false); expect(r.reasons).toContain("REFERENCES_NOT_VERIFIED_BY_SERVER"); expect(r.outcomeRecordedAt).toBeNull();
  });

  it("references that do not link to each other are not verified (outcome of one task, action of another)", async () => {
    const a = await seedChain(); const b = await seedChain();
    const r = await submit(body({ ownerDecisionId: a.decisionId, actionId: b.actionId, outcomeId: a.outcomeId }));
    expect(r.eligible).toBe(false); expect(r.reasons).toContain("REFERENCES_NOT_VERIFIED_BY_SERVER"); expect(r.outcomeRecordedAt).toBeNull();
  });

  it("duplicate submission of the same references returns the same candidate: 200, duplicate:true, one row, one creation audit entry", async () => {
    const c = await seedChain(); const b = body({ ownerDecisionId: c.decisionId, actionId: c.actionId, outcomeId: c.outcomeId });
    const first = await callRoute(CANDS, "POST", f.owner1, { path: "/api/owner/learning-candidates", body: b });
    const second = await callRoute(CANDS, "POST", f.owner1, { path: "/api/owner/learning-candidates", body: b });
    if (first.json?.candidateId) created.push(String(first.json.candidateId)); if (second.json?.candidateId) created.push(String(second.json.candidateId));
    expect(first.status).toBe(201); expect(second.status).toBe(200); expect(second.json?.duplicate).toBe(true);
    expect(second.json?.candidateId).toBe(first.json?.candidateId);
    expect(await db.controlledLearningCandidate.count({ where: { workspaceId: f.w1, sourceOutcomeId: c.outcomeId } })).toBe(1);
    expect(await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: String(first.json?.candidateId), action: { in: ["SUBMITTED", "REJECTED"] } } })).toBe(1);
  });
});
