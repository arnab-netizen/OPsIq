// @vitest-environment node
/** The finance-to-delegated link is source-family agnostic: a non-money operations task delegates, closes and reassesses through the same service; a route that needs more evidence than one accepted proof fails closed. */
import { scopeMemberToBusiness } from "@/services/workspace/location.service";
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

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] process delegation — non-money operations family", () => {
  it("closes an inventory-process task with no money attached; a two-evidence SOP route stays open on one proof", async () => {
    const [owner, sup, worker, ver] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID();
    for (const [u, n] of [[owner, "o"], [sup, "s"], [worker, "w"], [ver, "v"]] as const)
      await db.user.create({ data: { id: u, email: `sf-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "Ops", slug: `sf-${ws.slice(0, 8)}` } });
    await db.clientAccount.create({ data: { id: ws, name: `Ops ${ws}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin" },
      { userId: worker, workspaceId: ws, role: "submitter" }, { userId: ver, workspaceId: ws, role: "admin" },
    ] });
    const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "Depot", businessType: "generic_local_service", createdBy: owner } });
    await scopeMemberToBusiness(ws, owner, biz.id, { userId: worker }); // a business with no site needs an explicit whole-business assignment
    const seed = (taskKey: string, over: Record<string, unknown>) => db.processExecutionTask.create({ data: {
      id: randomUUID(), workspaceId: ws, businessId: biz.id, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "stock-count-gap",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["count sheet"], evidenceRefs: [],
      completionCriteria: "Weekly count done.", reassessmentTrigger: "Re-check shrinkage.", riskIfIgnored: "Stock drifts.", ownerVisibleSummary: "Run a weekly stock count",
      severity: "MEDIUM", priorityRank: 2, updatedAt: new Date(), ...over } as never });
    const run = async (key: string) => {
      const d = await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: key, assignedUserId: worker });
      expect((await db.delegatedTask.findFirstOrThrow({ where: { id: d.taskId } })).amountCents).toBeNull(); // no money implied
      expect((await intakeProofSubmission({ workspaceId: ws, actorId: worker, taskId: d.taskId, submission: { proofType: "document" as never, fields: { note: "count sheet attached" }, fileHash: randomUUID().replace(/-/g, "").repeat(2) } })).ok).toBe(true);
      await reviewProof({ proofId: d.proofId!, workspaceId: ws, fromStatus: ProofStatus.AI_PRECHECK_PASSED, to: ProofStatus.ACCEPTED, actor: { role: TaskActorRole.OWNER, isAssignee: false, canReviewProof: true } as never, actorId: ver });
      await db.delegatedTask.update({ where: { id: d.taskId }, data: { status: DelegatedTaskStatus.COMPLETED_PENDING_REVIEW } });
      await completeTask({ taskId: d.taskId, workspaceId: ws, actor: { role: TaskActorRole.OWNER, isAssignee: false, canApproveCompletion: true, canReviewProof: true, canAssign: true }, actorId: owner });
      return finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: d.taskId, actorId: sup, actorRole: "manager" });
    };
    const k1 = `ops_${randomUUID().slice(0, 8)}`, k2 = `sop_${randomUUID().slice(0, 8)}`;
    await seed(k1, {});
    await seed(k2, { executionRoute: "CREATE_SOP_CHECKLIST_TASK", requiredEvidence: ["drafted SOP change", "evidence of adoption"] });
    expect(await run(k1)).toMatchObject({ ok: true });
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: k1 } })).status).toBe("COMPLETED");
    expect(await run(k2)).toMatchObject({ ok: false, code: "EVIDENCE_REQUIRED" });
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: k2 } })).status).toBe("IN_PROGRESS"); // stays open, never silently completed
  });
});
