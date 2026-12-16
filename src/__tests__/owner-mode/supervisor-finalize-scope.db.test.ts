// @vitest-environment node
/**
 * Supervisor finalization scope (negative tests): a supervisor holding TASK_FINALIZE may close delegated process work
 * only inside their authorised scope - the reporting-line subtree of every assignee and, for a location-tied package,
 * a location they are scoped to. Owner is unrestricted; the separation-of-duty rule is unchanged. The refusal is
 * generic (OUT_OF_SCOPE) and the source task is never mutated by a refused attempt.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/supervisor-finalize-scope.db.test.ts
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { delegateProcessTask, finalizeDelegatedProcessTask } from "@/services/execution/process-task-delegation.service";
import { intakeProofSubmission } from "@/services/execution/proof-intake.service";
import { reviewProof } from "@/services/execution/proof.service";
import { completeTask } from "@/services/execution/task-completion.service";
import { TaskActorRole, DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofStatus } from "@/domain/execution/proof";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] supervisor finalize - authority scope", () => {
  it("refuses out-of-reporting-line and out-of-location supervisors; admits in-scope ones and the owner", async () => {
    const [owner, admin, supIn, supOut, worker, ver] = Array.from({ length: 6 }, () => randomUUID());
    const ws = randomUUID();
    for (const [u, n] of [[owner, "o"], [admin, "a"], [supIn, "si"], [supOut, "so"], [worker, "w"], [ver, "v"]] as const)
      await db.user.create({ data: { id: u, email: `sfs-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "Scope", slug: `sfs-${ws.slice(0, 8)}` } });
    await db.clientAccount.create({ data: { id: ws, name: `Scope ${ws}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: admin, workspaceId: ws, role: "admin" },
      { userId: supIn, workspaceId: ws, role: "manager" }, { userId: supOut, workspaceId: ws, role: "manager" },
      { userId: worker, workspaceId: ws, role: "submitter", managerId: supIn }, { userId: ver, workspaceId: ws, role: "admin" },
    ] as never });
    const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "Depot", businessType: "generic_local_service", createdBy: owner } });
    const loc = await db.workspaceLocation.create({ data: { id: randomUUID(), workspaceId: ws, name: "North", businessId: biz.id } });
    const loc2 = await db.workspaceLocation.create({ data: { id: randomUUID(), workspaceId: ws, name: "South", businessId: biz.id } });
    for (const l of [loc, loc2]) await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: worker, locationId: l.id } }); // worker is eligible for the business
    await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: supIn, locationId: loc.id } }); // in-line supervisor works the North site only
    const seed = (taskKey: string) => db.processExecutionTask.create({ data: {
      id: randomUUID(), workspaceId: ws, businessId: biz.id, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "stock-count-gap",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["count sheet"], evidenceRefs: [],
      completionCriteria: "Weekly count done.", reassessmentTrigger: "Re-check shrinkage.", riskIfIgnored: "Stock drifts.", ownerVisibleSummary: "Run a weekly stock count",
      severity: "MEDIUM", priorityRank: 2, updatedAt: new Date() } as never });
    /** Drive one task to "approved complete + accepted proof" so only the scope rule decides finalization. */
    const ready = async (locationId: string | null) => {
      const key = `sfs_${randomUUID().slice(0, 8)}`;
      await seed(key);
      const d = await delegateProcessTask({ workspaceId: ws, actorId: owner, taskKey: key, assignedUserId: worker });
      if (locationId) await db.delegatedTask.update({ where: { id: d.taskId }, data: { locationId } });
      await intakeProofSubmission({ workspaceId: ws, actorId: worker, taskId: d.taskId, submission: { proofType: "document" as never, fields: { note: "count sheet attached" }, fileHash: randomUUID().replace(/-/g, "").repeat(2) } });
      await reviewProof({ proofId: d.proofId!, workspaceId: ws, fromStatus: ProofStatus.AI_PRECHECK_PASSED, to: ProofStatus.ACCEPTED, actor: { role: TaskActorRole.OWNER, isAssignee: false, canReviewProof: true } as never, actorId: ver });
      await db.delegatedTask.update({ where: { id: d.taskId }, data: { status: DelegatedTaskStatus.COMPLETED_PENDING_REVIEW } });
      await completeTask({ taskId: d.taskId, workspaceId: ws, actor: { role: TaskActorRole.OWNER, isAssignee: false, canApproveCompletion: true, canReviewProof: true, canAssign: true }, actorId: owner });
      return { id: d.taskId, key };
    };
    const fin = (id: string, actorId: string) => finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: id, actorId, actorRole: "manager", requireIndependentFinalizer: true, enforceActorScope: true });
    const status = async (key: string) => (await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: key } })).status;

    // Reporting line: a supervisor outside the assignee's line is refused and nothing mutates.
    const t1 = await ready(null);
    expect(await fin(t1.id, supOut)).toMatchObject({ ok: false, code: "NOT_FOUND_OR_FORBIDDEN" });
    expect(await status(t1.key)).toBe("IN_PROGRESS");
    expect(await fin(t1.id, supIn)).toMatchObject({ ok: true });
    expect(await status(t1.key)).toBe("COMPLETED");

    // Location: an in-line supervisor not scoped to the package's location is refused until scoped; owner is unrestricted.
    const t2 = await ready(loc2.id);
    expect(await fin(t2.id, supIn)).toMatchObject({ ok: false, code: "NOT_FOUND_OR_FORBIDDEN" });
    expect(await status(t2.key)).toBe("IN_PROGRESS");
    await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: supIn, locationId: loc2.id } });
    expect(await fin(t2.id, supIn)).toMatchObject({ ok: true });

    // Business: a supervisor in the reporting line but scoped to no site of the task's business is refused even for a site-less package.
    const supNoSite = randomUUID();
    await db.user.create({ data: { id: supNoSite, email: `sfs-ns-${supNoSite}@test.local`, name: "ns", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspaceMembership.create({ data: { userId: supNoSite, workspaceId: ws, role: "manager" } as never });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: worker }, data: { managerId: supNoSite } });
    const t5 = await ready(null);
    expect(await fin(t5.id, supNoSite)).toMatchObject({ ok: false, code: "NOT_FOUND_OR_FORBIDDEN" });
    expect(await status(t5.key)).toBe("IN_PROGRESS");
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: worker }, data: { managerId: supIn } });

    // Owner is unrestricted by reporting and location scope; a removed member is refused.
    const t3 = await ready(loc2.id);
    expect(await fin(t3.id, owner)).toMatchObject({ ok: true });
    // Authority before disclosure: an out-of-scope supervisor gets the SAME answer for a completed task (t3, closed by the owner above),
    // an in-scope-looking task in a non-open state, and an id that does not exist.
    const unknown = await fin(randomUUID(), supOut);
    const completed = await fin(t3.id, supOut);
    expect(completed).toEqual(unknown);
    await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey: t1.key }, data: { status: "CANCELLED" } });
    expect(await fin(t1.id, supOut)).toEqual(unknown);
    expect(unknown).toMatchObject({ ok: false, code: "NOT_FOUND_OR_FORBIDDEN" });
    const t4 = await ready(null);
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: supIn }, data: { isActive: false } });
    expect(await fin(t4.id, supIn)).toMatchObject({ ok: false, code: "NOT_FOUND_OR_FORBIDDEN" });
    expect(await status(t4.key)).toBe("IN_PROGRESS");
  }, 120_000);
});
