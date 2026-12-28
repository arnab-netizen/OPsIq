/**
 * Learning Governance: same-workspace actors with DIFFERENT business permissions, through the real route handlers.
 * Reuses the canonical eligibility mechanism (assertBusinessEligibility / MembershipBusinessScope). An actor who holds the
 * owner-surface capabilities but is scoped to business A must not list, read, review, promote, reject, roll back or admit
 * anything of business B, and must get exactly the answer for a record that does not exist. Positive controls prove the
 * scoped actor genuinely can use business A (so a refusal is the scope, not a broken fixture).
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/learning-actor-business-scope.db.test.ts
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

const R = {
  cands: "@/app/api/owner/learning-candidates/route",
  promote: "@/app/api/owner/learning-candidates/[candidateId]/promote/route",
  reject: "@/app/api/owner/learning-candidates/[candidateId]/reject/route",
  reassess: "@/app/api/owner/learning-candidates/[candidateId]/reassess/route",
  reviews: "@/app/api/owner/learning-reviews/route",
  rollbacks: "@/app/api/owner/learning-rollback-events/route",
  admissions: "@/app/api/owner/learning-admissions/route",
  rejections: "@/app/api/owner/learning-rejections/route",
};
const P = (r: string) => r.replace("@/app", "").replace(/\/route$/, "").replace("[candidateId]", "x");

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] learning governance: per-actor business scope", () => {
  let f: Fixture; let madeAccount = false; let scopedA: Identity; let scopedB: Identity; let cA: string; let cB: string;
  const seeded: string[] = [];
  async function candidate(businessId: string, key: string): Promise<string> {
    const row = await db.controlledLearningCandidate.create({
      data: { workspaceId: f.w1, businessId, sourceOwnerDecisionId: randomUUID(), sourceActionId: randomUUID(), sourceOutcomeId: randomUUID(),
        eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME", rejectionReasons: "[]", evidenceSourceType: "owner_manual_entry",
        evidenceSummary: `scope ${key} ${f.tag}`, auditFingerprint: `fp-${key}-${f.tag}`, metadata: "{}", updatedAt: new Date() } as never,
      select: { id: true },
    });
    seeded.push(row.id); return row.id;
  }
  const idsOf = (j: unknown) => (Array.isArray(j) ? (j as Array<{ id?: string; candidateId?: string }>) : []).map((r) => r.candidateId ?? r.id);
  const get = (as: Identity | null, route: string, q = "") => callRoute(route, "GET", as, { path: `${P(route)}${q}` });
  const post = (as: Identity | null, route: string, body: unknown, candidateId?: string) =>
    callRoute(route, "POST", as, { path: P(route), body, ...(candidateId ? { params: { candidateId } } : {}) });
  const gone = (r: { status: number }) => expect(r.status).toBe(404);

  beforeAll(async () => {
    f = await buildFixture();
    // Learning candidates reference the workspace's ClientAccount; the shared fixture does not create one.
    if (!(await db.clientAccount.findFirst({ where: { id: f.w1 }, select: { id: true } }))) {
      await db.clientAccount.create({ data: { id: f.w1, name: `Scope ${f.tag}`, updatedAt: new Date() } as never }); madeAccount = true;
    }
    // Same workspace, owner-surface capabilities (admin/portfolio-manager grant on a non-owner membership), different businesses.
    scopedA = await addMember(f, "lsA", { workspaceId: f.w1, role: "approver", grant: "admin_or_portfolio_manager" });
    scopedB = await addMember(f, "lsB", { workspaceId: f.w1, role: "approver", grant: "admin_or_portfolio_manager" });
    await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: scopedA.userId, businessId: f.bizA } as never });
    await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: scopedB.userId, businessId: f.bizB } as never });
    cA = await candidate(f.bizA, "a"); cB = await candidate(f.bizB, "b");
  }, 180_000);
  afterAll(async () => {
    const w = { workspaceId: f?.w1 };
    if (f) {
      await db.controlledLearningRollbackEvent.deleteMany({ where: w }); await db.controlledLearningReview.deleteMany({ where: w });
      await db.controlledLearningAdmission.deleteMany({ where: w }); await db.controlledLearningRejection.deleteMany({ where: w });
      await db.controlledLearningCandidateAuditEntry.deleteMany({ where: w });
      await db.controlledLearningCandidate.deleteMany({ where: { id: { in: seeded } } });
      await db.membershipBusinessScope.deleteMany({ where: { userId: { in: [scopedA.userId, scopedB.userId] } } });
      if (madeAccount) await db.clientAccount.deleteMany({ where: { id: f.w1 } });
      await f.cleanup();
    }
  });

  it("controls: the owner sees both businesses; each scoped actor sees exactly their own business", async () => {
    expect(idsOf((await get(f.owner1, R.cands)).json)).toEqual(expect.arrayContaining([cA, cB]));
    const a = await get(scopedA, R.cands); expect(a.status).toBe(200);
    expect(idsOf(a.json)).toContain(cA); expect(idsOf(a.json)).not.toContain(cB);
    const b = await get(scopedB, R.cands);
    expect(idsOf(b.json)).toContain(cB); expect(idsOf(b.json)).not.toContain(cA);
  });

  it("list: an explicit selected-business request for a business the actor is not scoped to reads as 'no such business'", async () => {
    gone(await get(scopedA, R.cands, `?businessId=${f.bizB}`));
    expect((await get(scopedA, R.cands, `?businessId=${f.bizA}`)).status).toBe(200);
  });

  it("detail: reviews and rollback history of another business's candidate are not readable (indistinguishable from missing)", async () => {
    gone(await get(scopedA, R.reviews, `?candidateId=${cB}`));
    gone(await get(scopedA, R.rollbacks, `?candidateId=${cB}`));
    expect((await get(scopedA, R.reviews, `?candidateId=${cA}`)).status).toBe(200);
    expect((await get(scopedA, R.rollbacks, `?candidateId=${cA}`)).status).toBe(200);
    const missing = await get(scopedA, R.reviews, `?candidateId=${randomUUID()}`);
    expect(missing.status).toBe(404);
  });

  it("review: cannot review another business's candidate (nothing written); can review its own", async () => {
    const before = await db.controlledLearningReview.count({ where: { candidateId: cB } });
    gone(await post(scopedA, R.reviews, { candidateId: cB, decision: "APPROVED", reviewNotes: "x" }));
    expect(await db.controlledLearningReview.count({ where: { candidateId: cB } })).toBe(before);
    expect((await post(scopedA, R.reviews, { candidateId: cA, decision: "APPROVED", reviewNotes: "own business" })).status).not.toBe(404);
  });

  it("promotion, rejection, reassessment: refused for another business, not refused for the actor's own", async () => {
    gone(await post(scopedA, R.promote, { sourceLabel: "HUMAN_VERIFIED_CANDIDATE" }, cB));
    gone(await post(scopedA, R.reject, { reason: "no" }, cB));
    gone(await post(scopedA, R.reassess, {}, cB));
    gone(await post(scopedA, R.rejections, { candidateId: cB, rejectionReason: "r", rejectionCode: "C" }));
    expect((await post(scopedB, R.reject, { reason: "own business" }, cB)).status).not.toBe(404);
    const row = await db.controlledLearningCandidate.findFirst({ where: { id: cB }, select: { eligibilityStatus: true } });
    expect(row).not.toBeNull();
  });

  it("rollback and admission: refused for another business, nothing written", async () => {
    gone(await post(scopedB, R.rollbacks, { candidateId: cA, rollbackReason: "r", rollbackCode: "MANUAL_OVERRIDE" }));
    expect(await db.controlledLearningRollbackEvent.count({ where: { candidateId: cA } })).toBe(0);
    gone(await post(scopedB, R.admissions, { candidateId: cA, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" }));
    expect(await db.controlledLearningAdmission.count({ where: { candidateId: cA } })).toBe(0);
  });

  it("workspace-wide lists of reviews, rollbacks, admissions and rejections are filtered to the actor's businesses", async () => {
    // The owner records one review and one rollback on each business through the real routes.
    for (const c of [cA, cB]) {
      await post(f.owner1, R.reviews, { candidateId: c, decision: "APPROVED", reviewNotes: "owner" });
      await post(f.owner1, R.rollbacks, { candidateId: c, rollbackReason: "r", rollbackCode: "MANUAL_OVERRIDE" });
    }
    for (const route of [R.reviews, R.rollbacks]) {
      const owner = idsOf((await get(f.owner1, route)).json);
      expect(owner).toEqual(expect.arrayContaining([cA, cB]));
      const a = idsOf((await get(scopedA, route)).json);
      expect(a).toContain(cA); expect(a).not.toContain(cB);
    }
    for (const route of [R.admissions, R.rejections]) {
      const a = (await get(scopedA, route)).json; expect(Array.isArray(a)).toBe(true);
      expect(idsOf(a)).not.toContain(cB);
    }
  });
});
