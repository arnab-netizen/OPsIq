// @vitest-environment node
/** Approval requests: the decision class comes from the owner-made assignment (never the caller); requests are requester-specific and atomic. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createApproval } from "@/services/owner-mode/approval-resolution.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] approval request authority", () => {
  it("derives the class from the assignment and scopes idempotency per requester", async () => {
    const [owner, w1, w2, w3] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID();
    for (const [u, n] of [[owner, "o"], [w1, "1"], [w2, "2"], [w3, "3"]] as const)
      await db.user.create({ data: { id: u, email: `ara-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "ARA", slug: `ara-${ws.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: w1, workspaceId: ws, role: "submitter" }, { userId: w2, workspaceId: ws, role: "submitter" },
      { userId: w3, workspaceId: ws, role: "submitter", isActive: false },
    ] });
    const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "B", businessType: "generic_local_service", createdBy: owner } });
    await db.ownerActionAssignment.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz.id, idempotencyKey: randomUUID(), actionId: "act-1", actionDomain: "OPERATIONS", assignedTo: w1, assignedById: owner, createdBy: owner, updatedAt: new Date() } as never });

    // class comes from the assignment; amount is recorded as declared
    const a = await createApproval({ workspaceId: ws, actorId: w1, idempotencyKey: "k1", businessId: biz.id, actionId: "act-1", amountCents: 0 });
    expect(a.actionDomain).toBe("OPERATIONS");
    // a caller-claimed class that contradicts the assignment is refused
    await expect(createApproval({ workspaceId: ws, actorId: w1, idempotencyKey: "k2", businessId: biz.id, actionId: "act-1", actionDomain: "FINANCE", amountCents: 0 })).rejects.toThrow(/cannot be overridden/);
    // not assigned to the requester / no action named / unknown action / inactive member: forbidden
    await expect(createApproval({ workspaceId: ws, actorId: w2, idempotencyKey: "k3", businessId: biz.id, actionId: "act-1", amountCents: 0 })).rejects.toThrow(/not assigned/);
    await expect(createApproval({ workspaceId: ws, actorId: w1, idempotencyKey: "k4", businessId: biz.id, amountCents: 0 })).rejects.toThrow(/name the assigned action/);
    await expect(createApproval({ workspaceId: ws, actorId: w1, idempotencyKey: "k5", businessId: biz.id, actionId: "act-unknown", actionDomain: "OPERATIONS", amountCents: 0 })).rejects.toThrow(/not assigned/);
    await expect(createApproval({ workspaceId: ws, actorId: w3, idempotencyKey: "k6", businessId: biz.id, actionId: "act-1", amountCents: 0 })).rejects.toThrow(/active member/);
    // idempotency: same requester replays; another requester with the same key conflicts and learns nothing
    const again = await createApproval({ workspaceId: ws, actorId: w1, idempotencyKey: "k1", businessId: biz.id, actionId: "act-1", amountCents: 0 });
    expect(again.id).toBe(a.id);
    await expect(createApproval({ workspaceId: ws, actorId: owner, idempotencyKey: "k1", businessId: biz.id, actionId: "act-1", amountCents: 0 })).rejects.toThrow(/already in use/);
    // creation and its audit event commit together
    const events = await db.auditEvent.count({ where: { workspaceId: ws, entityId: a.id } });
    expect(events).toBe(1);
    // no decision-class override even for an owner-reserved unassigned action: it stays reserved (null)
    const ownerReq = await createApproval({ workspaceId: ws, actorId: owner, idempotencyKey: "k7", businessId: biz.id, actionId: "act-free", actionDomain: "OPERATIONS" });
    expect(ownerReq.actionDomain).toBeNull();
  });
});
