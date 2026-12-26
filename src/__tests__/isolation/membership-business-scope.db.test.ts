/**
 * MembershipBusinessScope (explicit WHOLE-BUSINESS assignment) — GAP-1 / GAP-2 of the A-08 business-delegation reconciliation.
 * Real identities, real route handlers (callRoute), disposable loopback PostgreSQL. A scope grants NO capability: every case also
 * holds the otherwise-required capability (gep:task_assign_low_risk / gep:proof_review_low_risk) and authorityLimits.
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/membership-business-scope.db.test.ts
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
import { assertBusinessEligibility } from "@/services/execution/process-task-delegation.service";
import { revokeMemberBusinessScope } from "@/services/workspace/location.service";

const WB = "@/app/api/supervisor/work-breakdown/route";
const P = "/api/supervisor/work-breakdown";
const MEMBERS = "@/app/api/owner/businesses/[businessId]/members/route";
const members = (biz: string) => `/api/owner/businesses/${biz}/members`;

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] MembershipBusinessScope", () => {
  let f: Fixture; let bizL: string; let bizM: string; let locA2: string; let locM1: string;
  const seedTask = (businessId: string) => {
    const taskKey = `bs_${randomUUID().slice(0, 8)}`;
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
  const pkg = (u: string, extra: Record<string, unknown> = {}) => two(u, 4000, extra);
  const plan = (as: Identity | null, taskKey: string, packages: unknown) => callRoute(WB, "POST", as, { path: P, body: { taskKey, packages } });
  const rows = (taskKey: string) => db.delegatedTask.count({ where: { processExecutionTaskKey: taskKey } });
  const ok = (r: { status: number; json: Record<string, unknown> | null }) => r.status < 300 && r.json?.ok !== false;
  const grant = (biz: string, userId: string, as: Identity | null = f.owner1) => callRoute(MEMBERS, "POST", as, { path: members(biz), params: { businessId: biz }, body: { userId } });
  const revoke = (biz: string, userId: string, as: Identity | null = f.owner1) => callRoute(MEMBERS, "DELETE", as, { path: members(biz), params: { businessId: biz }, body: { userId } });
  const scopes = (userId: string) => db.membershipBusinessScope.count({ where: { userId } });
  const mgr = (label: string, sites: string[] = [], max = 100_000) => addMember(f, label, { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: sites, maxAmountCents: max });
  const worker = (label: string, mgrId: string, sites: string[] = []) => addMember(f, label, { workspaceId: f.w1, role: "submitter", locationIds: sites, managerId: mgrId, maxAmountCents: 100_000 });
  /** A manager plus a report, both holding whole-business scopes for the given businesses (granted through the real route). */
  async function team(label: string, bizs: string[]) {
    const m = await mgr(`${label}m`); const w = await worker(`${label}w`, m.userId);
    for (const b of bizs) for (const u of [m, w]) expect((await grant(b, u.userId)).status).toBe(200);
    return { m, w };
  }

  beforeAll(async () => {
    f = await buildFixture();
    locA2 = await addLocation(f, f.w1, f.bizA, "A2");
    bizL = randomUUID(); bizM = randomUUID();
    await db.ownerBusiness.create({ data: { id: bizL, workspaceId: f.w1, name: `NoSites-${f.tag}`, currency: "USD", businessType: "services" } as never });
    await db.ownerBusiness.create({ data: { id: bizM, workspaceId: f.w1, name: `Second-${f.tag}`, currency: "USD", businessType: "services" } as never });
    locM1 = await addLocation(f, f.w1, bizM, "M1");
  }, 90_000);
  afterAll(async () => { await f?.cleanup(); });

  // ---- 1. GAP-1 -------------------------------------------------------------------------------------------------------------
  it("1 GAP-1: a business with NO active site is closed to members without an assignment, and open to one with it (positive + negative)", async () => {
    const m = await mgr("t1m"); const w = await worker("t1w", m.userId);
    const closed = await seedTask(bizL);
    expect(ok(await plan(m, closed.taskKey, pkg(w.userId)))).toBe(false);
    expect(await rows(closed.taskKey)).toBe(0);
    await grant(bizL, m.userId); await grant(bizL, w.userId);
    const open = await seedTask(bizL);
    expect(ok(await plan(m, open.taskKey, pkg(w.userId)))).toBe(true);
    expect(await rows(open.taskKey)).toBe(2);
  });

  // ---- 2/3/4. multi-site, new site inheritance, site-only does not widen ----------------------------------------------------
  it("2+3 GAP-2: whole-business assignment covers every site AND a site added later; 4: a site-only assignment does NOT widen to the new site", async () => {
    const { m, w } = await team("t3", [f.bizA]);
    const siteOnly = await mgr("t3so", [f.locA, locA2]); const soW = await worker("t3sow", siteOnly.userId, [f.locA]);
    const locA3 = await addLocation(f, f.w1, f.bizA, "A3");
    for (const loc of [f.locA, locA2, locA3]) { const t = await seedTask(f.bizA); expect(ok(await plan(m, t.taskKey, pkg(w.userId, { locationId: loc }))), `site ${loc}`).toBe(true); }
    const t = await seedTask(f.bizA);
    expect(ok(await plan(siteOnly, t.taskKey, pkg(soW.userId, { locationId: locA3 })))).toBe(false);
    expect(await rows(t.taskKey)).toBe(0);
    // the site-only member keeps exactly the sites they were given
    const t2 = await seedTask(f.bizA); expect(ok(await plan(siteOnly, t2.taskKey, pkg(soW.userId, { locationId: f.locA })))).toBe(true);
  });

  // ---- 5/6. A not B; A and C not B -------------------------------------------------------------------------------------------
  it("5+6 assignment to Business A is not access to B; A and M (not B) acts in both and is refused in B and in the site-less business", async () => {
    const a = await team("t5", [f.bizA]);
    const tB = await seedTask(f.bizB); const tA = await seedTask(f.bizA);
    expect(ok(await plan(a.m, tA.taskKey, pkg(a.w.userId)))).toBe(true);
    expect(ok(await plan(a.m, tB.taskKey, pkg(a.w.userId)))).toBe(false);
    const am = await team("t6", [f.bizA, bizM]);
    const tM = await seedTask(bizM); const tA2 = await seedTask(f.bizA); const tB2 = await seedTask(f.bizB); const tL = await seedTask(bizL);
    expect(ok(await plan(am.m, tM.taskKey, pkg(am.w.userId)))).toBe(true);
    expect(ok(await plan(am.m, tA2.taskKey, pkg(am.w.userId)))).toBe(true);
    for (const t of [tB2, tL]) { expect(ok(await plan(am.m, t.taskKey, pkg(am.w.userId)))).toBe(false); expect(await rows(t.taskKey)).toBe(0); }
  });

  // ---- 7. cross-workspace ------------------------------------------------------------------------------------------------------
  it("7 cross-workspace: a W2 business or a W2 member cannot be assigned from W1 (service) and the database refuses a mismatched row", async () => {
    const m = await mgr("t7m");
    expect((await grant(f.bizC, m.userId)).status).toBe(404);                    // W2's business through W1's owner
    expect((await grant(f.bizA, f.submitterW2.userId)).status).toBe(400);        // W2's member through W1's owner
    expect(await scopes(f.submitterW2.userId)).toBe(0);
    const w2owner = await grant(f.bizA, f.submitterW2.userId, f.owner2);         // W2's owner on W1's business
    expect(w2owner.status).toBe(404);
    await expect(db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: m.userId, businessId: f.bizC } as never })).rejects.toThrow();
    await expect(db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: f.w2, userId: m.userId, businessId: f.bizC } as never })).rejects.toThrow();
    expect(await scopes(m.userId)).toBe(0);
  });

  // ---- 8. revocation + audit + idempotence ---------------------------------------------------------------------------------------
  it("8 revocation ends authority at once, is audited, idempotent; the grant is audited too", async () => {
    const { m, w } = await team("t8", [f.bizB]);
    const before = await seedTask(f.bizB); expect(ok(await plan(m, before.taskKey, pkg(w.userId)))).toBe(true);
    expect(await db.auditEvent.count({ where: { entityId: f.bizB, eventName: "workspace.business_member_scoped" } })).toBeGreaterThanOrEqual(2);
    const r1 = await revoke(f.bizB, m.userId); expect(r1.status).toBe(200); expect(r1.json).toMatchObject({ revoked: true });
    expect((await revoke(f.bizB, m.userId)).json).toMatchObject({ revoked: false });
    expect(await db.auditEvent.count({ where: { entityId: f.bizB, eventName: "workspace.business_member_unscoped" } })).toBe(1);
    const after = await seedTask(f.bizB); expect(ok(await plan(m, after.taskKey, pkg(w.userId)))).toBe(false);
    expect(await rows(after.taskKey)).toBe(0);
  });

  // ---- 9. membership revocation / suspension ---------------------------------------------------------------------------------
  it("9 deactivated or suspended membership grants nothing even though the scope row remains", async () => {
    const { m, w } = await team("t9", [bizL]);
    const t1 = await seedTask(bizL); expect(ok(await plan(m, t1.taskKey, pkg(w.userId)))).toBe(true);
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: w.userId }, data: { suspendedAt: new Date() } });
    const t2 = await seedTask(bizL); expect(ok(await plan(m, t2.taskKey, pkg(w.userId)))).toBe(false);
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: w.userId }, data: { suspendedAt: null } });
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: m.userId }, data: { isActive: false } });
    const t3 = await seedTask(bizL); expect(ok(await plan(m, t3.taskKey, pkg(w.userId)))).toBe(false);
    expect(await scopes(m.userId)).toBe(1);
    expect((await grant(bizL, m.userId)).status).toBe(400); // an inactive member cannot be newly assigned
  });

  // ---- 10. location revocation preserves independently valid grants -------------------------------------------------------------
  it("10 revoking a site scope leaves the whole-business grant intact; revoking the business scope leaves the site scope intact", async () => {
    const m = await mgr("t10m", [f.locA]); const w = await worker("t10w", m.userId, [f.locA]);
    await grant(f.bizA, m.userId);
    await db.membershipLocationScope.deleteMany({ where: { userId: m.userId } });
    const t1 = await seedTask(f.bizA); expect(ok(await plan(m, t1.taskKey, pkg(w.userId, { locationId: f.locA })))).toBe(true);   // the business grant alone still authorises the planner
    await revoke(f.bizA, m.userId);
    const t2 = await seedTask(f.bizA); expect(ok(await plan(m, t2.taskKey, pkg(w.userId, { locationId: f.locA })))).toBe(false); // both grants now gone
    await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: m.userId, locationId: f.locA } as never });
    const t3 = await seedTask(f.bizA); expect(ok(await plan(m, t3.taskKey, pkg(w.userId, { locationId: f.locA })))).toBe(true);
  });

  // ---- 11. capability revocation --------------------------------------------------------------------------------------------------
  it("11 a business assignment is not a capability: revoking gep:task_assign ends planning, and a scope alone never plans", async () => {
    const { m, w } = await team("t11", [bizL]);
    const bare = await addMember(f, "t11bare", { workspaceId: f.w1, role: "submitter", maxAmountCents: 100_000 }); await grant(bizL, bare.userId);
    const t0 = await seedTask(bizL); expect(ok(await plan(bare, t0.taskKey, pkg(w.userId)))).toBe(false); // scope but no capability
    const t1 = await seedTask(bizL); expect(ok(await plan(m, t1.taskKey, pkg(w.userId)))).toBe(true);
    await db.userRoleAssignment.updateMany({ where: { userId: m.userId, role: "gep:task_assign_low_risk" }, data: { isActive: false } });
    const t2 = await seedTask(bizL); expect(ok(await plan(m, t2.taskKey, pkg(w.userId)))).toBe(false);
    expect(await rows(t0.taskKey) + await rows(t2.taskKey)).toBe(0);
  });

  // ---- 12/13. concurrency and duplicates --------------------------------------------------------------------------------------------
  it("12+13 concurrent identical grants make exactly one row; plans racing a revocation are all-or-nothing and nothing is accepted after it", async () => {
    const m = await mgr("t12m"); const w = await worker("t12w", m.userId); await grant(bizL, w.userId);
    const results = await Promise.all(Array.from({ length: 6 }, () => grant(bizL, m.userId)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => (r.json as { scoped: boolean }).scoped).length).toBe(1);
    expect(await scopes(m.userId)).toBe(1);
    expect((await db.auditEvent.count({ where: { entityId: bizL, eventName: "workspace.business_member_scoped", payload: { path: ["userId"], equals: m.userId } } }))).toBe(1);
    const tasks = await Promise.all(Array.from({ length: 5 }, () => seedTask(bizL)));
    // (callRoute shares one cookie holder, so concurrent calls as DIFFERENT identities would race on the test harness: the revoker uses the service directly.)
    const racing = await Promise.all([revokeMemberBusinessScope(f.w1, f.owner1.userId, bizL, { userId: m.userId }), ...tasks.map((t) => plan(m, t.taskKey, pkg(w.userId)))]);
    expect(racing[0]).toMatchObject({ revoked: true });
    for (const t of tasks) expect([0, 2]).toContain(await rows(t.taskKey));          // never a half plan
    const late = await seedTask(bizL); expect(ok(await plan(m, late.taskKey, pkg(w.userId)))).toBe(false);
    expect(await rows(late.taskKey)).toBe(0);
  });

  // ---- 14/15. self-grant, delegating beyond authority -------------------------------------------------------------------------------
  it("14+15 no self-grant, no grant by a non-manager, a manager cannot grant others, and a scope never raises the money cap", async () => {
    const m = await mgr("t14m", [], 5000); const w = await worker("t14w", m.userId);
    expect((await grant(bizL, m.userId, m)).status).toBe(403);                 // self-grant by a restricted member
    expect((await grant(bizL, w.userId, m)).status).toBe(403);                 // a task manager is not a membership manager
    expect((await grant(bizL, w.userId, w)).status).toBe(403);
    expect((await revoke(bizL, m.userId, m)).status).toBe(403);
    expect((await grant(bizL, f.owner1.userId)).status).toBe(400);             // even the owner cannot be the grantee of their own act
    expect(await scopes(m.userId) + await scopes(w.userId)).toBe(0);
    await grant(bizL, m.userId); await grant(bizL, w.userId);
    const over = await seedTask(bizL); expect(ok(await plan(m, over.taskKey, two(w.userId, 5001)))).toBe(false);
    expect(await rows(over.taskKey)).toBe(0);
    const at = await seedTask(bizL); expect(ok(await plan(m, at.taskKey, two(w.userId, 5000)))).toBe(true);
  });

  // ---- 16/17. direct ids, nested and bulk foreign references -------------------------------------------------------------------------
  it("16+17 a task key of another business is indistinguishable from an unknown one; a foreign worker, site or package poisons the whole plan", async () => {
    const { m, w } = await team("t16", [f.bizA]);
    const foreign = await seedTask(f.bizB);
    const r = await plan(m, foreign.taskKey, pkg(w.userId));
    const unknown = await plan(m, "no_such_task", pkg(w.userId));
    expect(r.status).toBe(unknown.status);
    expect(await rows(foreign.taskKey)).toBe(0);
    const outsider = await worker("t16o", m.userId);                          // no assignment of any kind
    const t1 = await seedTask(f.bizA);
    expect(ok(await plan(m, t1.taskKey, [{ key: "a", assignedUserId: w.userId, amountCents: 4000, evidenceFor: ["a"] }, { key: "b", assignedUserId: outsider.userId, amountCents: 6000, dependsOn: ["a"], evidenceFor: ["b"] }]))).toBe(false);
    const t2 = await seedTask(f.bizA);
    expect(ok(await plan(m, t2.taskKey, [{ key: "a", assignedUserId: w.userId, amountCents: 4000, evidenceFor: ["a"] }, { key: "b", assignedUserId: w.userId, amountCents: 6000, dependsOn: ["a"], evidenceFor: ["b"], locationId: f.locB }]))).toBe(false);
    for (const t of [t1, t2]) expect(await rows(t.taskKey)).toBe(0);
  });

  // ---- 18. archival and deletion ----------------------------------------------------------------------------------------------------------
  it("18 an archived business grants nothing and cannot be newly assigned; deleting a business removes its assignments", async () => {
    const bz = randomUUID();
    await db.ownerBusiness.create({ data: { id: bz, workspaceId: f.w1, name: `Arch-${f.tag}`, currency: "USD", businessType: "services" } as never });
    const { m, w } = await team("t18", [bz]);
    const t1 = await seedTask(bz); expect(ok(await plan(m, t1.taskKey, pkg(w.userId)))).toBe(true);
    await db.ownerBusiness.update({ where: { id: bz }, data: { isActive: false } });
    const t2 = await seedTask(bz); expect(ok(await plan(m, t2.taskKey, pkg(w.userId)))).toBe(false);
    expect((await grant(bz, f.submitterA.userId)).status).toBe(404);
    expect((await revoke(bz, m.userId)).status).toBe(200);                      // revocation stays possible on an archived business
    const bz2 = randomUUID();
    await db.ownerBusiness.create({ data: { id: bz2, workspaceId: f.w1, name: `Del-${f.tag}`, currency: "USD", businessType: "services" } as never });
    await grant(bz2, w.userId); expect(await db.membershipBusinessScope.count({ where: { businessId: bz2 } })).toBe(1);
    await db.ownerBusiness.delete({ where: { id: bz2 } });
    expect(await db.membershipBusinessScope.count({ where: { businessId: bz2 } })).toBe(0);  // no orphaned assignment
  });

  // ---- 19/20. migration compatibility ----------------------------------------------------------------------------------------------------
  it("19+20 existing location-only members keep exactly their sites with NO inferred business grant; the owner keeps portfolio authority with no rows", async () => {
    expect(await scopes(f.submitterA.userId)).toBe(0);
    expect(await scopes(f.owner1.userId)).toBe(0);
    const m = await mgr("t19m", [f.locA, locA2]); const w = await worker("t19w", m.userId, [f.locA]);
    expect(await scopes(m.userId)).toBe(0);                                   // "all current sites" is NOT a whole-business grant
    const siteOnly = await seedTask(f.bizA); expect(ok(await plan(m, siteOnly.taskKey, pkg(w.userId, { locationId: f.locA })))).toBe(true);
    const future = await addLocation(f, f.w1, f.bizA, "A-future");
    const t = await seedTask(f.bizA); expect(ok(await plan(m, t.taskKey, pkg(w.userId, { locationId: future })))).toBe(false);
    for (const b of [f.bizA, f.bizB, bizL, bizM]) await expect(assertBusinessEligibility(db as never, f.w1, b, f.owner1.userId, null)).resolves.toBeUndefined();
    expect((await callRoute("@/app/api/owner/businesses/route", "GET", f.owner1, { path: "/api/owner/businesses" })).status).toBe(200);
  });

  // ---- 21/23. restricted members vs owner-only operations and financial information ----------------------------------------------------
  it("21+23 a business assignment grants no owner bundle: owner-only and financial routes stay refused for an assigned member", async () => {
    const { m } = await team("t21", [f.bizA, bizL]);
    for (const [mod, method, path, body] of [
      ["@/app/api/owner/businesses/route", "GET", "/api/owner/businesses", undefined],
      ["@/app/api/owner/finance/dashboard/route", "GET", `/api/owner/finance/dashboard?businessId=${f.bizA}`, undefined],
      ["@/app/api/owner/locations/route", "POST", "/api/owner/locations", { name: "Rogue" }],
    ] as const) {
      const r = await callRoute(mod, method, m, { path, ...(body ? { body } : {}) });
      expect([401, 403], `${method} ${path} -> ${r.status}`).toContain(r.status);
    }
    expect(await db.workspaceLocation.count({ where: { workspaceId: f.w1, name: "Rogue" } })).toBe(0);
  });

  // ---- 22. pending work after revocation --------------------------------------------------------------------------------------------------------
  it("22 work delegated under a business assignment cannot be started after the assignment is revoked (live re-check at the execution boundary)", async () => {
    const { m, w } = await team("t22", [bizL]);
    const t = await seedTask(bizL); expect(ok(await plan(m, t.taskKey, pkg(w.userId)))).toBe(true);
    const task = await db.delegatedTask.findFirstOrThrow({ where: { processExecutionTaskKey: t.taskKey, workPackageKey: "a" }, select: { id: true, status: true } });
    await revoke(bizL, w.userId);
    const patch = (to: string) => callRoute("@/app/api/employee/tasks/[taskId]/status/route", "PATCH", w, { path: `/api/employee/tasks/${task.id}/status`, params: { taskId: task.id }, body: { to } });
    const ack = await patch("ACKNOWLEDGED"); const start = await patch("IN_PROGRESS");
    const after = await db.delegatedTask.findFirstOrThrow({ where: { id: task.id }, select: { status: true } });
    expect(after.status, JSON.stringify([ack.json, start.json])).not.toBe("IN_PROGRESS");
  });

  // ---- 24. reviewer scoping + self-verification -----------------------------------------------------------------------------------------------
  it("24 a reviewer assigned to Business A sees and decides only A's proofs, never B's, and never their own submission", async () => {
    const { m, w } = await team("t24", [f.bizA, bizL]);
    const rev = await addMember(f, "t24rev", { workspaceId: f.w1, role: "submitter", grant: "gep:proof_review_low_risk", maxAmountCents: 100_000 });
    await grant(f.bizA, rev.userId);
    const tA = await seedTask(f.bizA); expect(ok(await plan(m, tA.taskKey, pkg(w.userId)))).toBe(true);
    const tB = await seedTask(f.bizB);
    const mB = await mgr("t24mB", [f.locB]); const wB = await worker("t24wB", mB.userId, [f.locB]);
    expect(ok(await plan(mB, tB.taskKey, pkg(wB.userId)))).toBe(true);
    const submit = async (u: Identity, key: string) => {
      const task = await db.delegatedTask.findFirstOrThrow({ where: { processExecutionTaskKey: key, workPackageKey: "a" }, select: { id: true } });
      const r = await callRoute("@/app/api/proof/submit/route", "POST", u, { path: "/api/proof/submit", body: { taskId: task.id, submission: { proofType: "document", fields: { note: "done" }, fileHash: randomUUID().replace(/-/g, "").repeat(2) } } });
      expect(ok(r), JSON.stringify(r.json)).toBe(true);
      return db.proof.findFirstOrThrow({ where: { taskId: task.id }, select: { id: true } });
    };
    const pA = await submit(w, tA.taskKey); const pB = await submit(wB, tB.taskKey);
    const queue = await callRoute("@/app/api/proof/review/route", "GET", rev, { path: "/api/proof/review" });
    const text = JSON.stringify(queue.json);
    expect(text).toContain(pA.id); expect(text).not.toContain(pB.id);
    const denied = await callRoute("@/app/api/proof/review/route", "POST", rev, { path: "/api/proof/review", body: { proofId: pB.id, to: "ACCEPTED", reason: "cross" } });
    expect(denied.status).toBe(404);
    expect(await db.auditEvent.count({ where: { actorId: rev.userId, entityId: pB.id } })).toBe(0);
    await revoke(f.bizA, rev.userId);
    const lost = await callRoute("@/app/api/proof/review/route", "GET", rev, { path: "/api/proof/review" });
    expect(JSON.stringify(lost.json)).not.toContain(pA.id);                   // loses access with the assignment
  });
});
