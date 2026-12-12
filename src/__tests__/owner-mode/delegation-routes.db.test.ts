// @vitest-environment node
/** Real route handlers + real Postgres: delegate, reassign and reporting-line routes enforce capability, validation and the service guards end to end. */
import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { ROLES } from "@/domain/constants/roles";

let actor = randomUUID(), wsId = randomUUID(), wsRole = "owner";
vi.mock("@/services/auth", () => {
  const user = () => ({ id: actor, email: "t@example.com", name: "T", isActive: true });
  const policy = () => ({ userId: actor, roles: [{ role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: wsId }], engagementMemberships: [], workspaceRole: wsRole });
  return {
    getSessionFact: vi.fn(async () => ({ valid: true, session: { user: user(), sessionId: "s", expiresAt: new Date(Date.now() + 86400000) } })),
    getSession: vi.fn(async () => ({ user: user(), sessionId: "s", expiresAt: new Date(Date.now() + 86400000) })),
    getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: policy() })),
    getPolicyContext: vi.fn(async () => policy()),
  };
});
const req = (url: string, method: string, body: unknown) => new NextRequest(`https://example.com${url}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] delegation routes", () => {
  it("delegate, reassign and reporting-line routes work end to end and refuse bad input", async () => {
    const [owner, sup, w1, w2] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID();
    for (const [u, n] of [[owner, "o"], [sup, "s"], [w1, "a"], [w2, "b"]] as const)
      await db.user.create({ data: { id: u, email: `rt-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "RT", slug: `rt-${ws.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 100000 } },
      { userId: w1, workspaceId: ws, role: "submitter", authorityLimits: { maxAmountCents: 100000 } }, { userId: w2, workspaceId: ws, role: "submitter", authorityLimits: { maxAmountCents: 100000 } },
    ] });
    const key = `rt_${randomUUID().slice(0, 8)}`;
    await db.processExecutionTask.create({ data: { id: randomUUID(), workspaceId: ws, taskKey: key, sourceFamily: "OPERATIONS", sourceFindingKey: "f", executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["x"], evidenceRefs: [], completionCriteria: "c", reassessmentTrigger: "r", riskIfIgnored: "k", ownerVisibleSummary: "Do the thing", severity: "LOW", priorityRank: 3, updatedAt: new Date() } as never });
    actor = owner; wsId = ws; wsRole = "owner";
    const delegate = (await import("@/app/api/owner/process-execution/delegate/route")).POST;
    const reassign = (await import("@/app/api/owner/tasks/[taskId]/reassign/route")).POST;
    const manager = (await import("@/app/api/owner/members/[userId]/manager/route")).PUT;
    const ctx = (p: Record<string, string> = {}) => ({ params: Promise.resolve(p) });

    expect((await delegate(req("/x", "POST", { action: "delegate", taskKey: key }), ctx())).status).toBe(400); // invalid body
    const d1 = await delegate(req("/x", "POST", { action: "delegate", taskKey: key, assignedUserId: w1 }), ctx());
    expect(d1.status).toBe(201);
    const task = await d1.json() as { taskId: string };
    expect((await delegate(req("/x", "POST", { action: "delegate", taskKey: key, assignedUserId: w1 }), ctx())).status).toBe(200); // idempotent
    expect((await delegate(req("/x", "POST", { action: "finalize", delegatedTaskId: task.taskId }), ctx())).status).toBe(409); // not approved complete

    expect((await reassign(req("/x", "POST", { newAssigneeId: w2, reason: "" }), ctx({ taskId: task.taskId }))).status).toBe(400);
    expect((await reassign(req("/x", "POST", { newAssigneeId: w2, reason: "w1 away" }), ctx({ taskId: "not-a-uuid" }))).status).toBe(400);
    expect((await reassign(req("/x", "POST", { newAssigneeId: w2, reason: "w1 away" }), ctx({ taskId: task.taskId }))).status).toBe(200);
    expect((await db.delegatedTask.findFirstOrThrow({ where: { id: task.taskId } })).assignedUserId).toBe(w2);

    expect((await manager(req("/x", "PUT", { managerId: sup }), ctx({ userId: w2 }))).status).toBe(200);
    expect((await manager(req("/x", "PUT", { managerId: w2 }), ctx({ userId: sup }))).status).toBe(400); // w2 already reports to sup: a loop
    expect((await manager(req("/x", "PUT", { managerId: sup }), ctx({ userId: sup }))).status).toBeGreaterThanOrEqual(400);
    expect((await db.workspaceMembership.findFirstOrThrow({ where: { workspaceId: ws, userId: w2 } })).managerId).toBe(sup);
  });
});
