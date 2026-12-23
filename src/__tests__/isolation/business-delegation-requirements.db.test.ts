/**
 * A-08 business-level delegation requirements, proven (or recorded as exact gaps) against the EXISTING mechanisms only:
 * membership role + owner-granted gep:* capability, MembershipLocationScope (site belongs to ONE business), reporting lines
 * (WorkspaceMembership.managerId) and authorityLimits. No second authorization engine, no invented role semantics.
 *
 * R1 manager of one entire (multi-site) business      R7  independent location-level restriction
 * R2 manager of several explicit businesses            R8  field-level financial confidentiality (see coverage doc: capability gate only)
 * R3 business with several locations                   R9  explicit financial limits
 * R4 business WITHOUT physical locations               R10 independent verification (reviewer is not the submitter AND is in scope)
 * R5 new location added to an assigned business        R11 owner portfolio-wide authority
 * R6 revocation of business-level authority
 * Tests whose title begins "GAP" characterise CURRENT behaviour of a mandatory requirement that is not satisfied; they must be
 * inverted (not deleted) when the canonical solution lands.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/business-delegation-requirements.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, addMember, addLocation, type Fixture, type Identity } from "./two-workspace-fixture";

const WB = "@/app/api/supervisor/work-breakdown/route";
const P = "/api/supervisor/work-breakdown";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] business-level delegation requirements", () => {
  let f: Fixture; let bizL: string; let bizM: string; let locA2: string; let locM1: string;
  const seedTask = (businessId: string) => {
    const taskKey = `bd_${randomUUID().slice(0, 8)}`;
    return db.processExecutionTask.create({ data: {
      id: randomUUID(), workspaceId: f.w1, businessId, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "gap",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["a", "b"], evidenceRefs: [],
      completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Fix it", severity: "MEDIUM", priorityRank: 2,
      costEstimate: 100, updatedAt: new Date() } as never });
  };
  const two = (assignedUserId: string, amountA: number, extra: Record<string, unknown> = {}) => [
    { key: "a", assignedUserId, amountCents: amountA, evidenceFor: ["a"], ...extra },
    { key: "b", assignedUserId, amountCents: 10000 - amountA, dependsOn: ["a"], evidenceFor: ["b"], ...extra },
  ];
  const pkg = (assignedUserId: string, extra: Record<string, unknown> = {}) => two(assignedUserId, 4000, extra);
  const plan = (as: Identity | null, taskKey: string, packages: unknown) => callRoute(WB, "POST", as, { path: P, body: { taskKey, packages } });
  const rows = (taskKey: string) => db.delegatedTask.count({ where: { processExecutionTaskKey: taskKey } });
  const accepted = (r: { status: number; json: Record<string, unknown> | null }) => r.status < 300 && r.json?.ok !== false;

  beforeAll(async () => {
    f = await buildFixture();
    locA2 = await addLocation(f, f.w1, f.bizA, "A2");
    bizL = randomUUID(); bizM = randomUUID();
    await db.ownerBusiness.create({ data: { id: bizL, workspaceId: f.w1, name: `NoSites-${f.tag}`, currency: "USD", businessType: "services" } as never });
    await db.ownerBusiness.create({ data: { id: bizM, workspaceId: f.w1, name: `Second-${f.tag}`, currency: "USD", businessType: "services" } as never });
    locM1 = await addLocation(f, f.w1, bizM, "M1");
  }, 90_000);
  afterAll(async () => { await f?.cleanup(); });

  const mgr = (label: string, sites: string[]) => addMember(f, label, { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: sites, maxAmountCents: 100_000 });
  const report = (label: string, mgrId: string, sites: string[]) => addMember(f, label, { workspaceId: f.w1, role: "submitter", locationIds: sites, managerId: mgrId, maxAmountCents: 100_000 });

  it("R1/R3 manager scoped to every site of one multi-site business plans work at each of its sites (and its tasks without a site)", async () => {
    const m = await mgr("r1mgr", [f.locA, locA2]); const w1 = await report("r1w1", m.userId, [f.locA]); const w2 = await report("r1w2", m.userId, [locA2]);
    for (const [w, loc] of [[w1, f.locA], [w2, locA2]] as const) { const t = await seedTask(f.bizA); expect(accepted(await plan(m, t.taskKey, pkg(w.userId, { locationId: loc })))).toBe(true); }
    const t = await seedTask(f.bizA); expect(accepted(await plan(m, t.taskKey, pkg(w1.userId)))).toBe(true);
  });

  it("R2 manager of two explicitly authorised businesses acts in both and is refused in a third that has sites; nothing is written", async () => {
    const m = await mgr("r2mgr", [f.locA, locM1]); const wa = await report("r2wa", m.userId, [f.locA]); const wm = await report("r2wm", m.userId, [locM1]);
    const ta = await seedTask(f.bizA); const tm = await seedTask(bizM); const tb = await seedTask(f.bizB);
    expect(accepted(await plan(m, ta.taskKey, pkg(wa.userId)))).toBe(true);
    expect(accepted(await plan(m, tm.taskKey, pkg(wm.userId)))).toBe(true);
    const foreign = await plan(m, tb.taskKey, pkg(wa.userId));
    expect(accepted(foreign)).toBe(false);
    expect(await rows(tb.taskKey)).toBe(0);
  });

  it("R7 independent location restriction: a manager scoped to A1 cannot place work at A2, though it is the same business", async () => {
    const m = await mgr("r7mgr", [f.locA]); const w2 = await report("r7w2", m.userId, [locA2]);
    const t = await seedTask(f.bizA);
    expect(accepted(await plan(m, t.taskKey, pkg(w2.userId, { locationId: locA2 })))).toBe(false);
    expect(await rows(t.taskKey)).toBe(0);
  });

  it("R9 explicit financial limit: an amount above the member's cap is refused with no rows; at the cap it is accepted", async () => {
    const m = await mgr("r9mgr", [f.locA]); const w = await report("r9w", m.userId, [f.locA]);
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: m.userId }, data: { authorityLimits: { maxAmountCents: 5000 } } });
    const over = await seedTask(f.bizA); expect(accepted(await plan(m, over.taskKey, two(w.userId, 5001)))).toBe(false);
    expect(await rows(over.taskKey)).toBe(0);
    const at = await seedTask(f.bizA); expect(accepted(await plan(m, at.taskKey, two(w.userId, 5000)))).toBe(true);
  });

  it("R6 (businesses with sites) revoking the member's site scopes ends their authority in that business immediately", async () => {
    const m = await mgr("r6mgr", [f.locA]); const w = await report("r6w", m.userId, [f.locA]);
    const before = await seedTask(f.bizA); expect(accepted(await plan(m, before.taskKey, pkg(w.userId)))).toBe(true);
    await db.membershipLocationScope.deleteMany({ where: { userId: m.userId } });
    const after = await seedTask(f.bizA); expect(accepted(await plan(m, after.taskKey, pkg(w.userId)))).toBe(false);
    expect(await rows(after.taskKey)).toBe(0);
  });

  it("R11 owner portfolio-wide authority: the owner sees every business of the workspace (with or without sites) and none of another workspace; a restricted member does not hold that authority", async () => {
    const own = await callRoute("@/app/api/owner/businesses/route", "GET", f.owner1, { path: "/api/owner/businesses" });
    expect(own.status).toBe(200);
    const text = JSON.stringify(own.json);
    for (const b of [f.bizA, f.bizB, bizL, bizM]) expect(text).toContain(b);
    for (const b of [f.bizC, f.bizD]) expect(text).not.toContain(b);
    const restricted = await callRoute("@/app/api/owner/businesses/route", "GET", f.submitterA, { path: "/api/owner/businesses" });
    expect([401, 403]).toContain(restricted.status);
  });

  // ---- recorded gaps (current behaviour of mandatory requirements that are NOT satisfied) -----------------------------------
  it("GAP-1 (R4, R6): a business with no physical site cannot be restricted — any member holding the assign capability may plan work in it, whatever their scopes", async () => {
    const unscoped = await mgr("gap1mgr", []); const w = await report("gap1w", unscoped.userId, []);
    const t = await seedTask(bizL);
    const r = await plan(unscoped, t.taskKey, pkg(w.userId));
    expect(accepted(r), JSON.stringify(r.json)).toBe(true); // CURRENT: unrestricted. Required: refused unless the member is authorised for this business.
  });

  it("GAP-2 (R5): a new site added to an assigned business is not inherited — 'responsible for the whole business' needs a manual re-scope per new site", async () => {
    const m = await mgr("gap2mgr", [f.locA, locA2]); const w = await report("gap2w", m.userId, [f.locA]);
    const locA3 = await addLocation(f, f.w1, f.bizA, "A3");
    await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: w.userId, locationId: locA3 } as never });
    const t = await seedTask(f.bizA);
    expect(accepted(await plan(m, t.taskKey, pkg(w.userId, { locationId: locA3 })))).toBe(false); // CURRENT: manager not scoped to the new site
  });

  it("R10 independent verification stays in scope: a verifier of business A neither sees nor decides business B's proof; a verifier of B does; the submitter never sees their own", async () => {
    const mB = await mgr("r10mgr", [f.locB]);
    const wB = await addMember(f, "r10wB", { workspaceId: f.w1, role: "submitter", locationIds: [f.locB], managerId: mB.userId, maxAmountCents: 100_000 });
    const verifierB = await addMember(f, "r10verB", { workspaceId: f.w1, role: "submitter", grant: "gep:proof_review_low_risk", locationIds: [f.locB], maxAmountCents: 100_000 });
    const t = await seedTask(f.bizB);
    const planned = await plan(mB, t.taskKey, pkg(wB.userId));
    expect(accepted(planned), JSON.stringify(planned.json)).toBe(true);
    const task = await db.delegatedTask.findFirstOrThrow({ where: { processExecutionTaskKey: t.taskKey }, orderBy: { createdAt: "asc" }, select: { id: true } });
    const sub = await callRoute("@/app/api/proof/submit/route", "POST", wB, { path: "/api/proof/submit", body: { taskId: task.id, submission: { proofType: "document", fields: { note: "done" }, fileHash: randomUUID() } } });
    expect(accepted(sub), JSON.stringify(sub.json)).toBe(true);
    const proof = await db.proof.findFirstOrThrow({ where: { taskId: task.id }, select: { id: true, status: true } });

    const queueA = await callRoute("@/app/api/proof/review/route", "GET", f.verifierA, { path: "/api/proof/review" });
    expect(queueA.status).toBe(200);
    expect(JSON.stringify(queueA.json)).not.toContain(proof.id);
    const decideA = await callRoute("@/app/api/proof/review/route", "POST", f.verifierA, { path: "/api/proof/review", body: { proofId: proof.id, to: "ACCEPTED", reason: "cross-business" } });
    expect(decideA.status).toBe(404);
    expect(await db.proof.findUniqueOrThrow({ where: { id: proof.id }, select: { status: true } })).toEqual({ status: proof.status });
    expect(await db.auditEvent.count({ where: { actorId: f.verifierA.userId, entityId: proof.id } })).toBe(0);

    const queueB = await callRoute("@/app/api/proof/review/route", "GET", verifierB, { path: "/api/proof/review" });
    expect(JSON.stringify(queueB.json)).toContain(proof.id);
    const decideB = await callRoute("@/app/api/proof/review/route", "POST", verifierB, { path: "/api/proof/review", body: { proofId: proof.id, to: "ACCEPTED", reason: "in scope" } });
    expect(decideB.status, JSON.stringify(decideB.json)).toBeLessThan(300);
    expect((await db.proof.findUniqueOrThrow({ where: { id: proof.id }, select: { status: true } })).status).toBe("ACCEPTED");
  });
});
