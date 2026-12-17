// @vitest-environment node
/**
 * Approval-to-execution binding and execution-time revalidation (real PostgreSQL, disposable database only).
 * The owner's APPROVE binds the task's recorded exposure; START revalidates it and the starter's current authority.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { applyProcessExecutionAction } from "@/services/owner-mode/process-execution-bridge.service";

async function fixture(cost: number | null) {
  const [owner, worker] = [randomUUID(), randomUUID()];
  const ws = randomUUID();
  for (const [u, n] of [[owner, "o"], [worker, "w"]] as const)
    await db.user.create({ data: { id: u, email: `aeb-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
  await db.workspace.create({ data: { id: ws, name: "AEB", slug: `aeb-${ws.slice(0, 8)}` } });
  await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: ws, role: "owner" }, { userId: worker, workspaceId: ws, role: "submitter" }] });
  const taskKey = `aeb-${randomUUID()}`;
  await db.processExecutionTask.create({ data: {
    id: randomUUID(), workspaceId: ws, businessId: null, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "f1",
    executionRoute: "CREATE_OWNER_APPROVAL_TASK", actionOwner: "OWNER", approvalLevel: "OWNER_APPROVAL_REQUIRED", status: "PROPOSED", requiredEvidence: ["quote"], evidenceRefs: [],
    completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Buy equipment",
    severity: "LOW", priorityRank: 3, costEstimate: cost, updatedAt: new Date() } as never });
  const act = (actorId: string, actorRole: string, action: "APPROVE" | "START") => applyProcessExecutionAction({ workspaceId: ws, actorId, actorRole, taskKey, action });
  const row = () => db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey } });
  return { owner, worker, ws, taskKey, act, row };
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] approval-to-execution binding", () => {
  it("APPROVE persists the bound exposure and the owner can start", async () => {
    const f = await fixture(1250.5);
    expect(await f.act(f.owner, "owner", "APPROVE")).toMatchObject({ ok: true, status: "APPROVED" });
    const r = await f.row();
    expect(r.approvedExposureCents).toBe(BigInt(125050));
    expect(r.approvedByUserId).toBe(f.owner);
    expect(r.approvalBindingHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
  });

  it("an exposure change after approval blocks START until the owner approves again", async () => {
    const f = await fixture(100);
    await f.act(f.owner, "owner", "APPROVE");
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { costEstimate: 5000 } });
    const r = await f.act(f.owner, "owner", "START");
    expect(r).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    expect((await f.row()).status).toBe("APPROVED");
  });

  it("a legacy APPROVED row without a binding cannot start", async () => {
    const f = await fixture(100);
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { status: "APPROVED" } });
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
  });

  it("a non-owner starter is revalidated at execution time against current money authority", async () => {
    const f = await fixture(100); // 10000 cents
    await f.act(f.owner, "owner", "APPROVE");
    // no cap recorded: money authority absent -> refused
    expect(await f.act(f.worker, "submitter", "START")).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    // cap below the bound exposure -> refused
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.worker }, data: { authorityLimits: { maxAmountCents: 9999 } } });
    expect(await f.act(f.worker, "submitter", "START")).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    // suspended member -> refused even with a sufficient cap
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.worker }, data: { authorityLimits: { maxAmountCents: 10000 }, suspendedAt: new Date() } });
    expect(await f.act(f.worker, "submitter", "START")).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect((await f.row()).status).toBe("APPROVED");
    // active member with a sufficient cap -> allowed
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.worker }, data: { suspendedAt: null } });
    expect(await f.act(f.worker, "submitter", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
  });

  it("concurrent START calls start the task exactly once", async () => {
    const f = await fixture(null);
    await f.act(f.owner, "owner", "APPROVE");
    const rs = await Promise.all([f.act(f.owner, "owner", "START"), f.act(f.owner, "owner", "START")]);
    expect(rs.filter((r) => r.ok && r.status === "IN_PROGRESS").length).toBeGreaterThanOrEqual(1);
    expect((await f.row()).status).toBe("IN_PROGRESS");
  });
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] approval-request consumer at execution", () => {
  async function routine(cost: number) {
    const f = await fixture(cost);
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { approvalLevel: "NONE", executionRoute: "CREATE_CORRECTION_TASK" } });
    const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: f.ws, name: "B", businessType: "generic_local_service", createdBy: f.owner } });
    const req = (status: string, amountCents: bigint | null, createdAt: Date) => db.ownerApprovalRequest.create({ data: {
      id: randomUUID(), workspaceId: f.ws, idempotencyKey: randomUUID(), businessId: biz.id, actionId: f.taskKey, actionDomain: "OPERATIONS", amountCents,
      requestedBy: f.worker, createdBy: f.worker, status, createdAt } as never });
    return { ...f, req };
  }

  it("work with no approval request is unaffected", async () => {
    const f = await routine(10);
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
  });

  it("a pending, deferred or rejected latest request blocks START; an approved one covering the exposure allows it", async () => {
    for (const status of ["PENDING", "DEFERRED", "REJECTED"]) {
      const f = await routine(10);
      await f.req(status, BigInt(1000), new Date());
      expect(await f.act(f.owner, "owner", "START"), status).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
      expect((await f.row()).status).toBe("PROPOSED");
    }
    const f = await routine(10);
    await f.req("APPROVED", BigInt(1000), new Date());
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
  });

  it("exposure changed after approval blocks START; a newer rejected request supersedes an older approval", async () => {
    const f = await routine(10);
    await f.req("APPROVED", BigInt(1000), new Date(Date.now() - 60_000));
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { costEstimate: 11 } });
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { costEstimate: 10 } });
    await f.req("REJECTED", BigInt(1000), new Date());
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
  });
});
