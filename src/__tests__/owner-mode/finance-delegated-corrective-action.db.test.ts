// @vitest-environment node
/**
 * Finance/operations integration proof: ONE finance-originated corrective action (ProcessExecutionTask) is delegated
 * to an authorised worker (DelegatedTask) through the governed link, evidenced, independently accepted, completed,
 * its measured business outcome recorded and verified by a different person, and reassessed. Also proves the
 * guards: duplicate delegation, cross-business location, owner-only tasks, stale state, premature outcome, duplicate
 * outcome recording and cross-workspace leakage.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { setMemberAuthority } from "@/services/workspace/member-authority.service";
import { createLocation, scopeMemberToLocation } from "@/services/workspace/location.service";
import { delegateProcessTask, finalizeDelegatedProcessTask } from "@/services/execution/process-task-delegation.service";
import { intakeProofSubmission } from "@/services/execution/proof-intake.service";
import { reviewProof } from "@/services/execution/proof.service";
import { completeTask } from "@/services/execution/task-completion.service";
import { applyProcessExecutionAction } from "@/services/owner-mode/process-execution-bridge.service";
import { TaskActorRole, DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofStatus } from "@/domain/execution/proof";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] finance corrective action -> delegated worker -> verified outcome -> reassessment", () => {
  it("runs the whole loop once and refuses duplicates, leakage, premature closure and double outcomes", async () => {
    const [owner, sup, worker, verifier] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID(), otherWs = randomUUID();
    for (const [u, n] of [[owner, "own"], [sup, "sup"], [worker, "wrk"], [verifier, "ver"]] as const)
      await db.user.create({ data: { id: u, email: `fd-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    for (const id of [ws, otherWs]) {
      await db.workspace.create({ data: { id, name: "Fin", slug: `fd-${id.slice(0, 8)}` } });
      await db.clientAccount.create({ data: { id, name: `Fin ${id}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    }
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 500_000 } },
      { userId: worker, workspaceId: ws, role: "submitter" }, { userId: verifier, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 500_000 } },
    ] });
    const bizA = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "Shop A", businessType: "generic_local_service", createdBy: owner } });
    const bizB = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "Shop B", businessType: "generic_local_service", createdBy: owner } });
    const siteA = await createLocation(ws, owner, { name: "Shop A till", businessId: bizA.id } as never);
    const siteB = await createLocation(ws, owner, { name: "Shop B till", businessId: bizB.id } as never);
    await scopeMemberToLocation(ws, owner, siteA.id, { userId: worker });
    await scopeMemberToLocation(ws, owner, siteB.id, { userId: worker });
    await setMemberAuthority(ws, owner, worker, { allowedTaskTypes: ["process_correction"], maxAmountCents: 100_000 });

    const seed = (taskKey: string, over: Record<string, unknown> = {}) => db.processExecutionTask.create({ data: {
      id: randomUUID(), workspaceId: ws, businessId: bizA.id, taskKey, sourceFamily: "CASH_PROFIT", sourceFindingKey: "margin-leak",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED",
      requiredEvidence: ["corrected supplier invoice process"], evidenceRefs: [], completionCriteria: "Supplier invoices matched before payment.",
      reassessmentTrigger: "Re-check margin next cycle.", riskIfIgnored: "Margin keeps leaking.", ownerVisibleSummary: "Match supplier invoices to receipts before payment",
      severity: "HIGH", priorityRank: 1, costEstimate: "400.00", updatedAt: new Date(), ...over } as never });
    const key = `fin_${randomUUID().slice(0, 8)}`;
    await seed(key);

    // Guards before delegation.
    await expect(delegateProcessTask({ workspaceId: otherWs, actorId: sup, taskKey: key, assignedUserId: worker })).rejects.toThrow(/not found/i); // cross-workspace
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: key, assignedUserId: worker, locationId: siteB.id })).rejects.toThrow("different business"); // cross-business
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: key, assignedUserId: worker, amountCents: 50_000 })).rejects.toThrow("cost estimate");
    const ownerOnly = `own_${randomUUID().slice(0, 8)}`; await seed(ownerOnly, { approvalLevel: "OWNER_APPROVAL_REQUIRED" });
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: ownerOnly, assignedUserId: worker })).rejects.toThrow("owner-controlled");
    // Premature outcome recording is refused while the task is not completed.
    const rec = (actorId: string, k = key) => applyProcessExecutionAction({ workspaceId: ws, actorId, actorRole: "owner", taskKey: k, action: "RECORD_OUTCOME", businessId: bizA.id, outcomeNotes: "Margin recovered 2.1 pts (finance actuals)", outcomeStatus: "worked", evidenceRefs: ["finance:margin-report"] });
    expect((await rec(owner)).ok).toBe(false);

    // Delegate once; a duplicate request returns the same task (no second row).
    const d1 = await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: key, assignedUserId: worker, locationId: siteA.id });
    const d2 = await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: key, assignedUserId: worker, locationId: siteA.id });
    expect(d2.taskId).toBe(d1.taskId); expect(d2.alreadyDelegated).toBe(true);
    expect(await db.delegatedTask.count({ where: { workspaceId: ws, processExecutionTaskKey: key } })).toBe(1);
    expect((await db.delegatedTask.findFirstOrThrow({ where: { id: d1.taskId } })).amountCents).toBe(BigInt(40_000)); // cost estimate, in minor units
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: key, assignedUserId: verifier })).rejects.toThrow("already delegated");

    // Premature closure: nothing completes the source task before accepted evidence + approval.
    expect((await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: d1.taskId, actorId: sup, actorRole: "admin" })).ok).toBe(false);

    // Worker evidence → independent acceptance → approved completion.
    const submitted = await intakeProofSubmission({ workspaceId: ws, actorId: worker, taskId: d1.taskId, submission: { proofType: "document" as never, fields: { note: "matched 14 invoices to receipts" }, fileHash: "d".repeat(64) } });
    expect(submitted.ok).toBe(true);
    expect(await reviewProof({ proofId: d1.proofId!, workspaceId: ws, fromStatus: ProofStatus.AI_PRECHECK_PASSED, to: ProofStatus.ACCEPTED, actor: { role: TaskActorRole.OWNER, isAssignee: false, canReviewProof: true } as never, actorId: verifier })).toBe(ProofStatus.ACCEPTED);
    expect((await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: d1.taskId, actorId: sup, actorRole: "admin" })).ok).toBe(false); // still not approved complete
    await db.delegatedTask.update({ where: { id: d1.taskId }, data: { status: DelegatedTaskStatus.COMPLETED_PENDING_REVIEW } });
    expect(await completeTask({ taskId: d1.taskId, workspaceId: ws, actor: { role: TaskActorRole.OWNER, isAssignee: false, canApproveCompletion: true, canReviewProof: true, canAssign: true }, actorId: owner })).toBe(DelegatedTaskStatus.APPROVED_COMPLETE);

    // Source task completes from the delegated evidence, opens the governed reassessment, and is idempotent.
    const fin = await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: d1.taskId, actorId: sup, actorRole: "admin" });
    expect(fin).toMatchObject({ ok: true });
    expect((fin as { reassessmentId: string | null }).reassessmentId).toBeTruthy();
    expect((await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: d1.taskId, actorId: sup, actorRole: "admin" }))).toMatchObject({ ok: true, alreadyCompleted: true });
    expect(await db.ownerReassessmentEvent.count({ where: { workspaceId: ws } })).toBe(1);
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: key } })).status).toBe("COMPLETED"); // objective NOT yet complete

    // Outcome: recorded once from actual results (a retry returns the same outcome, no duplicate), then verified by a different person.
    const o1 = await rec(sup); const o2 = await rec(sup);
    expect(o1).toMatchObject({ ok: true, status: "OUTCOME_RECORDED" });
    expect(o2.ok).toBe(false); // a retry cannot record a second outcome
    expect(await db.ownerActionOutcome.count({ where: { workspaceId: ws } })).toBe(1);
    const ver = await applyProcessExecutionAction({ workspaceId: ws, actorId: verifier, actorRole: "owner", taskKey: key, action: "VERIFY_OUTCOME", businessId: bizA.id, reason: "Finance actuals confirm" });
    expect(ver.ok).toBe(true);
    expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: key } })).status).toBe("OUTCOME_VERIFIED");
    // A completed source task can no longer be delegated (stale approval cannot be reused).
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: key, assignedUserId: verifier })).rejects.toThrow("already delegated");
    const names = new Set((await db.auditEvent.findMany({ where: { workspaceId: ws }, select: { eventName: true } })).map((e: { eventName: string }) => e.eventName));
    expect(names.has("task.assigned")).toBe(true);
    expect([...names].some((x) => x.includes("process_execution"))).toBe(true);
  });
});
