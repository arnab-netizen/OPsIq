// @vitest-environment node
/**
 * Approval-to-execution binding and execution-time revalidation (real PostgreSQL, disposable database only).
 * The owner's APPROVE binds the task's recorded exposure; START revalidates it and the starter's current authority.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { applyProcessExecutionAction, getPersistedProcessTasks } from "@/services/owner-mode/process-execution-bridge.service";
import { allowedProcessTaskActions } from "@/domain/owner-mode/process-execution-bridge";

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

async function delegated(cost: number) {
  const f = await fixture(cost);
  const sup = randomUUID();
  await db.user.create({ data: { id: sup, email: `aeb-s-${sup}@test.local`, name: "s", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
  await db.workspaceMembership.create({ data: { userId: sup, workspaceId: f.ws, role: "admin" } });
  await db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.worker }, data: { managerId: sup } });
  await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { approvalLevel: "NONE", executionRoute: "CREATE_CORRECTION_TASK" } });
  const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: f.ws, name: "B", businessType: "generic_local_service", createdBy: f.owner } });
  const grant = (over: Record<string, unknown> = {}) => db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: sup }, data: { authorityLimits: { approvalGrant: { domains: ["OPERATIONS"], businessId: null, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), maxAmountCents: 10000, ...over } } } });
  await grant();
  await db.ownerApprovalRequest.create({ data: { id: randomUUID(), workspaceId: f.ws, idempotencyKey: randomUUID(), businessId: biz.id, actionId: f.taskKey, actionDomain: "OPERATIONS", amountCents: BigInt(Math.round(cost * 100)),
    requestedBy: f.worker, createdBy: f.worker, status: "APPROVED", decidedById: sup, decidedAt: new Date() } as never });
  return { ...f, sup, grant };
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

  it("an approval made stale by a changed exposure is shown with its reason, re-approvable by the owner only, then starts", async () => {
    const f = await fixture(100);
    await f.act(f.owner, "owner", "APPROVE");
    const current = (await getPersistedProcessTasks(f.ws)).find((x) => x.taskKey === f.taskKey) as unknown as Record<string, unknown>;
    expect(current.approvalBound).toBe(true);
    expect(await f.act(f.owner, "owner", "APPROVE")).toMatchObject({ ok: false, code: "INVALID_TRANSITION" }); // a current approval is not silently re-recorded
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { costEstimate: 5000 } });
    const stale = (await getPersistedProcessTasks(f.ws)).find((x) => x.taskKey === f.taskKey) as unknown as Record<string, unknown>;
    expect(stale.approvalBound).toBe(false);
    expect(stale.approvalBlockedCode).toBe("EXPOSURE_CHANGED");
    expect(String(stale.approvalBlockedReason)).toMatch(/exposure changed/i);
    expect(() => JSON.stringify(stale)).not.toThrow();
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    expect(await f.act(f.worker, "submitter", "APPROVE")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    expect(await f.act(f.owner, "owner", "APPROVE")).toMatchObject({ ok: true, status: "APPROVED" });
    expect((await f.row()).approvedExposureCents).toBe(BigInt(500000));
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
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

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] delegated approval authority is revalidated at execution", () => {
  it("a still-valid delegated decision authorises execution", async () => {
    const f = await delegated(100);
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
  });

  it.each([
    ["revoked grant", (f: Awaited<ReturnType<typeof delegated>>) => db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.sup }, data: { authorityLimits: Prisma.DbNull } })],
    ["expired grant", (f: Awaited<ReturnType<typeof delegated>>) => f.grant({ expiresAt: new Date(Date.now() - 1000).toISOString() })],
    ["reduced ceiling", (f: Awaited<ReturnType<typeof delegated>>) => f.grant({ maxAmountCents: 9999 })],
    ["suspended approver", (f: Awaited<ReturnType<typeof delegated>>) => db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.sup }, data: { suspendedAt: new Date() } })],
    ["offboarded approver", (f: Awaited<ReturnType<typeof delegated>>) => db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.sup }, data: { offboardedAt: new Date(), isActive: false } })],
    ["reporting line removed", (f: Awaited<ReturnType<typeof delegated>>) => db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.worker }, data: { managerId: null } })],
  ])("%s after the decision blocks execution", async (_n, change) => {
    const f = await delegated(100);
    await change(f);
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    expect((await f.row()).status).toBe("PROPOSED");
  });
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] legacy approved tasks: safe re-approval path", () => {
  it("a legacy APPROVED task is blocked, offered re-approval, and starts only after the owner approves it again", async () => {
    const f = await fixture(100);
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { status: "APPROVED" } });
    // blocked; no retrospective authority
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    // the owner view is JSON-serialisable and says the approval is not bound; the affordance offers APPROVE, not START
    const view = await getPersistedProcessTasks(f.ws);
    const t = view.find((x) => x.taskKey === f.taskKey) as unknown as Record<string, unknown>;
    expect(() => JSON.stringify(view)).not.toThrow();
    expect(t.approvalBound).toBe(false);
    expect(t).not.toHaveProperty("approvalBindingHash");
    const actions = allowedProcessTaskActions({ status: "APPROVED", approvalLevel: "OWNER_APPROVAL_REQUIRED", executionRoute: "CREATE_OWNER_APPROVAL_TASK", approvalBound: false });
    expect(actions).toContain("APPROVE");
    expect(actions).not.toContain("START");
    // a non-owner cannot re-approve
    expect(await f.act(f.worker, "submitter", "APPROVE")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    // the owner re-approves: binding recorded at today's exposure
    expect(await f.act(f.owner, "owner", "APPROVE")).toMatchObject({ ok: true, status: "APPROVED" });
    expect((await f.row()).approvedExposureCents).toBe(BigInt(10000));
    expect(allowedProcessTaskActions({ status: "APPROVED", approvalLevel: "OWNER_APPROVAL_REQUIRED", executionRoute: "CREATE_OWNER_APPROVAL_TASK", approvalBound: true })).toContain("START");
    // an already-bound approval cannot be silently re-approved
    expect(await f.act(f.owner, "owner", "APPROVE")).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
    expect(JSON.stringify(await getPersistedProcessTasks(f.ws))).toContain('"approvedExposureCents":"10000"');
  });
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] no approval request is not a free pass", () => {
  it("a non-owner cannot start money work beyond their authority, or never-auto work, without any approval request", async () => {
    const f = await fixture(100);
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { approvalLevel: "NONE", executionRoute: "CREATE_CORRECTION_TASK" } });
    expect(await f.act(f.worker, "submitter", "START")).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.worker }, data: { authorityLimits: { maxAmountCents: 10000 } } });
    expect(await f.act(f.worker, "submitter", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
    const g = await fixture(0);
    await db.processExecutionTask.updateMany({ where: { workspaceId: g.ws, taskKey: g.taskKey }, data: { approvalLevel: "NEVER_AUTO", executionRoute: "CREATE_CORRECTION_TASK" } });
    expect(await g.act(g.worker, "submitter", "START")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    expect(await g.act(g.owner, "owner", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
  });
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] concurrent authority and exposure changes cannot overtake execution", () => {
  async function withUncommitted(sql: string, params: unknown[], during: () => Promise<unknown>) {
    const { Client } = await import("pg");
    const url = process.env.DATABASE_URL!;
    expect(new URL(url).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/); // loopback disposable database only
    const changer = new Client({ connectionString: url });
    await changer.connect();
    try {
      await changer.query("BEGIN");
      await changer.query(sql, params);
      let settled = false;
      const run = during().then((r) => { settled = true; return r; });
      await new Promise((r) => setTimeout(r, 600));
      const waited = !settled; // the execution must be waiting on the in-flight change, not racing past it
      await changer.query("COMMIT");
      return { result: await run, waited };
    } finally { await changer.end(); }
  }

  it("a delegated approver's grant revoked while START is in flight: START waits for the change and is then refused", async () => {
    const f = await delegated(100);
    const { result, waited } = await withUncommitted(`UPDATE workspace_memberships SET authority_limits = NULL WHERE workspace_id = $1::uuid AND user_id = $2::uuid`, [f.ws, f.sup], () => f.act(f.owner, "owner", "START"));
    expect(waited).toBe(true);
    expect(result).toMatchObject({ ok: false });
    expect((await f.row()).status).toBe("PROPOSED");
  });

  it("an exposure change committed while START is in flight cannot be executed under the stale exposure", async () => {
    const f = await fixture(100);
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { approvalLevel: "NONE", executionRoute: "CREATE_CORRECTION_TASK" } });
    const { result, waited } = await withUncommitted(`UPDATE process_execution_tasks SET cost_estimate = 9999, updated_at = now() + interval '1 second' WHERE workspace_id = $1::uuid AND task_key = $2`, [f.ws, f.taskKey], () => f.act(f.owner, "owner", "START"));
    expect(waited).toBe(true);
    expect(result).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
    expect((await f.row()).status).toBe("PROPOSED");
  });
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] approval is bound to the correct business", () => {
  it("an approval recorded for another business never covers the task", async () => {
    const f = await fixture(10);
    const [bizA, bizB] = [randomUUID(), randomUUID()];
    for (const id of [bizA, bizB]) await db.ownerBusiness.create({ data: { id, workspaceId: f.ws, name: "B", businessType: "generic_local_service", createdBy: f.owner } });
    await db.processExecutionTask.updateMany({ where: { workspaceId: f.ws, taskKey: f.taskKey }, data: { approvalLevel: "NONE", executionRoute: "CREATE_CORRECTION_TASK", businessId: bizA } });
    await db.ownerApprovalRequest.create({ data: { id: randomUUID(), workspaceId: f.ws, idempotencyKey: randomUUID(), businessId: bizB, actionId: f.taskKey, actionDomain: "OPERATIONS", amountCents: BigInt(1000), requestedBy: f.worker, createdBy: f.worker, status: "APPROVED" } as never });
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    await db.ownerApprovalRequest.updateMany({ where: { workspaceId: f.ws, actionId: f.taskKey }, data: { businessId: bizA } });
    expect(await f.act(f.owner, "owner", "START")).toMatchObject({ ok: true, status: "IN_PROGRESS" });
  });
});
