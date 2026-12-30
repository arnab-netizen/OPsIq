/**
 * Learning classification consistency, end to end through the REAL route handlers on a disposable loopback database:
 * POST /api/owner/learning-candidates (classify + persist) then POST /api/owner/learning-candidates/:id/promote.
 * Invariant: a mandatory classification violation can never leave a promotable STORED status, because promotion trusts
 * the stored status. Every case posts a candidate whose other assertions would otherwise satisfy the rules, so the
 * single violation is what must stop it. A consistent record is the positive control (the fixture reaches promotion).
 * Engineering evidence only: not hosted, not production, and no statement about any real data.
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/learning-classification-consistency.db.test.ts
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

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] learning classification consistency (HTTP -> classify -> persist -> promote)", () => {
  let f: Fixture; let madeAccount = false; const created: string[] = [];
  const foreign = randomUUID();

  function body(over: Record<string, unknown> = {}, recOver: Record<string, unknown> = {}, input: Record<string, unknown> = {}) {
    return {
      businessId: f.bizA, evidenceSummary: `consistency ${f.tag}`,
      classificationInput: {
        sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", publicSourceFullTextVerified: false,
        originatingWorkspaceId: f.w1, involvesSafetyRelatedFailure: false, hasConflictingEvidence: false,
        candidateRecord: {
          ownerDecisionId: randomUUID(), ownerDecisionVerdict: "approved", ownerDecisionWorkspaceId: f.w1,
          actionId: randomUUID(), actionWasTaken: true, actionWorkspaceId: f.w1,
          outcomeId: randomUUID(), outcomeWindowElapsed: true, outcomeWorkspaceId: f.w1,
          humanApprovedBy: "asserted-approver", humanApprovedAt: new Date().toISOString(), humanReviewWorkspaceId: f.w1,
          ...recOver,
        },
        ...input,
      },
      ...over,
    };
  }
  async function submitAndPromote(b: unknown) {
    const c = await callRoute(CANDS, "POST", f.owner1, { path: "/api/owner/learning-candidates", body: b });
    expect(c.status).toBe(201);
    const id = String(c.json?.candidateId); created.push(id);
    const stored = await db.controlledLearningCandidate.findUnique({ where: { id }, select: { eligibilityStatus: true, promotionLocked: true } });
    const p = await callRoute(PROMOTE, "POST", f.owner1, { path: `/api/owner/learning-candidates/${id}/promote`, body: { sourceLabel: "HUMAN_VERIFIED_CANDIDATE" }, params: { candidateId: id } });
    const after = await db.controlledLearningCandidate.findUnique({ where: { id }, select: { promotionLocked: true } });
    return { eligibleReported: c.json?.eligible as boolean, storedStatus: stored?.eligibilityStatus as string, promoteStatus: p.status, lockedAfter: after?.promotionLocked as boolean };
  }

  beforeAll(async () => {
    f = await buildFixture();
    if (!(await db.clientAccount.findFirst({ where: { id: f.w1 }, select: { id: true } }))) {
      await db.clientAccount.create({ data: { id: f.w1, name: `Consistency ${f.tag}`, updatedAt: new Date() } as never }); madeAccount = true;
    }
  }, 180_000);
  afterAll(async () => {
    if (f) {
      const w = { workspaceId: f.w1 };
      await db.controlledLearningReview.deleteMany({ where: w }); await db.controlledLearningCandidateAuditEntry.deleteMany({ where: w });
      await db.controlledLearningCandidate.deleteMany({ where: { id: { in: created } } });
      if (madeAccount) await db.clientAccount.deleteMany({ where: { id: f.w1 } });
    }
  }, 120_000);

  // Amended under the owner's create-route decision (server authority over eligibility facts): this control previously pinned that a
  // client-asserted, internally consistent record is promoted. An API-created candidate may no longer become eligible from client
  // assertions, so the control now pins the replacement behaviour. The classifier-level consistency invariant (a violation can never
  // leave a promotable status) stays covered exhaustively by controlled-learning-classification-matrix.test.ts, and the legitimate
  // route to eligibility by learning-create-route-server-authority.db.test.ts.
  it("control: a fully consistent client-asserted record is held awaiting server verification and cannot be promoted (the fixture and route work)", async () => {
    const r = await submitAndPromote(body());
    expect(r.eligibleReported).toBe(false); expect(PROMOTABLE).not.toContain(r.storedStatus);
    expect(r.promoteStatus).toBe(422); expect(r.lockedAfter).toBe(false);
  });

  const mismatches = ["ownerDecisionWorkspaceId", "actionWorkspaceId", "outcomeWorkspaceId", "humanReviewWorkspaceId"] as const;
  for (const field of mismatches) {
    it(`a record workspace mismatch (${field}) never stores a promotable status and cannot be promoted`, async () => {
      const r = await submitAndPromote(body({}, { [field]: foreign }));
      expect(r.eligibleReported).toBe(false);
      expect(PROMOTABLE).not.toContain(r.storedStatus);
      expect({ promoteStatus: r.promoteStatus, lockedAfter: r.lockedAfter }).toEqual({ promoteStatus: 422, lockedAfter: false });
    });
  }

  const blanks = ["ownerDecisionId", "actionId", "outcomeId"] as const;
  for (const field of blanks) {
    it(`a whitespace-only ${field} (passes min(1), fails the required-id rule) never stores a promotable status and cannot be promoted`, async () => {
      const r = await submitAndPromote(body({}, { [field]: "   " }));
      expect(r.eligibleReported).toBe(false);
      expect(PROMOTABLE).not.toContain(r.storedStatus);
      expect({ promoteStatus: r.promoteStatus, lockedAfter: r.lockedAfter }).toEqual({ promoteStatus: 422, lockedAfter: false });
    });
  }

  it("two simultaneous violations are likewise never promotable", async () => {
    const r = await submitAndPromote(body({}, { ownerDecisionWorkspaceId: foreign, actionId: " " }));
    expect(r.eligibleReported).toBe(false); expect(PROMOTABLE).not.toContain(r.storedStatus); expect(r.promoteStatus).toBe(422);
  });
});
