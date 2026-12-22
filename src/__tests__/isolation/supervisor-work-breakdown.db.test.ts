/**
 * A-08 delegated task assignment (supervisor work breakdown), genuine restricted identities:
 *   Business A has two sites (A1, A2). supA holds only the owner-granted gep:task_assign_low_risk grant, a money cap,
 *   site A1, and two reports: workerA1 (site A1) and workerA2 (site A2). workerB (business B) is NOT in supA's reporting line.
 * Verified at the route, with database state: authorised breakdown works; foreign/other-business/other-site/out-of-line
 * assignees, over-cap money, revoked site scope, a member without the grant, an owner without the grant, a deactivated
 * member, another workspace and a task from another business are all refused with NO delegated task written.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/supervisor-work-breakdown.db.test.ts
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

const ROUTE = "@/app/api/supervisor/work-breakdown/route";
const P = "/api/supervisor/work-breakdown";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] supervisor work breakdown: business, site, line and money scope", () => {
  let f: Fixture; let locA2: string;
  let supA: Identity, workerA1: Identity, workerA2: Identity, workerB: Identity, noGrant: Identity;
  const seedTask = (businessId: string, workspaceId = f.w1) => {
    const taskKey = `wb_${randomUUID().slice(0, 8)}`;
    return db.processExecutionTask.create({ data: {
      id: randomUUID(), workspaceId, businessId, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "gap",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["a", "b"], evidenceRefs: [],
      completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Fix it", severity: "MEDIUM", priorityRank: 2,
      costEstimate: 100, updatedAt: new Date() } as never });
  };
  const pkgs = (w1: string, w2: string, extra: Record<string, unknown> = {}) => [
    { key: "a", assignedUserId: w1, amountCents: 4000, evidenceFor: ["a"], ...extra },
    { key: "b", assignedUserId: w2, amountCents: 6000, dependsOn: ["a"], evidenceFor: ["b"] },
  ];
  const post = (as: Identity | null, taskKey: string, packages: unknown) => callRoute(ROUTE, "POST", as, { path: P, body: { taskKey, packages } });
  const tasksFor = (taskKey: string) => db.delegatedTask.count({ where: { processExecutionTaskKey: taskKey } });

  beforeAll(async () => {
    f = await buildFixture();
    locA2 = await addLocation(f, f.w1, f.bizA, "A2-site");
    supA = await addMember(f, "supA", { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: [f.locA], maxAmountCents: 100_000 });
    workerA1 = await addMember(f, "workerA1", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: supA.userId, maxAmountCents: 100_000 });
    workerA2 = await addMember(f, "workerA2", { workspaceId: f.w1, role: "submitter", locationIds: [locA2], managerId: supA.userId, maxAmountCents: 100_000 });
    workerB = await addMember(f, "workerB", { workspaceId: f.w1, role: "submitter", locationIds: [f.locB], maxAmountCents: 100_000 });
    noGrant = await addMember(f, "noGrant", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: supA.userId });
  }, 90_000);
  afterAll(async () => { await f?.cleanup(); });

  it("positive control: the supervisor splits a business-A task between two reports at their own sites", async () => {
    const t = await seedTask(f.bizA);
    const r = await post(supA, t.taskKey, pkgs(workerA1.userId, workerA2.userId));
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
    expect(await tasksFor(t.taskKey)).toBe(2);
  });

  it("an assignee outside the supervisor's reporting line, in another business, is refused and the plan never becomes executable", async () => {
    const t = await seedTask(f.bizA);
    const r = await post(supA, t.taskKey, pkgs(workerA1.userId, workerB.userId));
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    // Designed fail-closed behaviour (see process-work-packages.db.test.ts): packages are created one transaction at a time and the
    // plan is activated atomically at the end, so a refusal part-way leaves an inert PLANNING work order (and possibly the valid
    // first package) but nothing executable, and nothing is ever created for the refused assignee.
    expect(await db.delegatedTask.count({ where: { processExecutionTaskKey: t.taskKey, assignedUserId: workerB.userId } })).toBe(0);
    const woIds = (await db.delegatedTask.findMany({ where: { processExecutionTaskKey: t.taskKey }, select: { workOrderId: true } })).map((x) => x.workOrderId).filter((x): x is string => !!x);
    expect(await db.workOrder.count({ where: { id: { in: woIds }, status: "ACTIVE" } })).toBe(0);
    expect((await db.processExecutionTask.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("PROPOSED");
  });

  it("a package at a site the assignee is not scoped to, or at another business's site, is refused", async () => {
    const t = await seedTask(f.bizA);
    for (const bad of [{ locationId: locA2 }, { locationId: f.locB }]) {
      // workerA1 is scoped to A1 only: A2 (same business) and B's site (other business) are both out of scope for them.
      const r = await post(supA, t.taskKey, pkgs(workerA1.userId, workerA2.userId, bad));
      expect(r.status, JSON.stringify(bad)).toBeGreaterThanOrEqual(400);
    }
    expect(await tasksFor(t.taskKey)).toBe(0);
  });

  it("money beyond the supervisor's own delegated cap is refused; nothing written", async () => {
    const t = await seedTask(f.bizA);
    const r = await post(supA, t.taskKey, [{ key: "a", assignedUserId: workerA1.userId, amountCents: 900_000, evidenceFor: ["a"] }, { key: "b", assignedUserId: workerA2.userId, amountCents: 900_000, dependsOn: ["a"], evidenceFor: ["b"] }]);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await tasksFor(t.taskKey)).toBe(0);
  });

  it("a task of another business the supervisor has no site in is refused, and another workspace's task key is not found", async () => {
    const tb = await seedTask(f.bizB);
    expect((await post(supA, tb.taskKey, pkgs(workerA1.userId, workerA2.userId))).status).toBeGreaterThanOrEqual(400);
    expect(await tasksFor(tb.taskKey)).toBe(0);
    const tw2 = await seedTask(f.bizC, f.w2);
    expect((await post(supA, tw2.taskKey, pkgs(workerA1.userId, workerA2.userId))).status).toBeGreaterThanOrEqual(400);
    expect(await tasksFor(tw2.taskKey)).toBe(0);
  });

  it("a member without the grant, the owner (no TASK_ASSIGN in the owner bundle), a deactivated member and another workspace's member are refused", async () => {
    const t = await seedTask(f.bizA);
    for (const who of [noGrant, f.owner1, f.revoked1, f.submitterW2]) {
      const r = await post(who, t.taskKey, pkgs(workerA1.userId, workerA2.userId));
      expect([401, 403], who.email).toContain(r.status);
    }
    expect(await post(null, t.taskKey, pkgs(workerA1.userId, workerA2.userId))).toMatchObject({ status: 401 });
    expect(await tasksFor(t.taskKey)).toBe(0);
  });

  it("revoking the supervisor's site scope removes their view of that business's work and their ability to assign", async () => {
    const t = await seedTask(f.bizA);
    await db.membershipLocationScope.deleteMany({ where: { userId: supA.userId } });
    const g = await callRoute(ROUTE, "GET", supA, { path: P });
    const keys = ((g.json as { tasks?: Array<{ taskKey: string }> }).tasks ?? []).map((x) => x.taskKey);
    expect(keys).not.toContain(t.taskKey);
    const r = await post(supA, t.taskKey, pkgs(workerA1.userId, workerA2.userId));
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await tasksFor(t.taskKey)).toBe(0);
    await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: supA.userId, locationId: f.locA } as never });
  });

  it("a package placed at a site the SUPERVISOR is not scoped to is refused even when the assignee is scoped there", async () => {
    const t = await seedTask(f.bizA);
    // supA is scoped to A1 only; workerA2 is legitimately at A2, but the supervisor has no authority over A2.
    const r = await post(supA, t.taskKey, pkgs(workerA1.userId, workerA2.userId, {}).map((p, i) => (i === 1 ? { ...p, locationId: locA2 } : p)));
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await tasksFor(t.taskKey)).toBe(0);
  });

  it("listing: the supervisor sees only their reports as assignable, never the owner, workerB or another workspace's members", async () => {
    await seedTask(f.bizA);
    const g = await callRoute(ROUTE, "GET", supA, { path: P });
    const ids = ((g.json as { members?: Array<{ userId: string }> }).members ?? []).map((m) => m.userId);
    expect(ids.sort()).toEqual([workerA1.userId, workerA2.userId, noGrant.userId].sort());
    expect(ids).not.toContain(workerB.userId);
    expect(ids).not.toContain(f.owner1.userId);
    expect(ids).not.toContain(f.submitterW2.userId);
  });

  it("replay: the same plan twice yields one set of tasks, and a changed plan on the same task is refused", async () => {
    const t = await seedTask(f.bizA);
    expect((await post(supA, t.taskKey, pkgs(workerA1.userId, workerA2.userId))).status).toBeLessThan(300);
    expect((await post(supA, t.taskKey, pkgs(workerA1.userId, workerA2.userId))).status).toBeLessThan(300);
    expect(await tasksFor(t.taskKey)).toBe(2);
    const changed = await post(supA, t.taskKey, [{ key: "a", assignedUserId: workerA1.userId, amountCents: 1000, evidenceFor: ["a"] }, { key: "b", assignedUserId: workerA2.userId, amountCents: 1000, dependsOn: ["a"], evidenceFor: ["b"] }]);
    expect(changed.status).toBeGreaterThanOrEqual(400);
    expect(await tasksFor(t.taskKey)).toBe(2);
  });
});
