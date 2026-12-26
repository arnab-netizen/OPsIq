/**
 * A-08 same-business cross-location isolation and revoked-assignment acceptance (genuine restricted identities, real sessions,
 * real policy, real routes). Business A has two sites (A1, A2); W2 is an independent workspace.
 *   supA        gep:task_assign_low_risk, site A1, money cap, reports: workerA1 (A1), workerA2 (A2)
 *   workerA1/A2 submitters scoped to one site each
 * Business-level restriction exists only through site scopes (a site belongs to one business) and reporting lines: there is
 * no separate per-member business assignment table. That is recorded as a requirement/implementation observation, not invented.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/location-revocation.db.test.ts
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

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] cross-location isolation and revoked assignments", () => {
  let f: Fixture; let locA2: string;
  let supA: Identity, workerA1: Identity, workerA2: Identity, outsiderW2: Identity;
  const seedTask = (businessId: string) => {
    const taskKey = `rv_${randomUUID().slice(0, 8)}`;
    return db.processExecutionTask.create({ data: {
      id: randomUUID(), workspaceId: f.w1, businessId, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "gap",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["a", "b"], evidenceRefs: [],
      completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Fix it", severity: "MEDIUM", priorityRank: 2,
      costEstimate: 100, updatedAt: new Date() } as never });
  };
  const plan = (a: string, b: string) => [
    { key: "a", assignedUserId: a, amountCents: 4000, evidenceFor: ["a"] },
    { key: "b", assignedUserId: b, amountCents: 6000, dependsOn: ["a"], evidenceFor: ["b"] },
  ];
  const post = (as: Identity | null, taskKey: string, packages: unknown) => callRoute(WB, "POST", as, { path: P, body: { taskKey, packages } });
  const rowsFor = (taskKey: string) => db.delegatedTask.findMany({ where: { processExecutionTaskKey: taskKey }, select: { id: true, assignedUserId: true } });
  /** A refusal is an HTTP error OR the route's documented domain refusal `{ ok: false }` (the worker page treats both as failure). */
  const refused = (r: { status: number; json: Record<string, unknown> | null }) => r.status >= 400 || r.json?.ok === false;
  const submit = (as: Identity | null, taskId: string) => callRoute("@/app/api/proof/submit/route", "POST", as, { path: "/api/proof/submit", body: { taskId, submission: { proofType: "PHOTO", fields: {}, fileHash: randomUUID() } } });

  beforeAll(async () => {
    f = await buildFixture();
    locA2 = await addLocation(f, f.w1, f.bizA, "A2-site");
    supA = await addMember(f, "supA", { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: [f.locA], maxAmountCents: 100_000 });
    workerA1 = await addMember(f, "workerA1", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: supA.userId, maxAmountCents: 100_000 });
    workerA2 = await addMember(f, "workerA2", { workspaceId: f.w1, role: "submitter", locationIds: [locA2], managerId: supA.userId, maxAmountCents: 100_000 });
    outsiderW2 = f.submitterW2;
  }, 90_000);
  afterAll(async () => { await f?.cleanup(); });

  it("same business, other site: a worker lists only their own tasks and cannot submit proof on a colleague's task", async () => {
    const t = await seedTask(f.bizA);
    expect((await post(supA, t.taskKey, plan(workerA1.userId, workerA2.userId))).status).toBeLessThan(300);
    const rows = await rowsFor(t.taskKey);
    const a1 = rows.find((r) => r.assignedUserId === workerA1.userId)!; const a2 = rows.find((r) => r.assignedUserId === workerA2.userId)!;
    const list = await callRoute("@/app/api/employee/tasks/route", "GET", workerA2, { path: "/api/employee/tasks" });
    expect(JSON.stringify(list.json)).not.toContain(a1.id);
    const before = await db.proof.findMany({ where: { taskId: a1.id }, select: { id: true, status: true, submittedByUserId: true } });
    const bad = await submit(workerA2, a1.id);
    expect(refused(bad), JSON.stringify(bad)).toBe(true);
    expect(await db.proof.findMany({ where: { taskId: a1.id }, select: { id: true, status: true, submittedByUserId: true } })).toEqual(before);
    expect(refused(await submit(outsiderW2, a1.id))).toBe(true); // other workspace
    expect(a2.id).toBeTruthy();
  });

  it("revoked workspace membership: the assignee can no longer list or submit", async () => {
    const t = await seedTask(f.bizA);
    await post(supA, t.taskKey, plan(workerA1.userId, workerA1.userId));
    const mine = (await rowsFor(t.taskKey))[0];
    const w = await addMember(f, "revokedLater", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: supA.userId, maxAmountCents: 100_000 });
    const t2 = await seedTask(f.bizA);
    expect((await post(supA, t2.taskKey, plan(w.userId, w.userId))).status).toBeLessThan(300);
    const row = (await rowsFor(t2.taskKey))[0];
    expect((await callRoute("@/app/api/employee/tasks/route", "GET", w, { path: "/api/employee/tasks" })).status).toBe(200);
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: w.userId }, data: { isActive: false, removedAt: new Date() } });
    expect((await callRoute("@/app/api/employee/tasks/route", "GET", w, { path: "/api/employee/tasks" })).status).toBeGreaterThanOrEqual(401);
    expect(refused(await submit(w, row.id))).toBe(true);
    expect(mine.id).toBeTruthy();
  });

  it("revoked site scope on the assignee: a NEW plan naming them is refused and writes nothing", async () => {
    const w = await addMember(f, "siteRevoked", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: supA.userId, maxAmountCents: 100_000 });
    const t = await seedTask(f.bizA);
    expect((await post(supA, t.taskKey, plan(w.userId, w.userId))).status).toBeLessThan(300);
    await db.membershipLocationScope.deleteMany({ where: { userId: w.userId } });
    const t2 = await seedTask(f.bizA);
    const r = await post(supA, t2.taskKey, plan(w.userId, w.userId));
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await rowsFor(t2.taskKey)).toHaveLength(0);
  });

  it("reporting line removed: the supervisor can no longer assign to the former report", async () => {
    const w = await addMember(f, "lineRemoved", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: supA.userId, maxAmountCents: 100_000 });
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: w.userId }, data: { managerId: null } });
    const t = await seedTask(f.bizA);
    const r = await post(supA, t.taskKey, plan(w.userId, w.userId));
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await rowsFor(t.taskKey)).toHaveLength(0);
  });

  it("changed capability and authority: a revoked grant and a lowered cap each refuse the next plan; no rows are written", async () => {
    const sup = await addMember(f, "supCap", { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: [f.locA], maxAmountCents: 100_000 });
    const w = await addMember(f, "wCap", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: sup.userId, maxAmountCents: 100_000 });
    const ok = await seedTask(f.bizA);
    expect((await post(sup, ok.taskKey, plan(w.userId, w.userId))).status).toBeLessThan(300);
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: sup.userId }, data: { authorityLimits: { maxAmountCents: 1000 } } });
    const capped = await seedTask(f.bizA);
    expect((await post(sup, capped.taskKey, plan(w.userId, w.userId))).status).toBeGreaterThanOrEqual(400);
    expect(await rowsFor(capped.taskKey)).toHaveLength(0);
    await db.userRoleAssignment.updateMany({ where: { userId: sup.userId }, data: { isActive: false } });
    const revoked = await seedTask(f.bizA);
    expect([401, 403]).toContain((await post(sup, revoked.taskKey, plan(w.userId, w.userId))).status);
    expect(await rowsFor(revoked.taskKey)).toHaveLength(0);
  });

  it("concurrent revocation: with the grant revoked mid-burst, every row written belongs to a request that was accepted, none to a refused one, and later calls are refused", async () => {
    const sup = await addMember(f, "supRace", { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: [f.locA], maxAmountCents: 100_000 });
    const w = await addMember(f, "wRace", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: sup.userId, maxAmountCents: 100_000 });
    const tasks = await Promise.all(Array.from({ length: 8 }, () => seedTask(f.bizA)));
    const calls = tasks.map((t, i) => (async () => {
      if (i === 4) await db.userRoleAssignment.updateMany({ where: { userId: sup.userId }, data: { isActive: false } });
      return { key: t.taskKey, status: (await post(sup, t.taskKey, plan(w.userId, w.userId))).status };
    })());
    const results = await Promise.all(calls);
    for (const r of results) {
      const n = (await rowsFor(r.key)).length;
      if (r.status < 300) expect(n).toBe(2); else expect(n, `${r.key} refused with ${r.status} but wrote ${n} rows`).toBe(0);
    }
    const after = await seedTask(f.bizA);
    expect([401, 403]).toContain((await post(sup, after.taskKey, plan(w.userId, w.userId))).status);
    expect(await rowsFor(after.taskKey)).toHaveLength(0);
  });

  it("refused attempts leave security audit evidence intact (audit rows are never removed by a refusal)", async () => {
    const before = await db.auditEvent.count({ where: { workspaceId: f.w1 } });
    const t = await seedTask(f.bizA);
    await post(workerA1, t.taskKey, plan(workerA1.userId, workerA1.userId)); // no grant
    expect(await db.auditEvent.count({ where: { workspaceId: f.w1 } })).toBeGreaterThanOrEqual(before);
    expect(await rowsFor(t.taskKey)).toHaveLength(0);
  });
});
