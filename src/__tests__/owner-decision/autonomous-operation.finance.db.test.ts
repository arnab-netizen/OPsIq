/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows and route payloads are untyped */
/**
 * Operating acceptance on the Finance domain, through the REAL canonical route enforcement (only session/policy facts
 * are faked) and the existing services. Establishes, beyond the stage-by-stage service walk:
 *  - one selected decision correlates authority → execution → proof → outcome → reassessment by the action's own id;
 *  - execution is by a RESTRICTED staff delegate (no owner capability), not a second owner-level user;
 *  - queued work whose standing authority was revoked is refused/returned to the owner at execution time;
 *  - the cron producer + production handler registry (no manual stage calls) monitor overdue delegated work and route it to reassessment;
 *  - an unapproved learning candidate is admitted but NOT consumed by the next diagnosis (governed eligibility).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-decision/autonomous-operation.finance.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { updateFinanceAction } from "@/services/owner-finance/action.service";
import { recordFinanceVerification } from "@/services/owner-finance/verification.service";
import { assignAction } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { recordStandingInstruction } from "@/services/owner-mode/owner-load.service";
import { resolveOwnerApproval } from "@/services/owner-mode/owner-approval-resolution.service";
import { measureOwnerWorkload } from "@/services/owner-mode/owner-workload-measure.service";
import { getAutomationContext } from "@/services/owner-mode/automation-context.service";
import { getFinanceEffectivenessMap } from "@/services/owner-finance/effectiveness.service";

let actor = ""; let mockWs = ""; const staffIds = new Set<string>();
const session = () => ({ user: { id: actor, email: "a@example.com", name: "A", isActive: true }, sessionId: "s", expiresAt: new Date(Date.now() + 86400000) });
vi.mock("@/services/auth", () => ({
  getSessionFact: vi.fn(async () => ({ valid: true, session: session() })),
  getSession: vi.fn(async () => session()),
  getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: { userId: actor, roles: [{ role: staffIds.has(actor) ? ROLES.ANALYST : ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: mockWs }], engagementMemberships: [] } })),
}));

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const json = { "content-type": "application/json" };
async function patch(modPath: "execute" | "owner", actionId: string, body: unknown) {
  const mod = modPath === "execute" ? await import("@/app/api/owner/finance/actions/[actionId]/execute/route") : await import("@/app/api/owner/finance/actions/[actionId]/route");
  const req = new NextRequest(`http://localhost/api/owner/finance/actions/${actionId}`, { method: "PATCH", body: JSON.stringify(body), headers: json });
  return mod.PATCH(req, { params: Promise.resolve({ actionId }) });
}
async function revoke(id: string) {
  const mod = await import("@/app/api/owner/standing-instructions/[id]/revoke/route");
  return mod.POST(new NextRequest(`http://localhost/x/${id}/revoke`, { method: "POST", body: JSON.stringify({ reason: "withdrawn" }), headers: json }), { params: Promise.resolve({ id }) });
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] autonomous operation on Finance: correlated, delegated, revalidated, scheduled", () => {
  const ws = randomUUID(); const biz = randomUUID(); const owner = randomUUID(); const staff = randomUUID(); const verifier = randomUUID();
  beforeAll(async () => {
    mockWs = ws; staffIds.add(staff);
    await db.workspace.create({ data: { id: ws, name: "auto", slug: `auto-${ws.slice(0, 8)}` } });
    await db.clientAccount.create({ data: { id: ws, name: "auto", updatedAt: new Date() } });
    for (const [u, role] of [[owner, ROLES.ADMIN_OR_PORTFOLIO_MANAGER], [verifier, ROLES.ADMIN_OR_PORTFOLIO_MANAGER], [staff, ROLES.ANALYST]] as const) {
      await db.user.create({ data: { id: u, email: `${u}@example.com`, isActive: true, updatedAt: new Date() } });
      await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: u === staff ? "member" : u === owner ? "owner" : "admin", isActive: true } });
      await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role, scope: "workspace", scopeId: ws, isActive: true } });
    }
    await db.ownerBusiness.create({ data: { id: biz, workspaceId: ws, name: "biz", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    for (const u of [staff]) await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: u, businessId: biz } });
  });
  afterAll(async () => {
    await db.ownerFinanceOutcomeSignal.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.controlledLearningCandidateAuditEntry.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.controlledLearningCandidate.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    for (const m of ["ownerReassessmentEvent", "scheduledTask", "ownerActionAssignment", "ownerFinanceVerification", "ownerFinanceAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerStandingInstruction", "ownerBusiness", "auditEvent"]) await (db as any)[m].deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.membershipBusinessScope.deleteMany({ where: { workspaceId: ws } });
    await db.userRoleAssignment.deleteMany({ where: { scopeId: ws } });
    await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
    await db.clientAccount.deleteMany({ where: { id: ws } });
    await db.workspace.deleteMany({ where: { id: ws } });
    await db.user.deleteMany({ where: { id: { in: [owner, staff, verifier] } } });
  });

  it("one decision flows authority → staff execution → proof → outcome → reassessment; revoked authority stops queued work; scheduler monitors the rest", async () => {
    // Facts → condition → diagnosis → ranked alternatives (owner)
    actor = owner;
    const end = new Date(Date.now() - 40 * DAY); const p = { periodStart: iso(new Date(end.getTime() - 20 * DAY)), periodEnd: iso(end) };
    await createCashflowSnapshot(biz, { ...p, currency: "INR", bankBalance: 0 } as any, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...p, currency: "INR", revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as any, owner, ws);
    const cycle = await runFinanceDiagnosis(biz, snap.id, owner, ws);
    // These flows exercise delegation, proof and learning; the amount is established as zero so no spending cap or classification is in question.
    await db.ownerFinanceAction.updateMany({ where: { cycleId: cycle.id }, data: { exposureCents: BigInt(0) } });
    const actions = await db.ownerFinanceAction.findMany({ where: { cycleId: cycle.id }, orderBy: { priorityScore: "desc" } });
    expect(actions.length).toBeGreaterThanOrEqual(3);
    const [A, B, C] = actions;

    // Decision + delegation: the owner selects A, B and C and assigns each to the restricted staff user
    for (const [a, due] of [[A, 7 * DAY], [B, 7 * DAY], [C, -2 * DAY]] as const) {
      await updateFinanceAction(a.id, { status: "assigned", assignedTo: staff } as any, owner, ws);
      await assignAction({ workspaceId: ws, actorId: owner, idempotencyKey: `asg-${a.id}`, businessId: biz, actionId: a.id, actionDomain: "finance", assignedTo: staff, dueAt: new Date(Date.now() + due).toISOString() });
    }

    // Authority: a standing instruction (owner) authorises routine A and B; each decision is keyed by its action id
    await recordStandingInstruction({ workspaceId: ws, businessId: biz, actorId: owner, actorIsOwner: true, scope: "finance.routine", allowedActionTypes: [A.recommendationCode, B.recommendationCode], forbiddenActionTypes: ["pay_vendor"], riskClass: "low" });
    for (const a of [A, B]) {
      const r = await resolveOwnerApproval({ workspaceId: ws, scope: "finance.routine", contentHash: a.id.replace(/-/g, "").padEnd(64, "0"), riskClass: "low", actionType: a.recommendationCode, businessId: biz, subjectRef: a.id });
      expect(r).toMatchObject({ outcome: "auto_handled", handledByOpsIQ: true });
    }
    const authority = await db.auditEvent.findFirst({ where: { workspaceId: ws, eventName: "owner.approval_auto_handled", entityId: A.id } });
    expect((authority!.payload as any).instructionId).toBeTruthy();

    // Restricted delegate: staff cannot use the owner route, cannot reassign, cannot touch another's action, can execute own
    actor = staff;
    expect((await patch("owner", A.id, { status: "in_progress" })).status).toBe(403);
    expect((await patch("execute", A.id, { assignedTo: owner })).status).toBe(403);
    await db.ownerFinanceAction.update({ where: { id: A.id }, data: { assignedTo: owner } });
    expect((await patch("execute", A.id, { status: "in_progress" })).status).toBe(403); // not assigned to staff
    await db.ownerFinanceAction.update({ where: { id: A.id }, data: { assignedTo: staff } });
    expect((await patch("execute", A.id, { status: "completed" })).status).toBeGreaterThanOrEqual(400); // evidence required, and not started
    expect((await patch("execute", A.id, { status: "in_progress" })).status).toBe(200);
    const doneRes = await patch("execute", A.id, { status: "completed", completionNotes: "Reminders sent to overdue customers", completionEvidence: ["sent-log 2026-12-07"] });
    expect(doneRes.status).toBe(200);
    const done = await db.ownerFinanceAction.findFirst({ where: { id: A.id } });
    expect(done).toMatchObject({ status: "completed", completedByActorId: staff });

    // Proof → outcome: an independent owner-level verifier (not the staff completer) measures against A
    actor = verifier;
    const { verification } = await recordFinanceVerification(A.id, { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15, evidence: ["bank statement 2026-12"] } as any, verifier, ws);
    expect(verification).toMatchObject({ actionId: A.id, independence: "INDEPENDENT", recordedByActorId: verifier });
    expect(verification.recordedByActorId).not.toBe(done!.completedByActorId);
    const signal = await db.ownerFinanceOutcomeSignal.findFirst({ where: { workspaceId: ws, verificationId: verification.id } });
    expect(signal).toMatchObject({ actionId: A.id });
    expect(signal!.learningCandidateId).toBeTruthy(); // governed learning admission

    // Reassessment correlated to the same action by the system itself (completion trigger), and the delegation closed on its own record
    const reassess = await db.auditEvent.findFirst({ where: { workspaceId: ws, eventName: "owner.finance_reassessment_triggered" } });
    expect((reassess!.payload as any).triggerActionId).toBe(A.id);
    expect((await db.ownerActionAssignment.findFirst({ where: { workspaceId: ws, actionId: A.id } }))!.status).toBe("COMPLETED");
    // every stage of the one decision is addressable by its id: authority, execution, completion, verification
    const chain = await db.auditEvent.findMany({ where: { workspaceId: ws, entityId: A.id }, select: { eventName: true } });
    expect(chain.map((e: any) => e.eventName)).toEqual(expect.arrayContaining(["owner.approval_auto_handled", "owner.finance_action_updated", "owner.finance_action_completed"]));

    // Governed learning: the admitted candidate is unapproved, so the next diagnosis does not consume it
    const map = await getFinanceEffectivenessMap(ws, [signal!.findingCode]);
    expect(map.get(signal!.findingCode)?.modifier ?? 0).toBe(0);

    // Queued-work authority revalidation: the owner revokes the instruction; B (authorised earlier, still queued) is refused for the delegate
    const instruction = await db.ownerStandingInstruction.findFirst({ where: { workspaceId: ws, status: "active" } });
    // negative control: an administrator (the separate verifier) and the restricted delegate cannot revoke an owner-only standing instruction
    for (const who of [verifier, staff]) { actor = who; expect((await revoke(instruction!.id)).status).toBe(403); }
    expect((await db.ownerStandingInstruction.findFirst({ where: { id: instruction!.id } }))!.status).toBe("active");
    actor = owner;
    expect((await revoke(instruction!.id)).status).toBe(200);
    actor = staff;
    const blocked = await patch("execute", B.id, { status: "in_progress" });
    expect(blocked.status).toBe(409);
    expect((await db.ownerFinanceAction.findFirst({ where: { id: B.id } }))!.status).toBe("assigned");
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "owner.gate_promotion_blocked", entityId: B.id } })).toBe(1);
    expect(await db.ownerAttentionEvent.count({ where: { workspaceId: ws, sourceRef: B.id, ownerDecisionRequired: true } })).toBeGreaterThan(0);
    expect(await db.ownerStandingInstruction.count({ where: { workspaceId: ws } })).toBe(1); // revoked, never deleted

    // Scheduler-triggered monitoring + reassessment: the cron's own producer enqueues the work and the production handler
    // registry runs it (this workspace's task only — a global drain would claim other suites' due tasks). C was never executed and is overdue.
    const { enqueueDueAssignmentMonitorTasks } = await import("@/services/scheduler/scheduler-producers");
    const { getProductionTaskHandlers } = await import("@/infra/scheduler-handlers");
    const { DatabaseSchedulerProvider } = await import("@/infra/scheduler");
    expect((await enqueueDueAssignmentMonitorTasks()).enqueued).toBeGreaterThanOrEqual(1);
    const task = await db.scheduledTask.findFirst({ where: { workspaceId: ws, taskName: "assignment-monitor" } });
    expect(await new DatabaseSchedulerProvider().processTaskById(task!.id, getProductionTaskHandlers())).toBe(true);
    expect((await db.ownerActionAssignment.findFirst({ where: { workspaceId: ws, actionId: C.id } }))).toMatchObject({ status: "STALLED", stallDetected: true });
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "owner.action_stall_detected" } })).toBe(1);
    expect(await db.ownerReassessmentEvent.count({ where: { workspaceId: ws, actionId: C.id, trigger: "execution_invalidation" } })).toBe(1);

    // Truthful workload: auto-handled and delegated work is measured from records; nothing is counted as an owner decision completed
    const w = await measureOwnerWorkload(ws);
    expect(w.current.handledByOpsIQ).toBeGreaterThanOrEqual(2);
    expect(w.current.delegated).toBe(3);
    expect(w.current.delegatedCompleted).toBe(1);
    expect(w.current.decisionsCompleted).toBe(0);

    // Activation context reports the same state back to the owner
    const ctxNow = await getAutomationContext(ws);
    expect(ctxNow).toMatchObject({ standingPolicies: { active: 0, revoked: 1 }, delegation: { stalled: 1, completed: 1 } });
    expect(ctxNow.reassessment.open).toBeGreaterThanOrEqual(1);
    expect(ctxNow.ownerDecisionsRaised).toBeGreaterThanOrEqual(1);
  }, 120_000);
});
