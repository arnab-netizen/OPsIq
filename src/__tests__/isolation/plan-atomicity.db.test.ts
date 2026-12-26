/**
 * A08-F07: a multi-package work breakdown is ATOMIC. A rejected submission (invalid first, middle or last package, or authority
 * changed concurrently) leaves no work order, assigned task, proof requirement, audit event or visibility to any assignee, the
 * source task stays untouched, and an identical retry of a committed plan is idempotent (duplicate delivery creates nothing new).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/plan-atomicity.db.test.ts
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

const WB = "@/app/api/supervisor/work-breakdown/route";
const P = "/api/supervisor/work-breakdown";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] A08-F07 work-breakdown atomicity", () => {
  let f: Fixture; let sup: Identity, w1: Identity, w2: Identity, w3: Identity, outOfLine: Identity;
  const seedTask = () => {
    const taskKey = `at_${randomUUID().slice(0, 8)}`;
    return db.processExecutionTask.create({ data: {
      id: randomUUID(), workspaceId: f.w1, businessId: f.bizA, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "gap",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["a", "b", "c"], evidenceRefs: [],
      completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Fix it", severity: "MEDIUM", priorityRank: 2,
      costEstimate: 90, updatedAt: new Date() } as never });
  };
  const three = (a: string, b: string, c: string) => [
    { key: "a", assignedUserId: a, amountCents: 3000, evidenceFor: ["a"] },
    { key: "b", assignedUserId: b, amountCents: 3000, dependsOn: ["a"], evidenceFor: ["b"] },
    { key: "c", assignedUserId: c, amountCents: 3000, dependsOn: ["b"], evidenceFor: ["c"] },
  ];
  const post = (as: Identity, taskKey: string, packages: unknown) => callRoute(WB, "POST", as, { path: P, body: { taskKey, packages } });
  const footprint = async (taskKey: string, users: string[]) => ({
    tasks: await db.delegatedTask.count({ where: { processExecutionTaskKey: taskKey } }),
    workOrders: await db.workOrder.count({ where: { workspaceId: f.w1 } }),
    proofReqs: await db.proofRequirement.count({ where: { workspaceId: f.w1 } }),
    proofs: await db.proof.count({ where: { workspaceId: f.w1 } }),
    assignedAudit: await db.auditEvent.count({ where: { workspaceId: f.w1, eventName: "TASK_ASSIGNED" as never } }).catch(() => -1),
    visible: await db.delegatedTask.count({ where: { workspaceId: f.w1, assignedUserId: { in: users } } }),
  });

  beforeAll(async () => {
    f = await buildFixture();
    sup = await addMember(f, "supAt", { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: [f.locA], maxAmountCents: 100_000 });
    const mk = (l: string, extra: Record<string, unknown> = {}) => addMember(f, l, { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: sup.userId, maxAmountCents: 100_000, ...extra });
    w1 = await mk("at1"); w2 = await mk("at2"); w3 = await mk("at3");
    outOfLine = await addMember(f, "atOut", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], maxAmountCents: 100_000 }); // no reporting line to sup
  }, 90_000);
  afterAll(async () => { await f?.cleanup(); });

  for (const [label, pick] of [
    ["first", (o: string) => [o, w2.userId, w3.userId]], ["middle", (o: string) => [w1.userId, o, w3.userId]], ["final", (o: string) => [w1.userId, w2.userId, o]],
  ] as const) {
    it(`an invalid ${label} package (assignee outside the reporting line) rolls back the whole submission`, async () => {
      const t = await seedTask();
      const users = [w1.userId, w2.userId, w3.userId, outOfLine.userId];
      const before = await footprint(t.taskKey, users);
      const r = await post(sup, t.taskKey, three(...(pick(outOfLine.userId) as [string, string, string])));
      expect(r.status).toBeGreaterThanOrEqual(400); expect(r.status).toBeLessThan(500);
      expect(await footprint(t.taskKey, users)).toEqual(before);
      expect((await db.processExecutionTask.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("PROPOSED");
    });
  }

  it("money beyond the assignee's own authority in the final package rolls back; fixing the cause then succeeds from a clean state", async () => {
    const poor = await addMember(f, "atPoor", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: sup.userId, maxAmountCents: 100 });
    const t = await seedTask();
    const users = [w1.userId, w2.userId, poor.userId];
    const before = await footprint(t.taskKey, users);
    expect((await post(sup, t.taskKey, three(w1.userId, w2.userId, poor.userId))).status).toBeGreaterThanOrEqual(400);
    expect(await footprint(t.taskKey, users)).toEqual(before);
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: poor.userId }, data: { authorityLimits: { maxAmountCents: 100_000 } } });
    const ok = await post(sup, t.taskKey, three(w1.userId, w2.userId, poor.userId));
    expect(ok.status, JSON.stringify(ok.json)).toBeLessThan(300);
    expect((await footprint(t.taskKey, users)).tasks).toBe(3);
    expect(await db.workOrder.count({ where: { workspaceId: f.w1, status: "ACTIVE" } })).toBeGreaterThanOrEqual(1);
  });

  it("duplicate delivery of a committed plan creates nothing new; a changed payload is refused without side effects", async () => {
    const t = await seedTask(); const users = [w1.userId, w2.userId, w3.userId];
    const body = three(w1.userId, w2.userId, w3.userId);
    expect((await post(sup, t.taskKey, body)).status).toBeLessThan(300);
    const once = await footprint(t.taskKey, users);
    expect((await post(sup, t.taskKey, body)).status).toBeLessThan(300);
    expect(await footprint(t.taskKey, users)).toEqual(once);
    expect((await post(sup, t.taskKey, [{ ...body[0], title: "changed" }, body[1], body[2]])).status).toBeGreaterThanOrEqual(400);
    expect(await footprint(t.taskKey, users)).toEqual(once);
  });

  it("concurrent identical submissions and a concurrent authority change never leave a partial plan", async () => {
    const t = await seedTask(); const users = [w1.userId, w2.userId, w3.userId];
    const body = three(w1.userId, w2.userId, w3.userId);
    const res = await Promise.all([post(sup, t.taskKey, body), post(sup, t.taskKey, body), post(sup, t.taskKey, body)]);
    const n = (await footprint(t.taskKey, users)).tasks;
    expect([0, 3]).toContain(n); // all or nothing, never 1 or 2
    expect(res.some((r) => r.status < 300)).toBe(true);
    const t2 = await seedTask();
    const [r2] = await Promise.all([post(sup, t2.taskKey, body), db.workspaceMembership.updateMany({ where: { workspaceId: f.w1, userId: w3.userId }, data: { suspendedAt: new Date() } })]);
    const n2 = (await footprint(t2.taskKey, users)).tasks;
    expect([0, 3]).toContain(n2);
    if (r2.status >= 300) expect(n2).toBe(0);
  });
});
