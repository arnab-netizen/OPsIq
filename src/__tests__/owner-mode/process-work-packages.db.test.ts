// @vitest-environment node
/** Process-delegation boundaries and supervisor-approved work packages (one source task, many packages, one consolidated close). */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { delegateProcessTask, planProcessWorkBreakdown, finalizeDelegatedProcessTask } from "@/services/execution/process-task-delegation.service";
import { applyTaskTransition } from "@/services/execution/delegated-task.service";
import { intakeProofSubmission } from "@/services/execution/proof-intake.service";
import { reviewProof } from "@/services/execution/proof.service";
import { completeTask } from "@/services/execution/task-completion.service";
import { TaskActorRole, DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofStatus } from "@/domain/execution/proof";
import { createLocation, scopeMemberToLocation } from "@/services/workspace/location.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] process delegation boundaries and work packages", () => {
  async function world() {
    const [owner, sup, w1, w2] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID();
    for (const [u, n] of [[owner, "o"], [sup, "s"], [w1, "a"], [w2, "b"]] as const)
      await db.user.create({ data: { id: u, email: `wp-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "WP", slug: `wp-${ws.slice(0, 8)}` } });
    await db.clientAccount.create({ data: { id: ws, name: `WP ${ws}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 500_000 } },
      { userId: w1, workspaceId: ws, role: "submitter", authorityLimits: { maxAmountCents: 100_000 } }, { userId: w2, workspaceId: ws, role: "submitter" },
    ] });
    const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "Depot", businessType: "generic_local_service", createdBy: owner } });
    const seed = (over: Record<string, unknown> = {}) => {
      const taskKey = `wp_${randomUUID().slice(0, 8)}`;
      return db.processExecutionTask.create({ data: {
        id: randomUUID(), workspaceId: ws, businessId: biz.id, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "gap",
        executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["a", "b"], evidenceRefs: [],
        completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Fix it", severity: "MEDIUM", priorityRank: 2,
        costEstimate: 100, updatedAt: new Date(), ...over } as never });
    };
    return { owner, sup, w1, w2, ws, biz, seed };
  }
  const actor = (assignee: boolean) => ({ role: assignee ? TaskActorRole.EMPLOYEE : TaskActorRole.OWNER, isAssignee: assignee, canApproveCompletion: !assignee, canReviewProof: !assignee, canAssign: !assignee });
  async function finish(ws: string, owner: string, sup: string, worker: string, taskId: string, proofId: string) {
    expect((await intakeProofSubmission({ workspaceId: ws, actorId: worker, taskId, submission: { proofType: "document" as never, fields: { note: "done" }, fileHash: randomUUID().replace(/-/g, "").repeat(2) } })).ok).toBe(true);
    await reviewProof({ proofId, workspaceId: ws, fromStatus: ProofStatus.AI_PRECHECK_PASSED, to: ProofStatus.ACCEPTED, actor: { role: TaskActorRole.OWNER, isAssignee: false, canReviewProof: true } as never, actorId: sup });
    await db.delegatedTask.update({ where: { id: taskId }, data: { status: DelegatedTaskStatus.COMPLETED_PENDING_REVIEW } });
    await completeTask({ taskId, workspaceId: ws, actor: actor(false) as never, actorId: owner });
  }

  it("refuses understated amounts, unlinked locations and changed-payload duplicates; finalize refuses non-completed sources", async () => {
    const { owner, sup, w1, w2, ws, biz, seed } = await world();
    const t = await seed();
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, assignedUserId: w1, amountCents: 1 })).rejects.toThrow(/add up/);
    const loc = await createLocation(ws, owner, { name: "Unlinked" } as never);
    await scopeMemberToLocation(ws, owner, loc.id, { userId: w1 });
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, assignedUserId: w1, amountCents: 10000, locationId: loc.id })).rejects.toThrow(/not linked/);
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { id: t.id } })).status).toBe("PROPOSED"); // failed delegation leaves the source untouched
    const ok = await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, assignedUserId: w1, amountCents: 10000 });
    expect((await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, assignedUserId: w1, amountCents: 10000 })).alreadyDelegated).toBe(true);
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, assignedUserId: w1, amountCents: 5000 })).rejects.toThrow();
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, assignedUserId: w2, amountCents: 10000 })).rejects.toThrow(/different details/);
    const p = await seed({ status: "CANCELLED" });
    const fake = await db.delegatedTask.update({ where: { id: ok.taskId }, data: { processExecutionTaskKey: p.taskKey } });
    expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: fake.id, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
    void biz;
  });

  it("breaks a task into dependent packages for different workers and closes it once, with one evidence item per package", async () => {
    const { owner, sup, w1, w2, ws, seed } = await world();
    const t = await seed();
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, packages: [{ key: "a", assignedUserId: w1, amountCents: 3000, evidenceFor: ["a"] }, { key: "b", assignedUserId: w2, amountCents: 3000, evidenceFor: ["b"] }] })).rejects.toThrow(/add up/);
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, packages: [{ key: "a", assignedUserId: w1, amountCents: 5000, evidenceFor: ["a"] }, { key: "b", assignedUserId: w2, amountCents: 5000 }] })).rejects.toThrow(/evidence requirement/); // unassigned evidence
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, packages: [{ key: "a", assignedUserId: w1, amountCents: 5000, dependsOn: ["b"], evidenceFor: ["a"] }, { key: "b", assignedUserId: w2, amountCents: 5000, dependsOn: ["a"], evidenceFor: ["b"] }] })).rejects.toThrow(/loop/);
    const plan = [{ key: "a", assignedUserId: w1, amountCents: 4000, evidenceFor: ["a"] }, { key: "b", assignedUserId: w2, amountCents: 6000, dependsOn: ["a"], evidenceFor: ["b"] }];
    // Failure while creating the 2nd package (w2 has no money authority): nothing becomes executable and the source stays untouched.
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, packages: plan })).rejects.toThrow();
    const wo0 = await db.workOrder.findFirstOrThrow({ where: { workspaceId: ws } });
    expect(wo0.status).toBe("PLANNING");
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { id: t.id } })).status).toBe("PROPOSED");
    const first = await db.delegatedTask.findFirstOrThrow({ where: { workspaceId: ws, workPackageKey: "a" } });
    await db.delegatedTask.update({ where: { id: first.id }, data: { status: DelegatedTaskStatus.ACKNOWLEDGED } });
    await expect(applyTaskTransition({ task: { taskId: first.id, workspaceId: ws, workOrderId: wo0.id, assignedUserId: w1, assignedRole: "submitter", status: DelegatedTaskStatus.ACKNOWLEDGED, approvedBoundaryId: "x", approvedBoundaryVersion: 1, boundaryContentHash: "x" } as never, to: DelegatedTaskStatus.IN_PROGRESS, actor: actor(true) as never, actorId: w1 })).rejects.toThrow(/not complete and approved/);
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, packages: [{ ...plan[0], title: "changed" }, plan[1]] })).rejects.toThrow(/different details/); // changed payload
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: w2 }, data: { authorityLimits: { maxAmountCents: 100_000 } } }); // cause fixed
    await db.delegatedTask.update({ where: { id: first.id }, data: { status: DelegatedTaskStatus.ASSIGNED } });
    const r = await planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, packages: plan });
    expect((await db.workOrder.findFirstOrThrow({ where: { workspaceId: ws } })).status).toBe("ACTIVE");
    expect(r.packages).toHaveLength(2);
    expect(r.packages[0].alreadyDelegated).toBe(true); // resumed, not duplicated
    expect((await planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, packages: plan })).packages.every((p) => p.alreadyDelegated)).toBe(true);
    expect(await db.workOrder.count({ where: { workspaceId: ws } })).toBe(1);
    const [a, b] = [r.packages[0], r.packages[1]];
    await db.delegatedTask.updateMany({ where: { id: { in: [a.taskId, b.taskId] } }, data: { status: DelegatedTaskStatus.ACKNOWLEDGED } });
    const asTask = (id: string, user: string) => ({ taskId: id, workspaceId: ws, workOrderId: r.workOrderId!, assignedUserId: user, assignedRole: "submitter", status: DelegatedTaskStatus.ACKNOWLEDGED, approvedBoundaryId: "x", approvedBoundaryVersion: 1, boundaryContentHash: "x" });
    await expect(applyTaskTransition({ task: asTask(b.taskId, w2) as never, to: DelegatedTaskStatus.IN_PROGRESS, actor: actor(true) as never, actorId: w2 })).rejects.toThrow(/Prerequisite/);
    await finish(ws, owner, sup, w1, a.taskId, a.proofId!);
    expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: a.taskId, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: false, code: "INVALID_TRANSITION" }); // b not done
    await finish(ws, owner, sup, w2, b.taskId, b.proofId!);
    const fin = await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: b.taskId, actorId: sup, actorRole: "manager" }); expect(fin, JSON.stringify(fin)).toMatchObject({ ok: true });
    const src = await db.processExecutionTask.findFirstOrThrow({ where: { id: t.id } });
    expect(src.status).toBe("COMPLETED");
    expect(new Set(src.evidenceRefs).size).toBe(2);
    expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: b.taskId, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: true, alreadyCompleted: true });
    expect(src.evidenceRefs.some((e) => e.endsWith("#a"))).toBe(true);
  });

  it("zero-cost plans are bound to the plan version, not money; an extra package or archived location blocks closure", async () => {
    const { owner, sup, w1, w2, ws, seed } = await world();
    const t = await seed({ costEstimate: null, requiredEvidence: ["x"] });
    const plan = [{ key: "p1", assignedUserId: w1, evidenceFor: ["x"] }, { key: "p2", assignedUserId: w2 }];
    const r = await planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, packages: plan });
    // an unauthorised third package appears on the source after activation
    await db.delegatedTask.create({ data: { id: randomUUID(), workspaceId: ws, title: "sneaky", status: DelegatedTaskStatus.APPROVED_COMPLETE, processExecutionTaskKey: t.taskKey, workPackageKey: "extra", workOrderId: r.workOrderId, updatedAt: new Date() } as never });
    for (const p of r.packages) await db.delegatedTask.update({ where: { id: p.taskId }, data: { status: DelegatedTaskStatus.APPROVED_COMPLETE } });
    expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: r.packages[0].taskId, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { id: t.id } })).status).toBe("IN_PROGRESS"); // never prematurely completed
    // archived location: a business-bound task cannot be assigned to it
    const t2 = await seed({ costEstimate: null });
    const loc = await createLocation(ws, owner, { name: "Closed site", businessId: (await db.ownerBusiness.findFirstOrThrow({ where: { workspaceId: ws } })).id } as never);
    await scopeMemberToLocation(ws, owner, loc.id, { userId: w1 });
    await db.workspaceLocation.update({ where: { id: loc.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: t2.taskKey, assignedUserId: w1, locationId: loc.id })).rejects.toThrow();
  });

  it("supervisor routine closure is independent: the person who did the work cannot close it; an independent supervisor can", async () => {
    const { owner, sup, w1, ws, seed } = await world();
    const t = await seed({ requiredEvidence: ["x"] });
    const ok = await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: t.taskKey, assignedUserId: w1, amountCents: 10000 });
    await db.delegatedTask.update({ where: { id: ok.taskId }, data: { status: DelegatedTaskStatus.APPROVED_COMPLETE } });
    await db.proof.create({ data: { id: randomUUID(), workspaceId: ws, proofType: "document", status: ProofStatus.ACCEPTED, taskId: ok.taskId, updatedAt: new Date() } as never });
    // The assignee is refused on the delegated-authority path (and the source is untouched).
    expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: ok.taskId, actorId: w1, actorRole: "manager", requireIndependentFinalizer: true })).toMatchObject({ ok: false, code: "SEPARATION_OF_DUTY" });
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { id: t.id } })).status).toBe("IN_PROGRESS");
    // An independent supervisor closes it; the owner path (solo operator) is unchanged.
    const fin = await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: ok.taskId, actorId: sup, actorRole: "manager", requireIndependentFinalizer: true });
    expect(fin, JSON.stringify(fin)).toMatchObject({ ok: true });
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { id: t.id } })).status).toBe("COMPLETED");
    void owner;
  });
});
