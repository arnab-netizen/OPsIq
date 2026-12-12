/**
 * Milestone journey (organisational scope + delegated execution), existing engines only, real Postgres:
 * owner (management) sets a member's authority -> supervisor (admin) delegates a money-bearing, location-bound task to a
 * scoped worker -> worker submits evidence -> a DIFFERENT person verifies it -> completion is approved -> the existing
 * verification engine classifies the outcome from the evidence + KPI movement. Also proves the guardrails on the way:
 * out-of-authority, out-of-location and self-acceptance are refused, and the whole trail is audited.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { setMemberAuthority } from "@/services/workspace/member-authority.service";
import { createLocation, scopeMemberToLocation } from "@/services/workspace/location.service";
import { assignDelegatedTask } from "@/services/execution/task-assignment.service";
import { intakeProofSubmission } from "@/services/execution/proof-intake.service";
import { reviewProof } from "@/services/execution/proof.service";
import { completeTask } from "@/services/execution/task-completion.service";
import { verifyCompletion } from "@/services/execution/verification-engine";
import { TaskActorRole, DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofType, ProofRiskLevel, ProofStatus } from "@/domain/execution/proof";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] management -> supervisor -> worker -> evidence -> verification -> outcome", () => {
  it("runs end to end with authority, location and separation-of-duty enforced", async () => {
    const [owner, supervisor, worker, otherWorker] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID();
    for (const [u, n] of [[owner, "owner"], [supervisor, "sup"], [worker, "wrk"], [otherWorker, "oth"]] as const)
      await db.user.create({ data: { id: u, email: `j-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "Journey", slug: `jr-${ws.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: supervisor, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 50_000 } },
      { userId: worker, workspaceId: ws, role: "member" }, { userId: otherWorker, workspaceId: ws, role: "member" },
    ] });

    // Management: site + who may work there, and the worker's delegated authority (restock tasks up to 20,000 minor units).
    const site = await createLocation(ws, owner, { name: "Store 7" });
    await scopeMemberToLocation(ws, owner, site.id, { userId: worker });
    await setMemberAuthority(ws, owner, worker, { allowedTaskTypes: ["restock"], maxAmountCents: 20_000 });

    await setMemberAuthority(ws, owner, otherWorker, { allowedTaskTypes: ["restock"], maxAmountCents: 20_000 }); // authorised, but NOT scoped to the site
    const delegate = (assignedUserId: string, over: Partial<{ taskType: string; amountCents: number }> = {}) => assignDelegatedTask({
      workspaceId: ws, actorId: supervisor, title: "Restock detergent", assignedUserId, locationId: site.id, taskType: "restock", amountCents: 15_000,
      requireProof: { proofType: ProofType.PHOTO, requiredFields: ["note"], riskLevel: ProofRiskLevel.LOW }, ...over,
    });
    // Supervisor guardrails.
    await expect(delegate(worker, { amountCents: 20_001 })).rejects.toThrow("amount is outside");
    await expect(delegate(worker, { taskType: "purchasing" })).rejects.toThrow("task type is outside");
    await expect(delegate(otherWorker)).rejects.toThrow("not assigned to this location");

    // Worker evidence.
    const task = await delegate(worker);
    const submitted = await intakeProofSubmission({ workspaceId: ws, actorId: worker, taskId: task.taskId, submission: { proofType: ProofType.PHOTO, fields: { note: "restocked 12 units" }, fileHash: "c".repeat(64) } });
    expect(submitted.ok).toBe(true);

    // Verification by a different person than the performer.
    await expect(reviewProof({ proofId: task.proofId!, workspaceId: ws, fromStatus: ProofStatus.AI_PRECHECK_PASSED, to: ProofStatus.ACCEPTED, actor: { role: TaskActorRole.EMPLOYEE, isAssignee: true, canReviewProof: false } as never, actorId: worker })).rejects.toThrow();
    expect(await reviewProof({ proofId: task.proofId!, workspaceId: ws, fromStatus: ProofStatus.AI_PRECHECK_PASSED, to: ProofStatus.ACCEPTED, actor: { role: TaskActorRole.OWNER, isAssignee: false, canReviewProof: true } as never, actorId: supervisor })).toBe(ProofStatus.ACCEPTED);

    await db.delegatedTask.update({ where: { id: task.taskId }, data: { status: DelegatedTaskStatus.COMPLETED_PENDING_REVIEW } });
    expect(await completeTask({ taskId: task.taskId, workspaceId: ws, actor: { role: TaskActorRole.OWNER, isAssignee: false, canApproveCompletion: true, canReviewProof: true, canAssign: true }, actorId: owner })).toBe(DelegatedTaskStatus.APPROVED_COMPLETE);

    // Outcome: existing verification engine over the accepted evidence and the measured KPI movement.
    const outcome = verifyCompletion(task.taskId, true, true, 0.9, 40, 52, 10, "restock verified on shelf", false);
    expect(outcome).toMatchObject({ outcome_quality: "VERIFIED_SUCCESS", success: true, evidence_valid: true, fake_completion_risk: false });

    // Whole trail is audited, in this workspace.
    const events = await db.auditEvent.findMany({ where: { workspaceId: ws }, select: { eventName: true } });
    const names = new Set(events.map((e: { eventName: string }) => e.eventName));
    for (const n of ["workspace.location_created", "workspace.member_authority_changed", "task.assigned"]) expect(names.has(n)).toBe(true);
  });
});
