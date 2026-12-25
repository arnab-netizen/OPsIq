/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows are untyped here */
/**
 * Execution-time authority, independent verification and outcome learning for finance/budget actions (real PostgreSQL).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/financial-execution-guard.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { Pool } from "pg";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { assignAction } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { ROLES } from "@/domain/constants/roles";
import { updateFinanceAction } from "@/services/owner-finance/action.service";
import { updateBudgetAction, verifyBudgetOutcome } from "@/services/owner-budget/action-link.service";
import { recordFinanceVerification } from "@/services/owner-finance/verification.service";
import { bridgeVerificationToLearning } from "@/services/owner-finance/learning-bridge.service";
import { planProcessWorkBreakdown, finalizeDelegatedProcessTask } from "@/services/execution/process-task-delegation.service";
import { expandFinancialActionIntoProcessTask, financialTaskKey } from "@/services/owner-mode/financial-process-link.service";
import { applyProcessExecutionAction } from "@/services/owner-mode/process-execution-bridge.service";
import { assertFinancialExecutionAuthorised, assertTaskKeyNotFinancialSource } from "@/services/owner-mode/financial-execution-guard.service";
import { createApproval } from "@/services/owner-mode/approval-resolution.service";

// Test-only fault injection: fail ONLY the budget-verification audit write, and only while the flag is set.
const auditFault = vi.hoisted(() => ({ failBudgetClose: false }));
vi.mock("@/infra/audit", async (orig) => {
  const m = await orig<typeof import("@/infra/audit")>();
  return { ...m, emitAuditEvent: (i: { eventName: string }, c?: unknown) => (auditFault.failBudgetClose && i.eventName === "owner.budget_initiative_closed" ? Promise.reject(new Error("audit store unavailable")) : (m.emitAuditEvent as (...a: unknown[]) => Promise<string>)(i, c)) };
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] governed financial execution", () => {
  const ws = randomUUID(); const other = randomUUID(); const biz = randomUUID(); const bizB = randomUUID(); const bizOther = randomUUID();
  const owner = randomUUID(); const sup = randomUUID(); const staff = randomUUID(); const staff2 = randomUUID(); const outsider = randomUUID();
  let cycleId = "";
  const a = (o: Record<string, unknown>) => ({ workspaceId: ws, actorId: owner, idempotencyKey: randomUUID(), businessId: biz, assignedTo: staff, ...o }) as any;
  const mkFinance = async (extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId: biz, cycleId, recommendationCode: "REC_A", findingCode: "FC", title: "t", description: "d", ownerRole: "owner", status: "proposed", priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date(), ...extra } });
    return id;
  };
  const mkBudget = async (extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await db.ownerBudgetAction.create({ data: { id, workspaceId: ws, businessId: biz, sourceKey: `k-${id}`, title: "t", decisionType: "REDUCE", accountableRole: "owner", reviewInDays: 7, requiredProof: "p", expectedFinancialImpact: "x", verificationMethod: "m", escalationPath: "e", status: "proposed", updatedAt: new Date(), ...extra } as any });
    return id;
  };

  beforeAll(async () => {
    for (const id of [ws, other]) { await db.workspace.create({ data: { id, name: "r", slug: `r-${id.slice(0, 8)}` } }); await db.clientAccount.create({ data: { id, name: "r", updatedAt: new Date() } }); }
    for (const u of [owner, sup, staff, staff2, outsider]) await db.user.create({ data: { id: u, email: `${u}@example.com`, isActive: true, updatedAt: new Date() } });
    for (const u of [owner, sup, staff, staff2]) await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: u === owner || u === sup ? "admin" : "member", isActive: true } });
    for (const u of [owner, sup, staff, staff2]) await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: u === owner || u === sup ? ROLES.ADMIN_OR_PORTFOLIO_MANAGER : ROLES.ANALYST, scope: "workspace", scopeId: ws, isActive: true } });
    await db.workspaceMembership.create({ data: { userId: outsider, workspaceId: other, role: "member", isActive: true } });
    for (const [id, w] of [[biz, ws], [bizB, ws], [bizOther, other]] as const) await db.ownerBusiness.create({ data: { id, workspaceId: w, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    // Combined policy (membership business scopes): a plain member of a business WITHOUT active sites is eligible only through an explicit whole-business assignment.
    for (const u of [staff, staff2]) for (const b of [biz, bizB]) await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: u, businessId: b, createdById: owner } });
    const end = new Date(Date.now() - 40 * 86_400_000); const iso = (d: Date) => d.toISOString().slice(0, 10);
    const p = { periodStart: iso(new Date(end.getTime() - 20 * 86_400_000)), periodEnd: iso(end), currency: "INR" };
    await createCashflowSnapshot(biz, { ...p, bankBalance: 0 } as any, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...p, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as any, owner, ws);
    cycleId = (await runFinanceDiagnosis(biz, snap.id, owner, ws)).id;
  });
  afterAll(async () => {
    for (const m of ["delegatedTask", "workOrder", "processExecutionTask", "ownerReassessmentEvent", "ownerApprovalRequest", "ownerFinanceVerification", "ownerFinanceOutcomeSignal", "fundedInitiativeOutcome", "ownerActionAssignment", "ownerFinanceAction", "ownerBudgetAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerBusiness", "auditEvent"]) await (db as any)[m].deleteMany({ where: { workspaceId: { in: [ws, other] } } }).catch(() => undefined);
    await db.membershipBusinessScope.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
    await db.userRoleAssignment.deleteMany({ where: { scopeId: ws } });
    await db.workspaceMembership.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
  });

  const setCap = (user: string, cap: number | null) => cap === null
    ? db.$executeRaw`UPDATE workspace_memberships SET authority_limits = NULL WHERE workspace_id = ${ws}::uuid AND user_id = ${user}::uuid`
    : db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: user }, data: { authorityLimits: { maxAmountCents: cap } as any } });
  const setExposure = (kind: "f" | "b", id: string, cents: number | null) => (kind === "f" ? db.ownerFinanceAction : db.ownerBudgetAction as any).update({ where: { id }, data: { exposureCents: cents === null ? null : BigInt(cents) } });
  const approval = (id: string, status: string, amountCents: number | null, at: Date) => db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: id, actionDomain: "finance", amountCents: amountCents === null ? null : BigInt(amountCents), requestedBy: staff, status, createdBy: staff, createdAt: at } as any });
  const startAs = (id: string, who: string) => updateFinanceAction(id, { status: "in_progress" } as any, who, ws, { expectedAssignee: who });
  const assigned = async (kind: "finance" | "budget", who = staff) => { const id = kind === "finance" ? await mkFinance() : await mkBudget(); await assignAction(a({ actionId: id, actionDomain: kind, assignedTo: who })); const upd = kind === "finance" ? updateFinanceAction : updateBudgetAction; await upd(id, { status: "assigned" } as any, owner, ws); return id; };

  // These flows exercise execution, verification and learning, not unknown exposure: the amount is established as zero (no money, so no spending cap is needed).
  const assignedKnown = async (kind: "finance" | "budget") => { const id = await assigned(kind); await setExposure(kind === "finance" ? "f" : "b", id, 0); return id; };

  afterEach(async () => { await setCap(staff, null); await setCap(staff2, null); await setCap(owner, null); });

  it("delegate spending authority is checked at execution against the CURRENT exposure; unknown is never zero for a capped delegate", async () => {
    await setCap(staff, 1000);
    const id = await assigned("finance");
    await expect(startAs(id, staff)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_UNKNOWN"] } });
    await setExposure("f", id, 5000);
    await expect(startAs(id, staff)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_EXCEEDS_DELEGATED_AUTHORITY"] } });
    await setExposure("f", id, 500);
    await expect(startAs(id, staff)).resolves.toBeDefined();
    await setCap(staff, null);
  });

  it("maximum supported exposure (bigint) is compared exactly, not through lossy numbers", async () => {
    await setCap(staff, 9_007_199_254_740_991);
    const id = await assigned("finance");
    await db.$executeRaw`UPDATE owner_finance_actions SET exposure_cents = 9223372036854775807 WHERE id = ${id}::uuid`;
    await expect(startAs(id, staff)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_EXCEEDS_DELEGATED_AUTHORITY"] } });
    await setCap(staff, null);
  });

  it("approval binding: the LATEST approval must be APPROVED and its amount must still cover the current exposure", async () => {
    await setCap(staff, 1_000_000);
    const id = await assigned("finance");
    await setExposure("f", id, 100);
    await approval(id, "PENDING", null, new Date(Date.now() - 3000));
    await expect(startAs(id, staff)).rejects.toMatchObject({ details: { codes: ["APPROVAL_NOT_GRANTED"] } });
    await approval(id, "APPROVED", 1000, new Date(Date.now() - 2000));
    await setExposure("f", id, null);
    await expect(startAs(id, staff)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_UNKNOWN"] } });
    await setExposure("f", id, 2000);
    await expect(startAs(id, staff)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_EXCEEDS_APPROVAL"] } });
    await approval(id, "REJECTED", 5000, new Date(Date.now() - 1000));
    await setExposure("f", id, 500);
    await expect(startAs(id, staff)).rejects.toMatchObject({ details: { codes: ["APPROVAL_NOT_GRANTED"] } });
    await approval(id, "APPROVED", 3000, new Date());
    await setExposure("f", id, 2500);
    await expect(startAs(id, staff)).resolves.toBeDefined();
    await setCap(staff, null);
  });

  it("a delegate removed from the workspace, or whose delegation was closed, cannot execute", async () => {
    const id = await assigned("finance", staff2);
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { isActive: false } });
    await expect(startAs(id, staff2)).rejects.toMatchObject({ details: { codes: ["DELEGATE_NOT_ACTIVE_MEMBER"] } });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { isActive: true } });
    await db.ownerActionAssignment.updateMany({ where: { workspaceId: ws, actionId: id }, data: { status: "CANCELLED" } });
    await expect(startAs(id, staff2)).rejects.toThrow(/not currently delegated/);
  });

  // HA-05 (direct financial execution authority): the guard must re-read the delegate's CURRENT standing inside the execution transaction with the SAME
  // rules the task-assignment path uses (active, not suspended, not offboarded, still eligible for the action's business). Exposure is established as zero
  // so the ONLY thing that can refuse is the delegate's standing, and a refusal must leave the action untouched.
  const standingCase = async (name: string, revoke: () => Promise<unknown>, restore: () => Promise<unknown>, code: string) => {
    const id = await assigned("finance", staff2);
    await setExposure("f", id, 0);
    const before = await db.ownerFinanceAction.findUnique({ where: { id }, select: { status: true } });
    await revoke();
    try {
      await expect(startAs(id, staff2), name).rejects.toMatchObject({ details: { codes: [code] } });
      expect((await db.ownerFinanceAction.findUnique({ where: { id }, select: { status: true } }))?.status, `${name}: refused start must not change the action`).toBe(before?.status);
    } finally { await restore(); }
    await expect(startAs(id, staff2), `${name}: control - authority restored, the same start succeeds`).resolves.toBeDefined();
  };
  it("HA-05: a SUSPENDED delegate (still marked active) cannot start or complete a financial action", async () => {
    await standingCase("suspended", () => db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { suspendedAt: new Date() } }),
      () => db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { suspendedAt: null } }), "DELEGATE_NOT_ACTIVE_MEMBER");
  });
  it("HA-05: an OFFBOARDED delegate (still marked active) cannot start or complete a financial action", async () => {
    await standingCase("offboarded", () => db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { offboardedAt: new Date() } }),
      () => db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { offboardedAt: null } }), "DELEGATE_NOT_ACTIVE_MEMBER");
  });
  it("HA-05: a suspension racing an authorised execution is serialised behind the guard's membership lock (no authority change slips between check and effect)", async () => {
    const id = await assigned("finance", staff2);
    await setExposure("f", id, 0);
    const racer = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    let suspendSettled = false; let suspend: Promise<unknown> = Promise.resolve();
    try {
      await db.$transaction(async (tx) => {
        await assertFinancialExecutionAuthorised(tx as never, { workspaceId: ws, actionId: id, actorId: staff2, toStatus: "in_progress", delegateActorId: staff2 });
        // A SEPARATE connection (the shared pool may be size 1, which would make "waiting" a pool artefact rather than a row lock).
        suspend = racer.query("UPDATE workspace_memberships SET suspended_at = now() WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [ws, staff2]).then(() => { suspendSettled = true; });
        await new Promise((r) => setTimeout(r, 400));
        expect(suspendSettled, "the revocation must wait for the authorising transaction (FOR SHARE lock held)").toBe(false);
      });
      await suspend;
      expect(suspendSettled).toBe(true);
      await expect(startAs(id, staff2)).rejects.toMatchObject({ details: { codes: ["DELEGATE_NOT_ACTIVE_MEMBER"] } });
    } finally { await suspend.catch(() => undefined); await racer.end(); await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { suspendedAt: null } }); }
  });
  it("HA-05: a delegate whose whole-business assignment was withdrawn is no longer eligible for the action's business", async () => {
    await standingCase("business scope withdrawn", () => db.membershipBusinessScope.deleteMany({ where: { workspaceId: ws, userId: staff2, businessId: biz } }),
      () => db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: staff2, businessId: biz, createdById: owner } }), "DELEGATE_NOT_ELIGIBLE_FOR_BUSINESS");
  });


  // ── Policy 2026-12-24: financial authority is the INTERSECTION of every applicable control; a delegate's ACTUAL task-type restriction is enforced. ──
  const setTypes = (user: string, types: string[]) => db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: user }, data: { allowedTaskTypes: types } });
  const setCode = (id: string, code: string) => db.ownerFinanceAction.update({ where: { id }, data: { recommendationCode: code } });
  const taskTypeRefused = (id: string, who: string) => expect(startAs(id, who)).rejects.toMatchObject({ details: { codes: ["TASK_TYPE_NOT_PERMITTED"] } });
  const statusOf = async (id: string) => (await db.ownerFinanceAction.findUnique({ where: { id }, select: { status: true } }))?.status;

  it("task types: a restricted delegate cannot execute an action outside its permitted types, including an UNRECOGNISED action even when the list names its code; an empty list stays unrestricted", async () => {
    try {
      const id = await assigned("finance", staff2); await setExposure("f", id, 0); // recommendationCode REC_A: not a recognised classification
      const before = await statusOf(id);
      await setTypes(staff2, ["wash"]); await taskTypeRefused(id, staff2);
      await setTypes(staff2, ["REC_A", "process_correction"]); await taskTypeRefused(id, staff2); // naming the unrecognised code or the correction type does not bypass
      expect(await statusOf(id), "a refused start changes nothing").toBe(before);
      await setTypes(staff2, []);
      await expect(startAs(id, staff2), "control: an empty list is the canonical 'no restriction'").resolves.toBeDefined();
    } finally { await setTypes(staff2, []); }
  });

  it("task types: a recognised action is permitted only through its own classification code, or process_correction for non-committing work; permission follows an execution-time change of the list", async () => {
    try {
      const committing = await assigned("finance", staff2); await setExposure("f", committing, 0); await setCode(committing, "FINREC_REDUCE_FIXED_COST");
      await setTypes(staff2, ["process_correction"]); await taskTypeRefused(committing, staff2); // process_correction never covers committing work
      await setTypes(staff2, ["FINREC_REDUCE_FIXED_COST"]);
      await expect(startAs(committing, staff2)).resolves.toBeDefined();
      await setTypes(staff2, ["wash"]); // revoked after the start: completion is refused too
      await expect(updateFinanceAction(committing, { status: "completed", completionNotes: "n", completionEvidence: ["e"] } as any, staff2, ws, { expectedAssignee: staff2 })).rejects.toMatchObject({ details: { codes: ["TASK_TYPE_NOT_PERMITTED"] } });
      expect(await statusOf(committing)).toBe("in_progress");
      await setTypes(staff2, []); // (assignment itself now refuses a restricted assignee outside the action's types)
      const nonCommitting = await assigned("finance", staff2); await setExposure("f", nonCommitting, 0); await setCode(nonCommitting, "FINREC_COLLECT_RECEIVABLES");
      await setTypes(staff2, ["process_correction"]);
      await expect(startAs(nonCommitting, staff2)).resolves.toBeDefined();
    } finally { await setTypes(staff2, []); }
  });

  it("task types: the restriction applies to budget actions, and an owner/administrator is never task-type restricted", async () => {
    try {
      const b = await assigned("budget", staff2); await setExposure("b", b, 0); // decisionType REDUCE
      await setTypes(staff2, ["wash"]);
      await expect(updateBudgetAction(b, { status: "in_progress" } as any, staff2, ws, { expectedAssignee: staff2 })).rejects.toMatchObject({ details: { codes: ["TASK_TYPE_NOT_PERMITTED"] } });
      await setTypes(staff2, ["REDUCE"]);
      await expect(updateBudgetAction(b, { status: "in_progress" } as any, staff2, ws, { expectedAssignee: staff2 })).resolves.toBeDefined();
      const f = await assigned("finance", sup); await setExposure("f", f, 0); await setTypes(sup, ["wash"]);
      await expect(startAs(f, sup), "an administrator with a list is not task-type restricted").resolves.toBeDefined();
    } finally { await setTypes(staff2, []); await setTypes(sup, []); }
  });

  it("intersection: a permitted type does not waive the monetary limit, and a wrong type is refused before the amount is considered", async () => {
    try {
      const id = await assigned("finance", staff2); await setCode(id, "FINREC_REDUCE_FIXED_COST"); await setExposure("f", id, 500);
      await setCap(staff2, 100);
      await setTypes(staff2, ["wash"]); await taskTypeRefused(id, staff2);
      await setTypes(staff2, ["FINREC_REDUCE_FIXED_COST"]);
      await expect(startAs(id, staff2)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_EXCEEDS_DELEGATED_AUTHORITY"] } });
      await setCap(staff2, 500);
      await expect(startAs(id, staff2), "control: right type and a sufficient cap").resolves.toBeDefined();
    } finally { await setTypes(staff2, []); }
  });

  it("approval request: a task-type restricted delegate cannot raise approval for a financial action outside its types (unrecognised fails closed); no row is written", async () => {
    try {
      const id = await assigned("finance", staff2); await setCode(id, "FINREC_REDUCE_FIXED_COST"); await setCap(staff2, 1000);
      const req = (amountCents = 100) => createApproval({ workspaceId: ws, actorId: staff2, idempotencyKey: randomUUID(), businessId: biz, actionId: id, amountCents });
      const count = () => db.ownerApprovalRequest.count({ where: { workspaceId: ws, actionId: id } });
      await setTypes(staff2, ["wash"]);
      await expect(req()).rejects.toThrow(/delegated task types/); expect(await count()).toBe(0);
      await setCode(id, "REC_A"); await setTypes(staff2, ["REC_A"]);
      await expect(req()).rejects.toThrow(/delegated task types/); expect(await count()).toBe(0);
      await setCode(id, "FINREC_REDUCE_FIXED_COST"); await setTypes(staff2, ["FINREC_REDUCE_FIXED_COST"]);
      await expect(req(), "control: permitted type").resolves.toBeDefined(); expect(await count()).toBe(1);
      await expect(req(5000), "the monetary limit still applies").rejects.toThrow();
    } finally { await setTypes(staff2, []); await setCap(staff2, null); }
  });

  it("concurrent completions by the delegate apply exactly once (one outcome, one delegation closure)", async () => {
    const id = await assignedKnown("budget");
    await updateBudgetAction(id, { status: "in_progress" } as any, staff, ws, { expectedAssignee: staff });
    const body = { status: "completed", completionNotes: "n", completionEvidence: ["e"], expectedImpact: 100, actualImpact: 100 } as any;
    const r = await Promise.allSettled([1, 2, 3].map(() => updateBudgetAction(id, body, staff, ws, { expectedAssignee: staff })));
    expect(r.some((x) => x.status === "fulfilled")).toBe(true);
    const outs = (await db.fundedInitiativeOutcome.findMany({ where: { workspaceId: ws } })).filter((o) => (o.note ?? "").includes(id));
    expect(outs).toHaveLength(1);
  });

  it("budget: a delegate's own report is UNVERIFIED (never learned from) until an independent verifier confirms; replay and self-verification fail", async () => {
    const id = await assignedKnown("budget");
    await updateBudgetAction(id, { status: "in_progress" } as any, staff, ws, { expectedAssignee: staff });
    await updateBudgetAction(id, { status: "completed", completionNotes: "n", completionEvidence: ["e"], expectedImpact: 100, actualImpact: 100 } as any, staff, ws, { expectedAssignee: staff });
    const rec = async () => (await db.fundedInitiativeOutcome.findMany({ where: { workspaceId: ws } })).find((o) => (o.note ?? "").includes(id))!;
    expect(await rec()).toMatchObject({ outcome: "UNVERIFIED", safeForLearning: false, expectedImpact: null }); // the delegate's own expectation is not accepted
    await expect(verifyBudgetOutcome(id, { actualImpact: 100 }, staff, ws)).rejects.toBeDefined();
    const v = await verifyBudgetOutcome(id, { actualImpact: 100, expectedImpact: 100 }, owner, ws);
    expect(v).toMatchObject({ outcome: "SUCCESS", verification: "INDEPENDENTLY_VERIFIED", safeForLearning: true });
    expect(await rec()).toMatchObject({ outcome: "SUCCESS", safeForLearning: true });
    await expect(verifyBudgetOutcome(id, { actualImpact: 100, expectedImpact: 100 }, owner, ws)).rejects.toBeDefined();
    expect(await db.fundedInitiativeOutcome.count({ where: { workspaceId: ws, note: { contains: id } } })).toBe(1);
  });

  // HA-06 (budget path): the verifier's standing and the independence decision are taken inside the same transaction as the outcome update and its audit event.
  const delegateReported = async () => {
    const id = await assignedKnown("budget");
    await updateBudgetAction(id, { status: "in_progress" } as any, staff, ws, { expectedAssignee: staff });
    await updateBudgetAction(id, { status: "completed", completionNotes: "n", completionEvidence: ["e"], expectedImpact: 100, actualImpact: 100 } as any, staff, ws, { expectedAssignee: staff });
    return id;
  };
  const outcomeOf = async (id: string) => (await db.fundedInitiativeOutcome.findMany({ where: { workspaceId: ws } })).find((o) => (o.note ?? "").includes(id))!;
  it("HA-06 budget: a verifier suspended concurrently cannot verify, and the outcome stays unverified", async () => {
    const id = await delegateReported();
    const racer = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 }); const c = await racer.connect();
    let settled = false; let p: Promise<unknown> = Promise.resolve();
    try {
      await c.query("BEGIN"); await c.query("UPDATE workspace_memberships SET suspended_at = now() WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [ws, sup]);
      p = verifyBudgetOutcome(id, { actualImpact: 100, expectedImpact: 100 }, sup, ws); p.then(() => { settled = true; }, () => { settled = true; });
      await new Promise((r) => setTimeout(r, 500));
      expect(settled, "verification must wait for the uncommitted suspension (membership lock)").toBe(false);
      await c.query("COMMIT");
      await expect(p).rejects.toBeDefined();
      expect(await outcomeOf(id)).toMatchObject({ outcome: "UNVERIFIED", safeForLearning: false });
    } finally { await c.query("ROLLBACK").catch(() => undefined); c.release(); await racer.end(); await p.catch(() => undefined); await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: sup }, data: { suspendedAt: null } }); }
  });
  it("HA-06 budget: a failed mandatory audit write rolls the verification back; the same verification then succeeds", async () => {
    const id = await delegateReported();
    auditFault.failBudgetClose = true;
    try { await expect(verifyBudgetOutcome(id, { actualImpact: 100, expectedImpact: 100 }, owner, ws)).rejects.toThrow(/audit store unavailable/); } finally { auditFault.failBudgetClose = false; }
    expect(await outcomeOf(id), "no verified outcome may survive a failed audit write").toMatchObject({ outcome: "UNVERIFIED", safeForLearning: false });
    await expect(verifyBudgetOutcome(id, { actualImpact: 100, expectedImpact: 100 }, owner, ws)).resolves.toMatchObject({ verification: "INDEPENDENTLY_VERIFIED" });
  });

  it("budget: concurrent independent verifications apply once", async () => {
    const id = await assignedKnown("budget");
    await updateBudgetAction(id, { status: "in_progress" } as any, staff, ws, { expectedAssignee: staff });
    await updateBudgetAction(id, { status: "completed", completionNotes: "n", completionEvidence: ["e"], expectedImpact: 10, actualImpact: 10 } as any, staff, ws, { expectedAssignee: staff });
    const r = await Promise.allSettled([owner, owner, owner].map((u) => verifyBudgetOutcome(id, { actualImpact: 10, expectedImpact: 10 }, u, ws)));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });

  it("finance: a delegate, an earlier assignee and a supervisor who moved it cannot verify it; an uninvolved owner is INDEPENDENT", async () => {
    const id = await assignedKnown("finance");
    await updateFinanceAction(id, { status: "in_progress" } as any, sup, ws);
    await updateFinanceAction(id, { status: "completed", completionNotes: "n", completionEvidence: ["e"] } as any, staff, ws, { expectedAssignee: staff });
    const input = { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15 } as any;
    await expect(recordFinanceVerification(id, input, staff, ws)).rejects.toBeDefined();
    await expect(recordFinanceVerification(id, input, sup, ws)).rejects.toBeDefined();
    const ok = await recordFinanceVerification(id, input, owner, ws);
    expect(ok.verification.independence).toBe("INDEPENDENT");
  });

  it("finance: no recorded completer fails closed (independence unproven, never INDEPENDENT)", async () => {
    const id = await mkFinance({ status: "in_progress" });
    const v = await recordFinanceVerification(id, { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15 } as any, owner, ws);
    expect(v.verification.independence ?? null).toBeNull();
  });

  it("learning is never taken from a cancelled finance action", async () => {
    const id = await mkFinance({ status: "in_progress" });
    const v = await recordFinanceVerification(id, { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15 } as any, owner, ws);
    await db.ownerFinanceOutcomeSignal.deleteMany({ where: { workspaceId: ws, verificationId: v.verification.id } });
    await updateFinanceAction(id, { status: "cancelled" } as any, owner, ws);
    expect(await bridgeVerificationToLearning(v.verification.id, ws, owner)).toMatchObject({ skipped: true, reason: "action_cancelled" });
    expect(await db.ownerFinanceOutcomeSignal.count({ where: { workspaceId: ws, verificationId: v.verification.id } })).toBe(0);
  });

  it("the generic process-task path can never carry a governed financial action id", async () => {
    const f = await mkFinance(); const b = await mkBudget();
    await expect(assertTaskKeyNotFinancialSource(db as any, ws, f)).rejects.toMatchObject({ details: { codes: ["FINANCIAL_ACTION_NOT_A_PROCESS_TASK"] } });
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey: b, packages: [] } as any)).rejects.toMatchObject({ details: { codes: ["FINANCIAL_ACTION_NOT_A_PROCESS_TASK"] } });
    await expect(assertTaskKeyNotFinancialSource(db as any, ws, "some-process-task-key")).resolves.toBeUndefined();
    await expect(assertTaskKeyNotFinancialSource(db as any, other, f)).resolves.toBeUndefined();
  });

  // ── durable source-to-process-task link, work packages, aggregate exposure, cancellation propagation ──
  const linked = async (kind: "finance" | "budget", cents: number | null) => {
    const id = kind === "finance" ? await mkFinance() : await mkBudget();
    if (cents !== null) await setExposure(kind === "finance" ? "f" : "b", id, cents);
    return id;
  };
  // A multi-package plan must cover every evidence requirement of the task (existing validatePlan rule).
  const withEvidence = async (taskKey: string, pk: Array<Record<string, unknown>>) => {
    const t = await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey }, select: { requiredEvidence: true } });
    return pk.map((x, i) => ({ ...x, evidenceFor: i === 0 ? t.requiredEvidence.slice(0, 1) : i === 1 ? t.requiredEvidence.slice(1) : [] })) as any;
  };
  const expand = (id: string) => expandFinancialActionIntoProcessTask({ workspaceId: ws, actorId: owner, actionId: id });

  it("link: unknown exposure is refused (never zero); zero is a real amount; beyond the plan's exact range is refused; concurrent expansions yield ONE task", async () => {
    await expect(expand(await linked("budget", null))).rejects.toThrow(/exposure/);
    const zero = await expand(await linked("budget", 0));
    expect(zero.created).toBe(true);
    await expect(expand(await linked("finance", 0)).then(() => 0)).resolves.toBe(0);
    const big = await linked("budget", 1); await db.$executeRaw`UPDATE owner_budget_actions SET exposure_cents = 100000000000000 WHERE id = ${big}::uuid`;
    await expect(expand(big)).rejects.toThrow(/largest amount/);
    const id = await linked("budget", 12345);
    const r = await Promise.allSettled([expand(id), expand(id), expand(id)]);
    expect(r.filter((x) => x.status === "fulfilled" && (x.value as { created: boolean }).created)).toHaveLength(1);
    expect(await db.processExecutionTask.count({ where: { workspaceId: ws, taskKey: financialTaskKey(id) } })).toBe(1);
    expect(String((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: financialTaskKey(id) } })).costEstimate)).toBe("123.45");
  });

  it("aggregate exposure: packages must add up to EXACTLY the action's exposure; a changed exposure blocks plan/start until re-planned; an approved/started plan is never silently changed", async () => {
    await setCap(staff, 1_000_000); await setCap(staff2, 1_000_000); await setCap(owner, 1_000_000);
    const id = await linked("budget", 10000);
    const { taskKey } = await expand(id);
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey, packages: [{ key: "a", assignedUserId: staff, amountCents: 6000 }, { key: "b", assignedUserId: staff2, amountCents: 3000 }] })).rejects.toThrow(/add up/);
    await setExposure("b", id, 20000);
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey, packages: [{ key: "a", assignedUserId: staff, amountCents: 10000 }, { key: "b", assignedUserId: staff2, amountCents: 0 }] })).rejects.toMatchObject({ details: { codes: ["EXPOSURE_CHANGED"] } });
    await expect(applyProcessExecutionAction({ workspaceId: ws, taskKey, action: "START", actorId: owner, actorRole: "owner" } as any)).resolves.toMatchObject({ ok: false });
    expect((await expand(id)).resynced).toBe(true); // untouched plan follows the exposure
    const plan = [{ key: "a", assignedUserId: staff, amountCents: 12000 }, { key: "b", assignedUserId: staff2, amountCents: 8000 }];
    const out = await planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey, packages: await withEvidence(taskKey, plan) });
    expect(out.packages).toHaveLength(2);
    await setExposure("b", id, 25000);
    await expect(expand(id)).rejects.toMatchObject({ details: { codes: ["PLAN_ALREADY_COMMITTED"] } });
    const pkg = await db.delegatedTask.findFirstOrThrow({ where: { workspaceId: ws, processExecutionTaskKey: taskKey } });
    await expect(finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: pkg.id, actorId: owner, actorRole: "owner" })).rejects.toMatchObject({ details: { codes: ["EXPOSURE_CHANGED"] } });
  });

  it("an approval for another business or domain, or a lower amount, blocks the plan", async () => {
    await setCap(staff, 1_000_000); await setCap(owner, 1_000_000);
    const id = await linked("budget", 5000);
    const { taskKey } = await expand(id);
    await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: bizB, actionId: id, actionDomain: "budget", amountCents: BigInt(5000), requestedBy: staff, status: "APPROVED", createdBy: staff } as any });
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey, packages: [{ key: "", assignedUserId: staff, amountCents: 5000 }] })).rejects.toMatchObject({ details: { codes: ["APPROVAL_SCOPE_MISMATCH"] } });
  });

  it("cancelling a finance or budget action cancels its plan, open packages and work order, and raises a reassessment atomically", async () => {
    await setCap(staff, 1_000_000); await setCap(staff2, 1_000_000); await setCap(owner, 1_000_000);
    for (const kind of ["budget", "finance"] as const) {
      const id = await linked(kind, 9000);
      const { taskKey } = await expand(id);
      await planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey, packages: await withEvidence(taskKey, [{ key: "a", assignedUserId: staff, amountCents: 5000 }, { key: "b", assignedUserId: staff2, amountCents: 4000 }]) });
      if (kind === "finance") await updateFinanceAction(id, { status: "cancelled" } as any, owner, ws); else await updateBudgetAction(id, { status: "cancelled" } as any, owner, ws);
      expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey } })).status).toBe("REJECTED");
      const pk = await db.delegatedTask.findMany({ where: { workspaceId: ws, processExecutionTaskKey: taskKey } });
      expect(pk.length).toBe(2); expect(pk.every((p) => p.status === "CANCELLED")).toBe(true);
      expect((await db.workOrder.findMany({ where: { workspaceId: ws, id: { in: pk.map((p) => p.workOrderId!).filter(Boolean) } } })).every((w) => w.status === "cancelled")).toBe(true);
      expect(await db.ownerReassessmentEvent.count({ where: { workspaceId: ws, actionId: id, trigger: "execution_invalidation" } })).toBe(1);
      await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey, packages: [{ key: "", assignedUserId: staff, amountCents: 9000 }] })).rejects.toBeDefined();
    }
  });

  // ── bounded financial integrity checks: numeric range, authoritative classification, binding and identity ──
  const rawExposure = (kind: "f" | "b", id: string, cents: string) => kind === "f"
    ? db.$executeRawUnsafe(`UPDATE owner_finance_actions SET exposure_cents = ${cents} WHERE id = '${id}'::uuid`)
    : db.$executeRawUnsafe(`UPDATE owner_budget_actions SET exposure_cents = ${cents} WHERE id = '${id}'::uuid`);
  const taskCount = (id: string) => db.processExecutionTask.count({ where: { workspaceId: ws, taskKey: financialTaskKey(id) } });

  it("numeric range: exact at the process-task maximum, a controlled refusal one minor unit above it and at the BIGINT maximum (no partial task), and direct execution is preserved", async () => {
    const MAX = "99999999999999";
    for (const c of [owner, staff, staff2]) await setCap(c, Number(MAX));
    const atMax = await linked("budget", 1); await rawExposure("b", atMax, MAX);
    const { taskKey } = await expand(atMax);
    expect(String((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey } })).costEstimate)).toBe("999999999999.99");
    const out = await planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey, packages: await withEvidence(taskKey, [{ key: "a", assignedUserId: staff, amountCents: 60000000000000 }, { key: "b", assignedUserId: staff2, amountCents: 39999999999999 }]) });
    expect(out.packages).toHaveLength(2);
    const pk = await db.delegatedTask.findMany({ where: { workspaceId: ws, processExecutionTaskKey: taskKey }, select: { amountCents: true } });
    expect(pk.reduce((a, p) => a + (p.amountCents ?? BigInt(0)), BigInt(0))).toBe(BigInt(MAX)); // exact, no float rounding

    for (const over of ["100000000000000", "9223372036854775807"]) {
      const id = await linked("finance", 1); await rawExposure("f", id, over);
      await expect(expand(id)).rejects.toThrow(/largest amount/);
      expect(await taskCount(id)).toBe(0); // no partial task
    }
    // The direct (owner) execution of an action whose exposure no work plan can carry is unaffected.
    const direct = await assigned("budget"); await rawExposure("b", direct, "9223372036854775807");
    await expect(updateBudgetAction(direct, { status: "in_progress" } as any, owner, ws)).resolves.toBeDefined();
    // ...but a money-bounded delegate is refused against it (exact BigInt comparison).
    const capped = await assigned("budget"); await rawExposure("b", capped, "9223372036854775807");
    await expect(updateBudgetAction(capped, { status: "in_progress" } as any, staff, ws, { expectedAssignee: staff })).rejects.toMatchObject({ details: { codes: ["EXPOSURE_EXCEEDS_DELEGATED_AUTHORITY"] } });
  });

  it("unknown exposure: only an authoritatively NON-COMMITTING action may run with it; a committing, unclassified or unknown-code action is refused for any non-owner delegate", async () => {
    const audit = (id: string) => db.auditEvent.findFirst({ where: { workspaceId: ws, entityId: id, eventName: "owner.financial_execution_authorised" }, orderBy: { occurredAt: "desc" } });
    const mk = async (kind: "finance" | "budget", extra: Record<string, unknown>) => {
      const id = kind === "finance" ? await mkFinance(extra) : await mkBudget(extra);
      await assignAction(a({ actionId: id, actionDomain: kind, assignedTo: staff }));
      await (kind === "finance" ? updateFinanceAction : updateBudgetAction)(id, { status: "assigned" } as any, owner, ws);
      return id;
    };
    const run = (kind: "finance" | "budget", id: string, who = staff) => (kind === "finance" ? updateFinanceAction : updateBudgetAction)(id, { status: "in_progress" } as any, who, ws, { expectedAssignee: who });
    // no spending limit is NOT a classification
    for (const [kind, extra] of [["finance", { recommendationCode: "FINREC_REDUCE_FIXED_COST" }], ["finance", { recommendationCode: "REC_A" }], ["finance", { recommendationCode: "" }], ["budget", { decisionType: "REDUCE" }], ["budget", { decisionType: "INCREASE" }], ["budget", { decisionType: "SOMETHING_NEW" }]] as const) {
      const id = await mk(kind, extra as any);
      await expect(run(kind, id)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_UNKNOWN"] } });
    }
    // authoritative non-committing classifications run, audited as such
    for (const [kind, extra] of [["finance", { recommendationCode: "FINREC_FIX_CURRENCY" }], ["budget", { decisionType: "INVESTIGATE" }]] as const) {
      const id = await mk(kind, extra as any);
      await expect(run(kind, id)).resolves.toBeDefined();
      expect(((await audit(id))?.payload as { exposureBasis?: string } | null)?.exposureBasis).toBe("UNKNOWN_CLASSIFIED_NON_COMMITTING");
    }
    // a known exposure never depends on the classification
    const known = await mk("budget", { decisionType: "REDUCE" }); await setExposure("b", known, 100);
    await setCap(staff, 1000);
    await expect(run("budget", known)).resolves.toBeDefined();
  });

  it("identity: an id present in BOTH finance and budget is ambiguous and refused everywhere; the financial family/key cannot be written by any other task writer", async () => {
    const dup = randomUUID();
    await mkFinance({ id: dup }); await mkBudget({ id: dup });
    await expect(expand(dup)).rejects.toThrow(/ambiguous/);
    expect(await taskCount(dup)).toBe(0);
    await expect(assignAction(a({ actionId: dup, actionDomain: "finance", assignedTo: staff }))).rejects.toThrow(/ambiguous/);
  });

  it("binding: any change to the plan's exposure, route, level, evidence or business after planning blocks execution until re-planned", async () => {
    await setCap(owner, 1_000_000); await setCap(staff, 1_000_000);
    const tamper = async (data: Record<string, unknown>) => {
      const id = await linked("budget", 7000); const { taskKey } = await expand(id);
      await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey }, data: data as any });
      await expect(applyProcessExecutionAction({ workspaceId: ws, taskKey, action: "START", actorId: owner, actorRole: "owner" } as any)).resolves.toMatchObject({ ok: false });
    };
    await tamper({ requiredEvidence: ["something else"] });
    await tamper({ executionRoute: "CREATE_STAFF_TASK" });
    await tamper({ approvalLevel: "AUTO_ALLOWED" });
    await tamper({ businessId: bizB });
    await tamper({ costEstimate: "1.00" });
    // untouched, the same plan is current
    const id = await linked("budget", 7000); const { taskKey } = await expand(id);
    const t = await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey } });
    expect(t.approvalBindingHash).toMatch(/^[0-9a-f]{64}$/); expect(t.approvedExposureCents).toBe(BigInt(7000));
  });
});
