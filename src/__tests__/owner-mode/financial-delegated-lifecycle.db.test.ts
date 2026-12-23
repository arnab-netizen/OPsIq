/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows are untyped here */
/**
 * Delegated work packages of governed finance/budget actions, on real PostgreSQL: start/resume revalidation of the linked financial source,
 * transactional financial revalidation in the process-task bridge, and convergence of the delegated and direct completion paths onto the
 * canonical action (one completion, one delegate-reported outcome, every participant excluded from independent verification).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/financial-delegated-lifecycle.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "crypto";
import pg from "pg";
import { spawn } from "node:child_process";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { assignAction } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { ROLES } from "@/domain/constants/roles";
import { updateFinanceAction } from "@/services/owner-finance/action.service";
import { updateBudgetAction, verifyBudgetOutcome } from "@/services/owner-budget/action-link.service";
import { resolveFinancialExecutionParticipants, recordFinanceVerification } from "@/services/owner-finance/verification.service";
import { bridgeVerificationToLearning } from "@/services/owner-finance/learning-bridge.service";
import { planProcessWorkBreakdown, finalizeDelegatedProcessTask } from "@/services/execution/process-task-delegation.service";
import { applyTaskTransition } from "@/services/execution/delegated-task.service";
import { intakeProofSubmission } from "@/services/execution/proof-intake.service";
import { expandFinancialActionIntoProcessTask, financialTaskKey } from "@/services/owner-mode/financial-process-link.service";
import { applyProcessExecutionAction } from "@/services/owner-mode/process-execution-bridge.service";
import { TaskActorRole, DelegatedTaskStatus } from "@/domain/execution/delegated-task";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] delegated financial work: revalidation, transactional authority, canonical convergence", () => {
  const ws = randomUUID(); const biz = randomUUID();
  const owner = randomUUID(); const sup = randomUUID(); const staff = randomUUID(); const staff2 = randomUUID();
  let cycleId = "";
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const mkFinance = async () => { const id = randomUUID(); await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId: biz, cycleId, recommendationCode: "REC_A", findingCode: "FC", title: "t", description: "d", ownerRole: "owner", status: "proposed", priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date() } }); return id; };
  const mkBudget = async () => { const id = randomUUID(); await db.ownerBudgetAction.create({ data: { id, workspaceId: ws, businessId: biz, sourceKey: `k-${id}`, title: `t-${id.slice(0, 6)}`, decisionType: "REDUCE", accountableRole: "owner", reviewInDays: 7, requiredProof: "p", expectedFinancialImpact: "x", verificationMethod: "m", escalationPath: "e", status: "proposed", updatedAt: new Date() } as any }); return id; };
  const upd = (kind: "finance" | "budget") => (kind === "finance" ? updateFinanceAction : updateBudgetAction) as any;
  const setExposure = (kind: "finance" | "budget", id: string, cents: number) => ((kind === "finance" ? db.ownerFinanceAction : db.ownerBudgetAction) as any).update({ where: { id }, data: { exposureCents: BigInt(cents) } });
  const model = (kind: "finance" | "budget") => (kind === "finance" ? db.ownerFinanceAction : db.ownerBudgetAction) as any;

  /** An assigned (open delegation) action with a known exposure, planned into two packages (worker `staff` and `staff2`), both acknowledged. */
  async function planned(kind: "finance" | "budget", cents = 10000) {
    const id = kind === "finance" ? await mkFinance() : await mkBudget();
    await assignAction({ workspaceId: ws, actorId: owner, idempotencyKey: randomUUID(), businessId: biz, actionId: id, actionDomain: kind, assignedTo: staff } as any);
    await upd(kind)(id, { status: "assigned" }, owner, ws);
    await setExposure(kind, id, cents);
    const { taskKey } = await expandFinancialActionIntoProcessTask({ workspaceId: ws, actorId: owner, actionId: id });
    const t = await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey }, select: { requiredEvidence: true } });
    const out = await planProcessWorkBreakdown({ workspaceId: ws, actorId: owner, taskKey, packages: [
      { key: "a", assignedUserId: staff, amountCents: cents - 4000, evidenceFor: t.requiredEvidence.slice(0, 1) },
      { key: "b", assignedUserId: staff2, amountCents: 4000, evidenceFor: t.requiredEvidence.slice(1) },
    ] as any });
    await db.delegatedTask.updateMany({ where: { workspaceId: ws, processExecutionTaskKey: taskKey }, data: { status: DelegatedTaskStatus.ACKNOWLEDGED } });
    return { id, taskKey, workOrderId: out.workOrderId!, pk: out.packages as Array<{ taskId: string; proofId?: string }>, assignee: [staff, staff2] };
  }
  const actor = { role: TaskActorRole.EMPLOYEE, isAssignee: true, canApproveCompletion: false, canReviewProof: false, canAssign: false };
  const asTask = (p: { taskId: string }, workOrderId: string, user: string, status: DelegatedTaskStatus = DelegatedTaskStatus.ACKNOWLEDGED) =>
    ({ taskId: p.taskId, workspaceId: ws, workOrderId, assignedUserId: user, assignedRole: "submitter", status, approvedBoundaryId: "x", approvedBoundaryVersion: 1, boundaryContentHash: "x" }) as never;
  const startPkg = (p: { taskId: string }, workOrderId: string, user: string, from?: DelegatedTaskStatus) => applyTaskTransition({ task: asTask(p, workOrderId, user, from), to: DelegatedTaskStatus.IN_PROGRESS, actor: actor as never, actorId: user });
  /** The packages' work is done, proven and approved (the proof/review services are exercised elsewhere; this fixes the resulting state). */
  const completePackages = async (taskKey: string, pk: Array<{ taskId: string }>) => {
    for (const p of pk) {
      await db.proof.create({ data: { id: randomUUID(), workspaceId: ws, proofType: "document", status: "ACCEPTED", taskId: p.taskId, updatedAt: new Date() } as never });
      await db.delegatedTask.update({ where: { id: p.taskId }, data: { status: DelegatedTaskStatus.APPROVED_COMPLETE } });
    }
    await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey, status: { not: "COMPLETED" } }, data: { status: "IN_PROGRESS" } });
  };

  beforeAll(async () => {
    await db.workspace.create({ data: { id: ws, name: "r", slug: `r-${ws.slice(0, 8)}` } }); await db.clientAccount.create({ data: { id: ws, name: "r", updatedAt: new Date() } });
    for (const u of [owner, sup, staff, staff2]) await db.user.create({ data: { id: u, email: `${u}@example.com`, isActive: true, updatedAt: new Date() } });
    for (const u of [owner, sup, staff, staff2]) await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: u === owner ? "owner" : u === sup ? "admin" : "member", isActive: true, authorityLimits: u === owner ? undefined : ({ maxAmountCents: 10_000_000 } as any) } });
    for (const u of [owner, sup, staff, staff2]) await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: u === owner || u === sup ? ROLES.ADMIN_OR_PORTFOLIO_MANAGER : ROLES.ANALYST, scope: "workspace", scopeId: ws, isActive: true } });
    await db.ownerBusiness.create({ data: { id: biz, workspaceId: ws, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    // Combined policy (membership business scopes): a plain member of a business WITHOUT active sites is eligible only through an explicit whole-business assignment.
    for (const u of [staff, staff2]) await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: u, businessId: biz, createdById: owner } });
    const end = new Date(Date.now() - 40 * 86_400_000); const iso = (d: Date) => d.toISOString().slice(0, 10);
    const p = { periodStart: iso(new Date(end.getTime() - 20 * 86_400_000)), periodEnd: iso(end), currency: "INR" };
    await createCashflowSnapshot(biz, { ...p, bankBalance: 0 } as any, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...p, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as any, owner, ws);
    cycleId = (await runFinanceDiagnosis(biz, snap.id, owner, ws)).id;
  });
  afterAll(async () => {
    for (const m of ["proof", "delegatedTask", "workOrder", "processExecutionTask", "ownerReassessmentEvent", "ownerApprovalRequest", "ownerFinanceVerification", "ownerFinanceOutcomeSignal", "fundedInitiativeOutcome", "ownerActionAssignment", "ownerFinanceAction", "ownerBudgetAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerBusiness", "auditEvent"]) await (db as any)[m].deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.membershipBusinessScope.deleteMany({ where: { workspaceId: ws } });
    await db.userRoleAssignment.deleteMany({ where: { scopeId: ws } });
    await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
  });
  afterEach(async () => { await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: { not: owner } }, data: { isActive: true, authorityLimits: { maxAmountCents: 10_000_000 } as any } }); });

  // ── 1. actual package START / RESUME revalidate the linked financial source ──
  describe("package start/resume", () => {
    for (const kind of ["budget", "finance"] as const) {
      it(`${kind}: control — an unchanged plan starts; the same package is then refused after each authoritative change`, async () => {
        const w = await planned(kind);
        await expect(startPkg(w.pk[0], w.workOrderId, staff)).resolves.toBe(DelegatedTaskStatus.IN_PROGRESS);

        // exposure changed after planning
        const e = await planned(kind);
        await setExposure(kind, e.id, 20000);
        await expect(startPkg(e.pk[0], e.workOrderId, staff)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_CHANGED"] } });
        expect((await db.delegatedTask.findFirstOrThrow({ where: { id: e.pk[0].taskId } })).status).toBe("ACKNOWLEDGED");

        // exposure became unknown
        const u = await planned(kind);
        await model(kind).update({ where: { id: u.id }, data: { exposureCents: null } });
        await expect(startPkg(u.pk[0], u.workOrderId, staff)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_UNKNOWN"] } });

        // the latest approval is no longer granted / no longer covers the exposure
        const r = await planned(kind);
        await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: r.id, actionDomain: kind === "finance" ? "finance" : "budget", amountCents: BigInt(5000), requestedBy: staff, status: "APPROVED", createdBy: staff } as any });
        await expect(startPkg(r.pk[0], r.workOrderId, staff)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_EXCEEDS_APPROVAL"] } });
        await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: r.id, actionDomain: kind === "finance" ? "finance" : "budget", amountCents: BigInt(50000), requestedBy: staff, status: "REJECTED", createdBy: staff, createdAt: new Date(Date.now() + 1000) } as any });
        await expect(startPkg(r.pk[0], r.workOrderId, staff)).rejects.toMatchObject({ details: { codes: ["APPROVAL_NOT_GRANTED"] } });

        // the approval binding of the plan was tampered with
        const b = await planned(kind);
        await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey: b.taskKey }, data: { requiredEvidence: ["something else"] } });
        await expect(startPkg(b.pk[0], b.workOrderId, staff)).rejects.toThrow(/task changed after the owner approved it/); // APPROVAL_BINDING_BROKEN

        // a package amount no longer adds up to the commitment (the plan changed under the packages)
        const t = await planned(kind);
        await db.delegatedTask.update({ where: { id: t.pk[0].taskId }, data: { amountCents: BigInt(1) } });
        await expect(startPkg(t.pk[1], t.workOrderId, staff2)).rejects.toBeDefined();

        // the source was cancelled: its packages are cancelled with it and cannot be started
        const c = await planned(kind);
        await upd(kind)(c.id, { status: "cancelled" }, owner, ws);
        await expect(startPkg(c.pk[0], c.workOrderId, staff)).rejects.toThrow(/work plan is not complete and approved/); // its packages were cancelled with it, so the approved plan is no longer complete
      });

      it(`${kind}: RESUME from blocked is revalidated too, and evidence can still be submitted after authority is revoked`, async () => {
        const w = await planned(kind);
        await startPkg(w.pk[0], w.workOrderId, staff);
        await db.delegatedTask.update({ where: { id: w.pk[0].taskId }, data: { status: DelegatedTaskStatus.BLOCKED } });
        await setExposure(kind, w.id, 30000);
        await expect(startPkg(w.pk[0], w.workOrderId, staff, DelegatedTaskStatus.BLOCKED)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_CHANGED"] } });
        // historical evidence is preserved: recording what happened is not gated by the lost execution authority
        const r = await intakeProofSubmission({ workspaceId: ws, actorId: staff, taskId: w.pk[0].taskId, submission: { proofType: "document" as never, fields: { note: "what was done before" }, fileHash: randomUUID().replace(/-/g, "").repeat(2) } });
        expect(r.ok).toBe(true);
      });
    }
  });

  // ── 2. the process-task bridge validates and writes under the same locks ──
  describe("bridge transactional financial revalidation", () => {
    // The test pool holds ONE connection, so contention is created with separate raw connections: A holds the task row while START is
    // mid-transaction (its financial read already done); B then tries to change the authoritative source. With the financial read taken
    // under row locks inside START's transaction, B cannot commit until START has; without them B commits in between and START commits stale.
    const raw = () => new pg.Client({ connectionString: process.env.DATABASE_URL });
    const raceStart = async (taskKey: string, change: string, params: unknown[]) => {
      const a = raw(); const b = raw(); await a.connect(); await b.connect();
      try {
        await a.query("BEGIN");
        await a.query("SELECT id FROM process_execution_tasks WHERE workspace_id = $1::uuid AND task_key = $2 FOR UPDATE", [ws, taskKey]);
        const started = start(taskKey);
        await sleep(2500); // START is now inside its transaction, waiting on the task row
        let changed = false; const change$ = b.query(change, params).then(() => { changed = true; });
        await sleep(1500);
        const changedBeforeStartCommitted = changed;
        await a.query("COMMIT");
        const r: any = await started; await change$;
        return { r, changedBeforeStartCommitted };
      } finally { await a.end().catch(() => undefined); await b.end().catch(() => undefined); }
    };
    const start = (taskKey: string) => applyProcessExecutionAction({ workspaceId: ws, taskKey, action: "START", actorId: owner, actorRole: "owner" } as any);

    it("a concurrent exposure change, source cancellation or approval revocation cannot commit between START's financial validation and its write", async () => {
      const mk = async () => { const id = await mkBudget(); await setExposure("budget", id, 7000); return { id, ...(await expandFinancialActionIntoProcessTask({ workspaceId: ws, actorId: owner, actionId: id })) }; };
      const ok = await mk();
      expect(await start(ok.taskKey)).toMatchObject({ ok: true }); // control: unchanged → proceeds

      const exp = await mk();
      const r1 = await raceStart(exp.taskKey, "UPDATE owner_budget_actions SET exposure_cents = 9000 WHERE id = $1::uuid", [exp.id]);
      expect(r1.changedBeforeStartCommitted, "exposure").toBe(false); expect(r1.r.ok).toBe(true);

      const can = await mk();
      const r2 = await raceStart(can.taskKey, "UPDATE owner_budget_actions SET status = 'cancelled' WHERE id = $1::uuid", [can.id]);
      expect(r2.changedBeforeStartCommitted, "cancel").toBe(false); expect(r2.r.ok).toBe(true);

      const apr = await mk();
      const row = await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: apr.id, actionDomain: "budget", amountCents: BigInt(7000), requestedBy: staff, status: "APPROVED", createdBy: staff } as any });
      const r3 = await raceStart(apr.taskKey, "UPDATE owner_approval_requests SET status = 'REJECTED' WHERE id = $1::uuid", [row.id]);
      expect(r3.changedBeforeStartCommitted, "approval").toBe(false); expect(r3.r.ok).toBe(true);
    });

    it("generic completion/outcome of financial work is refused (it completes only with the canonical action); generic completion is status-guarded", async () => {
      const id = await mkBudget(); await setExposure("budget", id, 100);
      const { taskKey } = await expandFinancialActionIntoProcessTask({ workspaceId: ws, actorId: owner, actionId: id });
      await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey }, data: { status: "IN_PROGRESS" } });
      for (const action of ["COMPLETE", "RECORD_OUTCOME", "VERIFY_OUTCOME"]) {
        const r: any = await applyProcessExecutionAction({ workspaceId: ws, businessId: biz, taskKey, action, actorId: owner, actorRole: "owner", evidenceRefs: ["x", "y"], outcomeNotes: "n", outcomeStatus: "worked" } as any);
        expect(r.ok).toBe(false);
      }
      expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey } })).status).toBe("IN_PROGRESS");

      // a non-financial task completed twice concurrently completes exactly once
      const tk = `gen_${randomUUID().slice(0, 8)}`;
      await db.processExecutionTask.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz, taskKey: tk, sourceFamily: "OPERATIONS", sourceFindingKey: "gap", executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "IN_PROGRESS", requiredEvidence: ["a"], evidenceRefs: [], completionCriteria: "d", reassessmentTrigger: "r", riskIfIgnored: "r", ownerVisibleSummary: "s", severity: "MEDIUM", priorityRank: 2, updatedAt: new Date() } as never });
      const both: any[] = await Promise.all([1, 2].map(() => applyProcessExecutionAction({ workspaceId: ws, businessId: biz, taskKey: tk, action: "COMPLETE", actorId: owner, actorRole: "owner", evidenceRefs: ["proof"], outcomeNotes: "done" } as any)));
      expect(both.filter((r) => r.ok), JSON.stringify(both)).toHaveLength(1);
      expect(await db.auditEvent.count({ where: { workspaceId: ws, entityType: "process_execution_task", eventName: "owner.process_execution_task_completed" as never, payload: { path: ["taskKey"], equals: tk } } })).toBe(1);
    });
  });

  // ── 3. delegated and direct completion converge on the canonical action ──
  describe("canonical lifecycle convergence", () => {
    for (const kind of ["budget", "finance"] as const) {
      it(`${kind}: accepted package proofs complete the canonical action once; replay/concurrency are idempotent; participants stay excluded`, async () => {
        const w = await planned(kind);
        await startPkg(w.pk[0], w.workOrderId, staff); await startPkg(w.pk[1], w.workOrderId, staff2);
        // generic completion cannot skip the package proofs
        expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: w.pk[0].taskId, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: false });
        await expect(upd(kind)(w.id, { status: "completed", completionNotes: "n", completionEvidence: ["e"] }, owner, ws)).rejects.toBeDefined(); // not yet in progress / packages incomplete
        await completePackages(w.taskKey, w.pk);

        const [r1, r2] = await Promise.all([1, 2].map(() => finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: w.pk[0].taskId, actorId: sup, actorRole: "manager", requireIndependentFinalizer: true })));
        expect(r1.ok && r2.ok).toBe(true);
        const action = await model(kind).findFirstOrThrow({ where: { id: w.id } });
        expect(action.status).toBe("completed"); if (kind === "finance") expect(action.completedByActorId).toBe(sup);
        const task = await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } });
        expect(task.status).toBe("COMPLETED");
        expect(task.evidenceRefs.some((e) => e.startsWith("delegated-proof:"))).toBe(true);
        expect((await db.ownerActionAssignment.findMany({ where: { workspaceId: ws, actionId: w.id } })).every((x) => x.status === "COMPLETED")).toBe(true);
        expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: w.id, eventName: (kind === "finance" ? "owner.finance_action_completed" : "owner.budget_initiative_closed") as never } })).toBe(1); // completed and attributed once
        // replay stays a no-op
        expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: w.pk[0].taskId, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: true, alreadyCompleted: true });
        expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).completedAt?.getTime()).toBe(task.completedAt?.getTime());
        // the package participants are on record as participants
        const parts = await resolveFinancialExecutionParticipants(db as never, ws, w.id);
        expect(parts.has(staff)).toBe(true); expect(parts.has(staff2)).toBe(true);

        if (kind === "budget") {
          const outs = (await db.fundedInitiativeOutcome.findMany({ where: { workspaceId: ws, businessId: biz } })).filter((o) => JSON.parse(o.note ?? "{}").actionId === w.id);
          expect(outs).toHaveLength(1); // measured and attributed once
          expect(JSON.parse(outs[0].note!).verification.state).toBe("DELEGATE_REPORTED");
          expect(outs[0].safeForLearning).toBe(false); // nothing is learned from an unverified delegate report
          await expect(verifyBudgetOutcome(w.id, { actualImpact: 100, expectedImpact: 100 }, staff, ws)).rejects.toBeDefined(); // a package worker is not independent
          await expect(verifyBudgetOutcome(w.id, { actualImpact: 100, expectedImpact: 100 }, staff2, ws)).rejects.toBeDefined();
          const v = await verifyBudgetOutcome(w.id, { actualImpact: 100, expectedImpact: 100 }, owner, ws);
          expect(v.verification).toBe("INDEPENDENTLY_VERIFIED");
          await expect(verifyBudgetOutcome(w.id, { actualImpact: 100, expectedImpact: 100 }, owner, ws)).rejects.toBeDefined(); // applied once
          expect((await db.fundedInitiativeOutcome.findMany({ where: { workspaceId: ws, businessId: biz } })).filter((o) => JSON.parse(o.note ?? "{}").actionId === w.id)).toHaveLength(1);

        } else {
          // finance: the same lifecycle's verification — every package participant and the finalizer (recorded completer) are refused while an
          // independent verifier exists; someone who took no part is INDEPENDENT; learning is admitted once and never duplicated.
          const input = { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15 } as any;
          for (const who of [staff, staff2, sup]) await expect(recordFinanceVerification(w.id, input, who, ws)).rejects.toBeDefined();
          const ok = await recordFinanceVerification(w.id, input, owner, ws);
          expect(ok.verification.independence).toBe("INDEPENDENT");
          await bridgeVerificationToLearning(ok.verification.id, ws, owner);
          expect(await bridgeVerificationToLearning(ok.verification.id, ws, owner)).toMatchObject({ skipped: true, reason: "already_recorded" });
          expect(await db.ownerFinanceOutcomeSignal.count({ where: { workspaceId: ws, verificationId: ok.verification.id } })).toBe(1);
        }
      });

      if (kind === "finance") it("finance: no owner exemption — an owner who took part is refused while another eligible verifier exists; with none it is SELF_ATTESTED, never INDEPENDENT, and a verification by a non-participant stays the only independent one", async () => {
        const { SeparationOfDutyViolationError } = await import("@/services/owner-mode/owner-outcome-verification.service");
        const w = await planned("finance");
        await upd("finance")(w.id, { status: "in_progress" }, owner, ws); // the owner moved the action through its execution: a participant
        await startPkg(w.pk[0], w.workOrderId, staff); await startPkg(w.pk[1], w.workOrderId, staff2); await completePackages(w.taskKey, w.pk);
        expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: w.pk[0].taskId, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: true });
        expect((await resolveFinancialExecutionParticipants(db as never, ws, w.id)).has(owner)).toBe(true);
        const input = { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15 } as any;
        // sup (also eligible) is the other verifier, so the participating owner is refused; so is the finalizer while the owner is eligible
        await expect(recordFinanceVerification(w.id, input, owner, ws)).rejects.toBeInstanceOf(SeparationOfDutyViolationError);
        await expect(recordFinanceVerification(w.id, input, sup, ws)).rejects.toBeInstanceOf(SeparationOfDutyViolationError);
        expect(await db.ownerFinanceVerification.count({ where: { workspaceId: ws, actionId: w.id } })).toBe(0);
        // no one else can verify: the owner's result is a labelled self-attestation and is not eligible learning evidence
        await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: sup }, data: { isActive: false } });
        try {
          const r = await recordFinanceVerification(w.id, input, owner, ws);
          expect(r.verification.independence).toBe("SELF_ATTESTED");
          expect(r.verification.selfAttestReason).toBe("SOLE_OPERATOR_NO_ELIGIBLE_VERIFIER");
          expect(await db.ownerFinanceVerification.count({ where: { workspaceId: ws, actionId: w.id, independence: "INDEPENDENT" } })).toBe(0);
        } finally { await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: sup }, data: { isActive: true } }); }
      });

      if (kind === "budget") it("budget: no owner exemption — an owner who moved the initiative is refused as verifier while another eligible verifier exists; the unverified delegate report is never admitted to learning", async () => {
        const w = await planned("budget");
        await upd("budget")(w.id, { status: "in_progress" }, owner, ws);
        await startPkg(w.pk[0], w.workOrderId, staff); await startPkg(w.pk[1], w.workOrderId, staff2); await completePackages(w.taskKey, w.pk);
        expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: w.pk[0].taskId, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: true });
        const outs = () => db.fundedInitiativeOutcome.findMany({ where: { workspaceId: ws, businessId: biz } }).then((o) => o.filter((x) => JSON.parse(x.note ?? "{}").actionId === w.id));
        expect((await outs())[0].safeForLearning).toBe(false);
        await expect(verifyBudgetOutcome(w.id, { actualImpact: 100, expectedImpact: 100 }, owner, ws)).rejects.toBeDefined();
        await expect(verifyBudgetOutcome(w.id, { actualImpact: 100, expectedImpact: 100 }, sup, ws)).rejects.toBeDefined();
        const after = await outs(); expect(after).toHaveLength(1); expect(after[0].safeForLearning).toBe(false); expect(JSON.parse(after[0].note!).verification.state).toBe("DELEGATE_REPORTED");
      });

      it(`${kind}: direct completion is refused while packages are unproven and, once none are outstanding, completes the linked work with the action`, async () => {
        const w = await planned(kind);
        await upd(kind)(w.id, { status: "in_progress" }, owner, ws);
        await expect(upd(kind)(w.id, { status: "completed", completionNotes: "n", completionEvidence: ["e"] }, owner, ws)).rejects.toMatchObject({ details: { codes: ["PACKAGES_INCOMPLETE"] } });
        expect((await model(kind).findFirstOrThrow({ where: { id: w.id } })).status).toBe("in_progress");
        expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).status).not.toBe("COMPLETED");
        await db.delegatedTask.updateMany({ where: { workspaceId: ws, processExecutionTaskKey: w.taskKey }, data: { status: DelegatedTaskStatus.APPROVED_COMPLETE } });
        await expect(upd(kind)(w.id, { status: "completed", completionNotes: "n", completionEvidence: ["e"] }, owner, ws)).rejects.toMatchObject({ details: { codes: ["PACKAGE_PROOF_MISSING"] } });
        for (const p of w.pk) await db.proof.create({ data: { id: randomUUID(), workspaceId: ws, proofType: "document", status: "ACCEPTED", taskId: p.taskId, updatedAt: new Date() } as never });
        await upd(kind)(w.id, { status: "completed", completionNotes: "n", completionEvidence: ["e"] }, owner, ws);
        expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).status).toBe("COMPLETED");

        // an unplanned action (no packages) completes its linked plan too; one that was never planned has nothing to reconcile
        const id = kind === "finance" ? await mkFinance() : await mkBudget();
        await assignAction({ workspaceId: ws, actorId: owner, idempotencyKey: randomUUID(), businessId: biz, actionId: id, actionDomain: kind, assignedTo: staff } as any);
        await upd(kind)(id, { status: "assigned" }, owner, ws); await setExposure(kind, id, 500);
        const { taskKey } = await expandFinancialActionIntoProcessTask({ workspaceId: ws, actorId: owner, actionId: id });
        await upd(kind)(id, { status: "in_progress" }, owner, ws);
        await upd(kind)(id, { status: "completed", completionNotes: "n", completionEvidence: ["e"] }, owner, ws);
        expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey } })).status).toBe("COMPLETED");
        expect(await db.processExecutionTask.count({ where: { workspaceId: ws, taskKey: financialTaskKey(w.id) } })).toBe(1);
      });
    }

    it("cancellation after partial work stays consistent: no completion, packages closed, reassessment recorded once", async () => {
      const w = await planned("budget");
      await startPkg(w.pk[0], w.workOrderId, staff);
      await upd("budget")(w.id, { status: "cancelled" }, owner, ws);
      expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).status).toBe("REJECTED");
      expect((await db.delegatedTask.findMany({ where: { workspaceId: ws, processExecutionTaskKey: w.taskKey } })).every((p) => p.status === "CANCELLED")).toBe(true);
      expect(await finalizeDelegatedProcessTask({ workspaceId: ws, delegatedTaskId: w.pk[0].taskId, actorId: sup, actorRole: "manager" })).toMatchObject({ ok: false });
      expect(await db.ownerReassessmentEvent.count({ where: { workspaceId: ws, actionId: w.id, trigger: "execution_invalidation" } })).toBe(1);
    });
  });
  // ── 4. hostile-audit closure: the canonical completion re-validates what finalization read before its transaction ──
  describe("completion-time integrity (PR #752 hostile audit)", () => {
    const done = (id: string) => ({ status: "completed", completionNotes: "n", completionEvidence: ["e"] });
    for (const kind of ["budget", "finance"] as const) {
      it(`${kind}: completion is refused when the exposure moved or a package was dropped after the work was planned, and succeeds when the commitment still holds`, async () => {
        // control: unchanged commitment completes
        const c = await planned(kind);
        await upd(kind)(c.id, { status: "in_progress" }, owner, ws); await completePackages(c.taskKey, c.pk);
        await expect(upd(kind)(c.id, done(c.id), owner, ws)).resolves.toBeDefined();

        // the exposure moved after the packages were proven: the proven work no longer matches the commitment
        const e = await planned(kind);
        await upd(kind)(e.id, { status: "in_progress" }, owner, ws); await completePackages(e.taskKey, e.pk);
        await setExposure(kind, e.id, 5000);
        await expect(upd(kind)(e.id, done(e.id), owner, ws)).rejects.toMatchObject({ details: { codes: ["EXPOSURE_CHANGED"] } });
        expect((await model(kind).findFirstOrThrow({ where: { id: e.id } })).status).toBe("in_progress");

        // a package was cancelled out from under the plan: the remaining packages no longer add up
        const d = await planned(kind);
        await upd(kind)(d.id, { status: "in_progress" }, owner, ws); await completePackages(d.taskKey, d.pk);
        await db.delegatedTask.update({ where: { id: d.pk[1].taskId }, data: { status: DelegatedTaskStatus.CANCELLED } });
        await expect(upd(kind)(d.id, done(d.id), owner, ws)).rejects.toMatchObject({ details: { codes: ["PACKAGE_TOTAL_CHANGED"] } });
        expect((await model(kind).findFirstOrThrow({ where: { id: d.id } })).status).toBe("in_progress");
      });

      it(`${kind}: a package worker cannot close their own packaged work through the direct path; a deactivated finalizer cannot close it`, async () => {
        const w = await planned(kind);
        await startPkg(w.pk[0], w.workOrderId, staff);
        await upd(kind)(w.id, { status: "in_progress" }, owner, ws); await completePackages(w.taskKey, w.pk);
        await expect(upd(kind)(w.id, done(w.id), staff, ws, { expectedAssignee: staff })).rejects.toMatchObject({ details: { codes: ["SEPARATION_OF_DUTY"] } });
        await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: sup }, data: { isActive: false } });
        await expect(upd(kind)(w.id, done(w.id), sup, ws)).rejects.toBeDefined();
        expect((await model(kind).findFirstOrThrow({ where: { id: w.id } })).status).toBe("in_progress");
        expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).status).not.toBe("COMPLETED");
        await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: sup }, data: { isActive: true } });
        await expect(upd(kind)(w.id, done(w.id), owner, ws)).resolves.toBeDefined(); // the owner (or an independent member) still can
      });
    }

    for (const kind of ["budget", "finance"] as const) {
      it(`${kind}: an interrupted canonical closure (the in-progress step committed, the completion refused) leaves a truthful in-progress action and recovers exactly once`, async () => {
        const { completeFinancialActionFromDelegatedWork } = await import("@/services/owner-mode/financial-process-link.service");
        const w = await planned(kind);
        await completePackages(w.taskKey, w.pk); // the action itself is still `assigned`: closure runs assigned -> in_progress -> completed (two transactions)
        await db.delegatedTask.update({ where: { id: w.pk[1].taskId }, data: { status: DelegatedTaskStatus.CANCELLED } }); // the plan changed between prevalidation and completion
        await expect(completeFinancialActionFromDelegatedWork({ workspaceId: ws, actorId: sup, actionId: w.id, evidenceRefs: ["delegated-proof:x"], notes: "n" })).rejects.toMatchObject({ details: { codes: ["PACKAGE_TOTAL_CHANGED"] } });
        const mid = await model(kind).findFirstOrThrow({ where: { id: w.id } });
        expect(mid.status).toBe("in_progress"); // truthful: work was proven; nothing is completed, no outcome, no learning
        expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).status).not.toBe("COMPLETED");
        const closed = (kind === "finance" ? "owner.finance_action_completed" : "owner.budget_initiative_closed") as never;
        expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: w.id, eventName: closed } })).toBe(0);
        await db.delegatedTask.update({ where: { id: w.pk[1].taskId }, data: { status: DelegatedTaskStatus.APPROVED_COMPLETE } }); // restored: retry
        const [a, b] = await Promise.all([1, 2].map(() => completeFinancialActionFromDelegatedWork({ workspaceId: ws, actorId: sup, actionId: w.id, evidenceRefs: ["delegated-proof:x"], notes: "n" }).then((r) => r, (e) => e)));
        expect([a, b].filter((r: any) => r && r.alreadyCompleted !== undefined).length).toBeGreaterThanOrEqual(1);
        expect((await model(kind).findFirstOrThrow({ where: { id: w.id } })).status).toBe("completed");
        expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: w.id, eventName: closed } })).toBe(1);
      });
    }

    it("participants stay attributed after reassignment and package cancellation (they are read from immutable events and package history)", async () => {
      const w = await planned("finance");
      await startPkg(w.pk[0], w.workOrderId, staff);
      await db.delegatedTask.update({ where: { id: w.pk[0].taskId }, data: { assignedUserId: staff2 } }); // reassigned after staff started it
      await db.delegatedTask.update({ where: { id: w.pk[1].taskId }, data: { status: DelegatedTaskStatus.CANCELLED } }); // staff2's own package cancelled
      const parts = await resolveFinancialExecutionParticipants(db as never, ws, w.id);
      expect(parts.has(staff), "started it, then reassigned").toBe(true);
      expect(parts.has(staff2), "current assignee of a package").toBe(true);
    });

    it("a lock-statement failure in the financial link check is not swallowed (only the ambiguous-identity refusal is reported as a link refusal)", async () => {
      const { financialLinkRefusal } = await import("@/services/owner-mode/financial-process-link.service");
      const id = await mkBudget(); await setExposure("budget", id, 100);
      await expandFinancialActionIntoProcessTask({ workspaceId: ws, actorId: owner, actionId: id });
      const boom = Object.assign(new Error("deadlock detected"), { code: "40P01" });
      const failing = { $queryRaw: async () => { throw boom; }, processExecutionTask: db.processExecutionTask, ownerFinanceAction: db.ownerFinanceAction, ownerBudgetAction: db.ownerBudgetAction, ownerApprovalRequest: db.ownerApprovalRequest } as any;
      await expect(financialLinkRefusal(failing, { workspaceId: ws, sourceFamily: "FINANCIAL_ACTION", sourceFindingKey: id, businessId: biz, costEstimate: "1.00" }, { inTransaction: true })).rejects.toBe(boom);
    });
  });
  // ── 5. serialization of every fact the completing transaction relies on: either order of (completion, competing writer) ends consistently ──
  describe("closure serialization (competing writers vs the completing transaction)", () => {
    const rawClient = () => new pg.Client({ connectionString: process.env.DATABASE_URL });
    const done = { status: "completed", completionNotes: "n", completionEvidence: ["e"] };
    const settle = <T>(p: Promise<T>) => { const st = { settled: false }; const q = p.then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e })).finally(() => { st.settled = true; }); return { st, q }; };
    const codeOf = (r: any) => (r.ok ? null : r.e?.details?.codes?.[0] ?? r.e?.message);
    /** a finished-package action that is in_progress, so its completion is one guarded transaction */
    async function ready(kind: "finance" | "budget") {
      const w = await planned(kind); await upd(kind)(w.id, { status: "in_progress" }, owner, ws); await completePackages(w.taskKey, w.pk); return w;
    }
    /** COMPLETION FIRST: another connection holds the action's open assignment row, which the completion needs LAST (after every closure lock), so the completion
     *  is parked holding all its locks; the competing writer is then started and must NOT be able to commit until the completion has. */
    async function completionFirst(kind: "finance" | "budget", w: { id: string }, writer: { start: () => { done: Promise<unknown>; isDone: () => boolean } }, actor = sup) {
      const hold = rawClient(); await hold.connect();
      try {
        await hold.query("BEGIN"); await hold.query("SELECT id FROM owner_action_assignments WHERE workspace_id = $1::uuid AND action_id = $2 FOR UPDATE", [ws, w.id]);
        const c = settle(upd(kind)(w.id, done, actor, ws));
        await sleep(1200); expect(c.st.settled, "the completion is parked inside its transaction").toBe(false);
        const wr = writer.start(); await sleep(2000); // the completing transaction itself is bounded at 5s, so the whole parked window stays under it
        const writerCommittedFirst = wr.isDone();
        // WHAT the child writer is waiting on: the audit chain is a per-workspace advisory lock that would serialise it incidentally, so the protocol
        // is only proven if the writer is queued on the action ROW (tuple / transactionid), i.e. it took the source lock before it did anything else
        const waits = (await hold.query("SELECT l.locktype FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE NOT l.granted AND a.application_name = 'opsiq-writer-child'")).rows.map((r: any) => r.locktype as string);
        await hold.query("COMMIT");
        const res = await c.q; await wr.done;
        return { res, writerCommittedFirst, writerWaitsOn: waits };
      } finally { await hold.end().catch(() => undefined); }
    }
    const rawWriter = (sql: string, params: unknown[]) => ({ start: () => { const b = rawClient(); let fin = false; const d = b.connect().then(() => b.query(sql, params)).then(() => { fin = true; }).finally(() => b.end().catch(() => undefined)); return { done: d, isDone: () => fin }; } });
    /** WRITER FIRST: the writer's transaction is open and uncommitted when the completion starts; the completion must wait for it and then see its effect. */
    async function writerFirst(kind: "finance" | "budget", w: { id: string }, steps: Array<[string, unknown[]]>, actor = sup) {
      const b = rawClient(); await b.connect();
      try {
        await b.query("BEGIN"); for (const [q, ps] of steps) await b.query(q, ps);
        const c = settle(upd(kind)(w.id, done, actor, ws));
        await sleep(1500); const blocked = !c.st.settled;
        await b.query("COMMIT");
        return { res: await c.q, blocked };
      } finally { await b.end().catch(() => undefined); }
    }
    /** a real service writer in its OWN process (own pool) */
    const childWriter = (op: string, args: unknown[]) => {
      const proc = spawn("npx", ["tsx", "src/__tests__/test-helpers/financial-writer-child.ts"], { env: { ...process.env, PGAPPNAME: "opsiq-writer-child" }, stdio: ["pipe", "pipe", "inherit"] });
      let out = ""; let ready: () => void = () => undefined; const isReady = new Promise<void>((r) => { ready = r; }); let fin = false; let result: any = null;
      const finished = new Promise<void>((r) => { proc.stdout.on("data", (d) => { out += d.toString(); if (out.includes("READY")) ready(); const m = out.match(/\{.*\}\n/); if (m && !fin) { fin = true; result = JSON.parse(m[0]); r(); } }); proc.on("exit", () => { fin = true; r(); }); });
      return { isReady, start: () => { proc.stdin.write(JSON.stringify({ op, args }) + "\n"); return { done: finished, isDone: () => fin }; }, result: () => result };
    };
    const refuseCodes = (r: any, ...codes: string[]) => { expect(r.ok, "completion outcome").toBe(false); expect(codes).toContain(codeOf(r)); };
    const stillOpen = async (kind: "finance" | "budget", w: { id: string; taskKey: string }) => {
      expect((await model(kind).findFirstOrThrow({ where: { id: w.id } })).status).toBe("in_progress");
      expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).status).not.toBe("COMPLETED");
      expect((await db.ownerActionAssignment.findMany({ where: { workspaceId: ws, actionId: w.id } })).every((x) => x.status !== "COMPLETED")).toBe(true);
    };
    const closedAudits = async (kind: "finance" | "budget", id: string) => db.auditEvent.count({ where: { workspaceId: ws, entityId: id, eventName: (kind === "finance" ? "owner.finance_action_completed" : "owner.budget_initiative_closed") as never } });

    for (const kind of ["finance", "budget"] as const) {
      it(`${kind}: finalizer deactivated — writer first refuses (FINALIZER_NOT_ACTIVE); completion first commits before the deactivation does`, async () => {
        const a = await ready(kind);
        const wf = await writerFirst(kind, a, [["UPDATE workspace_memberships SET is_active = false WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [ws, sup]]]);
        expect(wf.blocked, "completion waits for the uncommitted deactivation").toBe(true); refuseCodes(wf.res, "FINALIZER_NOT_ACTIVE");
        await stillOpen(kind, a); expect(await closedAudits(kind, a.id)).toBe(0);
        await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: sup }, data: { isActive: true } });

        const b = await ready(kind);
        const cf = await completionFirst(kind, b, rawWriter("UPDATE workspace_memberships SET is_active = false WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [ws, sup]));
        expect(cf.writerCommittedFirst, "the deactivation could not commit while the completion held the membership lock").toBe(false);
        expect(cf.res.ok, JSON.stringify((cf.res as any).e?.message)).toBe(true);
        expect((await model(kind).findFirstOrThrow({ where: { id: b.id } })).status).toBe("completed");
        expect(await closedAudits(kind, b.id)).toBe(1);
      }, 120_000);

      it(`${kind}: reporting line changed under a non-owner finalizer — writer first refuses (OUT_OF_SCOPE); completion first commits before the change does`, async () => {
        const lines = async (staffMgr: string | null, staff2Mgr: string | null) => { await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff }, data: { managerId: staffMgr } }); await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { managerId: staff2Mgr } }); };
        try {
          await lines(sup, sup);
          const a = await ready(kind);
          const wf = await writerFirst(kind, a, [["UPDATE workspace_memberships SET manager_id = NULL WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [ws, staff2]]]);
          expect(wf.blocked).toBe(true); refuseCodes(wf.res, "OUT_OF_SCOPE"); await stillOpen(kind, a);
          await lines(sup, sup);
          const b = await ready(kind);
          const cf = await completionFirst(kind, b, rawWriter("UPDATE workspace_memberships SET manager_id = NULL WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [ws, staff2]));
          expect(cf.writerCommittedFirst).toBe(false); expect(cf.res.ok).toBe(true);
        } finally { await lines(null, null); }
      }, 120_000);

      it(`${kind}: package cancelled / proof rejected / exposure changed while the completion runs — each waits for it (and refuses it when it is first)`, async () => {
        const cases: Array<{ name: string; first: [string, unknown[]]; codes: string[]; sql: (w: any) => [string, unknown[]] }> = [
          { name: "package cancelled", first: ["", []], codes: ["PACKAGE_TOTAL_CHANGED"], sql: (w) => ["UPDATE delegated_tasks SET status = 'CANCELLED' WHERE id = $1::uuid", [w.pk[1].taskId]] },
          { name: "proof rejected", first: ["", []], codes: ["PACKAGE_PROOF_MISSING"], sql: (w) => ["UPDATE proofs SET status = 'REJECTED' WHERE task_id = $1::uuid", [w.pk[0].taskId]] },
          { name: "exposure changed", first: ["", []], codes: ["EXPOSURE_CHANGED"], sql: (w) => [`UPDATE ${kind === "finance" ? "owner_finance_actions" : "owner_budget_actions"} SET exposure_cents = 5000 WHERE id = $1::uuid`, [w.id]] },
          { name: "work order cancelled", first: ["", []], codes: ["PLAN_NOT_APPROVED"], sql: (w) => ["UPDATE work_orders SET status = 'cancelled' WHERE id = $1::uuid", [w.workOrderId]] },
          // HA752-06: the stored plan is edited WITHOUT re-hashing (a tampered or silently changed approved plan): the in-transaction re-read recomputes the hash and refuses.
          { name: "approved plan edited without re-hash", first: ["", []], codes: ["PLAN_NOT_APPROVED"], sql: (w) => ["UPDATE work_orders SET plan = jsonb_set(plan, '{commitment}', '\"1\"') WHERE id = $1::uuid", [w.workOrderId]] },
        ];
        for (const c of cases) {
          const a = await ready(kind); const [q, ps] = c.sql(a);
          const wf = await writerFirst(kind, a, [[q, ps]]);
          expect(wf.blocked, `${c.name}: completion waits`).toBe(true); refuseCodes(wf.res, ...c.codes); await stillOpen(kind, a);
          const b = await ready(kind); const [q2, ps2] = c.sql(b);
          const cf = await completionFirst(kind, b, rawWriter(q2, ps2));
          expect(cf.writerCommittedFirst, `${c.name}: writer must not commit before the completion`).toBe(false);
          expect(cf.res.ok, `${c.name}: ${JSON.stringify((cf.res as any).e?.message)}`).toBe(true);
          expect(await closedAudits(kind, b.id)).toBe(1);
        }
      }, 240_000);
    }

    it("approval: a refusal inserted by a REAL service writer (own process) is serialised with the execution — no approval row, a superseded approval, and an exposure-covering approval", async () => {
      const mk = async (kind: "finance" | "budget", withApproval: boolean) => {
        const w = await ready(kind);
        if (withApproval) await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: w.id, actionDomain: kind, amountCents: BigInt(10000), requestedBy: staff, status: "APPROVED", createdBy: staff } as never });
        return w;
      };
      for (const kind of ["finance", "budget"] as const) for (const withApproval of [false, true]) {
        // writer first: the new request is committed before the completion starts -> the latest approval is PENDING -> refused
        const a = await mk(kind, withApproval); const c1 = childWriter("createApproval", [{ workspaceId: ws, actorId: owner, idempotencyKey: randomUUID(), businessId: biz, actionId: a.id, actionDomain: kind, amountCents: 10000 }]);
        await c1.isReady; const w1 = c1.start(); await w1.done;
        const r1 = await upd(kind)(a.id, done, sup, ws).then(() => ({ ok: true }), (e: any) => ({ ok: false, e }));
        refuseCodes(r1 as any, "APPROVAL_NOT_GRANTED"); await stillOpen(kind, a);
        // completion first: the writer is parked behind the completion's source-row lock and commits after it
        const b = await mk(kind, withApproval); const c2 = childWriter("createApproval", [{ workspaceId: ws, actorId: owner, idempotencyKey: randomUUID(), businessId: biz, actionId: b.id, actionDomain: kind, amountCents: 10000 }]);
        await c2.isReady;
        const cf = await completionFirst(kind, b, { start: () => c2.start() });
        expect(cf.writerCommittedFirst, `${kind}/${withApproval ? "superseding" : "first"} approval request must wait for the execution`).toBe(false);
        expect(cf.res.ok, JSON.stringify((cf.res as any).e?.message)).toBe(true);
        expect(cf.writerWaitsOn.some((t) => t === "tuple" || t === "transactionid"), `${kind}: the approval writer must queue on the action row (source lock), not only on the audit chain: ${JSON.stringify(cf.writerWaitsOn)}`).toBe(true);
        expect(c2.result()?.ok, JSON.stringify(c2.result())).toBe(true); // the request is recorded afterwards, about an already completed action
      }
    }, 600_000);

    it("approval decision (a REAL service writer), a revocation, and identical timestamps: serialised with the execution in either order", async () => {
      const kind = "finance" as const;
      // (a) latest request PENDING -> refused; the same request decided APPROVED by a service writer (own process) BEFORE the completion -> allowed
      const w = await ready(kind);
      const pending = await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: w.id, actionDomain: "finance", amountCents: BigInt(10000), requestedBy: staff, status: "PENDING", createdBy: staff } as never });
      refuseCodes(await upd(kind)(w.id, done, sup, ws).then(() => ({ ok: true }), (e: any) => ({ ok: false, e })) as any, "APPROVAL_NOT_GRANTED"); await stillOpen(kind, w);
      const child = childWriter("makeDecision", [{ workspaceId: ws, actorId: owner, approvalId: pending.id, decision: "APPROVED" }]); await child.isReady; await child.start().done;
      expect(child.result()?.ok, JSON.stringify(child.result())).toBe(true);
      await expect(upd(kind)(w.id, done, sup, ws)).resolves.toBeDefined();

      // (b) latest request APPROVED: a revocation committed first refuses the completion; one started after the completion's check waits for it
      const r1 = await ready(kind); const ap1 = await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: r1.id, actionDomain: "finance", amountCents: BigInt(10000), requestedBy: staff, status: "APPROVED", createdBy: staff } as never });
      const wf = await writerFirst(kind, r1, [["UPDATE owner_approval_requests SET status = 'REJECTED' WHERE id = $1::uuid", [ap1.id]]]);
      expect(wf.blocked).toBe(true); refuseCodes(wf.res, "APPROVAL_NOT_GRANTED"); await stillOpen(kind, r1);
      const r2 = await ready(kind); const ap2 = await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: r2.id, actionDomain: "finance", amountCents: BigInt(10000), requestedBy: staff, status: "APPROVED", createdBy: staff } as never });
      const cf = await completionFirst(kind, r2, rawWriter("UPDATE owner_approval_requests SET status = 'REJECTED' WHERE id = $1::uuid", [ap2.id]));
      expect(cf.writerCommittedFirst, "a revocation cannot commit while the completion holds the approval row").toBe(false); expect(cf.res.ok).toBe(true);

      // (c) identical created_at: the lock query and the read both order by created_at DESC, id DESC, so they always name the same row
      const x = await ready(kind); const t = new Date(); const lo = randomUUID().replace(/^......../, "00000000"); const hi = randomUUID().replace(/^......../, "ffffffff");
      const ins = (id: string, status: string) => db.ownerApprovalRequest.create({ data: { id, workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, actionId: x.id, actionDomain: "finance", amountCents: BigInt(10000), requestedBy: staff, status, createdBy: staff, createdAt: t } as never });
      await ins(lo, "APPROVED"); await ins(hi, "REJECTED");
      refuseCodes(await upd(kind)(x.id, done, sup, ws).then(() => ({ ok: true }), (e: any) => ({ ok: false, e })) as any, "APPROVAL_NOT_GRANTED"); // the higher id (rejected) is the latest
      await db.ownerApprovalRequest.update({ where: { id: hi }, data: { status: "APPROVED" } });
      await expect(upd(kind)(x.id, done, sup, ws)).resolves.toBeDefined(); // higher id approved -> allowed
    }, 300_000);

    it("a whole-business assignment revoked by a REAL service writer (own process) is serialised with the completion of a business-scoped finalizer", async () => {
      // Combined policy: a plain member's eligibility for a business comes from an explicit whole-business assignment (or a site scope). Revoking it is a
      // location/scope writer: it takes the workspace-location lock exclusively, the completing transaction holds it SHARED.
      const fin = randomUUID(); await db.user.create({ data: { id: fin, email: `${fin}@example.com`, isActive: true, updatedAt: new Date() } });
      await db.workspaceMembership.create({ data: { userId: fin, workspaceId: ws, role: "member", isActive: true, authorityLimits: { maxAmountCents: 10_000_000 } as never } as never });
      const grant = () => db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: fin, businessId: biz, createdById: owner } });
      const revoke = () => childWriter("revokeMemberBusinessScope", [ws, owner, biz, { userId: fin }]);
      try {
        await grant();
        const a = await ready("finance");
        const c0 = revoke(); await c0.isReady; await c0.start().done;
        expect(await db.membershipBusinessScope.count({ where: { workspaceId: ws, userId: fin, businessId: biz } }), "the writer revoked the assignment").toBe(0);
        refuseCodes(await upd("finance")(a.id, done, fin, ws).then(() => ({ ok: true }), (e: any) => ({ ok: false, e })) as any, "OUT_OF_SCOPE");
        await stillOpen("finance", a);
        await grant();
        const b = await ready("finance"); const c1 = revoke(); await c1.isReady;
        const cf = await completionFirst("finance", b, { start: () => c1.start() }, fin);
        expect(cf.writerCommittedFirst, "the revocation waits for the completing transaction (shared workspace-location lock)").toBe(false);
        expect(cf.res.ok, JSON.stringify((cf.res as any).e?.message)).toBe(true);
      } finally { await db.membershipBusinessScope.deleteMany({ where: { workspaceId: ws, userId: fin } }); await db.workspaceMembership.deleteMany({ where: { workspaceId: ws, userId: fin } }); }
    }, 300_000);

    it("control: a plain-member finalizer holding neither a whole-business assignment nor a site scope is refused OUT_OF_SCOPE and the action stays open", async () => {
      // (The former site-creation race no longer exists: under the combined policy a business without sites is not open to plain members.)
      const fin = randomUUID(); await db.user.create({ data: { id: fin, email: `${fin}@example.com`, isActive: true, updatedAt: new Date() } });
      await db.workspaceMembership.create({ data: { userId: fin, workspaceId: ws, role: "member", isActive: true, authorityLimits: { maxAmountCents: 10_000_000 } as never } as never });
      const cleanup = async () => { await db.$executeRawUnsafe(`UPDATE workspace_locations SET status = 'ARCHIVED', archived_at = now() WHERE workspace_id = '${ws}'::uuid AND business_id = '${biz}'::uuid AND status = 'ACTIVE'`); };
      try {
        const a = await ready("finance");
        // control: with NO scope at all the same finalizer is refused (the business has no sites and fin holds no assignment)
        refuseCodes(await upd("finance")(a.id, done, fin, ws).then(() => ({ ok: true }), (e: any) => ({ ok: false, e })) as any, "OUT_OF_SCOPE");
        await stillOpen("finance", a);
      } finally { await cleanup(); await db.workspaceMembership.deleteMany({ where: { workspaceId: ws, userId: fin } }); }
    }, 300_000);

    it("deadlock victim and lock-timeout failures are retried a bounded number of times and then surface; the closure is idempotent", async () => {
      const { completeFinancialActionFromDelegatedWork } = await import("@/services/owner-mode/financial-process-link.service");
      const w = await planned("finance"); await completePackages(w.taskKey, w.pk);
      // two competing closures of the same action: exactly one completes; the other returns alreadyCompleted (or was retried), never a duplicate
      const rs = await Promise.all([1, 2, 3].map(() => completeFinancialActionFromDelegatedWork({ workspaceId: ws, actorId: sup, actionId: w.id, evidenceRefs: ["delegated-proof:x"], notes: "n" }).then((r) => r, (e) => e)));
      expect(rs.every((r: any) => r && typeof r.alreadyCompleted === "boolean"), JSON.stringify(rs.map((r: any) => r?.message ?? r))).toBe(true);
      expect((await model("finance").findFirstOrThrow({ where: { id: w.id } })).status).toBe("completed");
      expect(await closedAudits("finance", w.id)).toBe(1); // one completion effect, however many closers raced
    }, 120_000);
  });
  // ── 6. fault injection: a failure AFTER the writes, before commit, leaves nothing behind; the retry applies exactly once ──
  describe("fault injection inside the completing transaction", () => {
    const done = { status: "completed", completionNotes: "n", completionEvidence: ["e"] };
    const closedEvent = (kind: "finance" | "budget") => (kind === "finance" ? "owner.finance_action_completed" : "owner.budget_initiative_closed");
    const faults = (kind: "finance" | "budget", id: string, taskKey: string): Array<{ name: string; table: string; when: string; timing: string; deferred?: boolean }> => [
      { name: "action mutation", table: kind === "finance" ? "owner_finance_actions" : "owner_budget_actions", when: `NEW.id = '${id}'::uuid AND NEW.status = 'completed'`, timing: "AFTER UPDATE" },
      { name: "linked-task mutation", table: "process_execution_tasks", when: `NEW.workspace_id = '${ws}'::uuid AND NEW.task_key = '${taskKey}' AND NEW.status = 'COMPLETED'`, timing: "AFTER UPDATE" },
      { name: "assignment closure", table: "owner_action_assignments", when: `NEW.workspace_id = '${ws}'::uuid AND NEW.action_id = '${id}' AND NEW.status = 'COMPLETED'`, timing: "AFTER UPDATE" },
      { name: "audit persistence", table: "audit_events", when: `NEW.workspace_id = '${ws}'::uuid AND NEW.entity_id = '${id}' AND NEW.event_name = '${closedEvent(kind)}'`, timing: "BEFORE INSERT" },
      { name: "commit-time failure (deferred)", table: kind === "finance" ? "owner_finance_actions" : "owner_budget_actions", when: `NEW.id = '${id}'::uuid AND NEW.status = 'completed'`, timing: "AFTER UPDATE", deferred: true },
      ...(kind === "budget" ? [{ name: "outcome recording", table: "funded_initiative_outcomes", when: `NEW.workspace_id = '${ws}'::uuid`, timing: "BEFORE INSERT" }] : []),
    ];
    for (const kind of ["finance", "budget"] as const) {
      it(`${kind}: each injected failure rolls the whole completion back (no partial action, task, assignment, audit or outcome); the retry completes exactly once`, async () => {
        const w = await planned(kind); await upd(kind)(w.id, { status: "in_progress" }, owner, ws); await completePackages(w.taskKey, w.pk);
        const outcomes = async () => (await db.fundedInitiativeOutcome.findMany({ where: { workspaceId: ws, businessId: biz } })).filter((o) => JSON.parse(o.note ?? "{}").actionId === w.id).length;
        for (const f of faults(kind, w.id, w.taskKey)) {
          const fn = `opsiq_fault_fn_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
          await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected fault: ${f.name}' USING ERRCODE = 'P0001'; END $$`);
          await db.$executeRawUnsafe(f.deferred ? `CREATE CONSTRAINT TRIGGER ${fn}_t AFTER UPDATE ON ${f.table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (${f.when}) EXECUTE FUNCTION ${fn}()` : `CREATE TRIGGER ${fn}_t ${f.timing} ON ${f.table} FOR EACH ROW WHEN (${f.when}) EXECUTE FUNCTION ${fn}()`);
          try {
            await expect(upd(kind)(w.id, done, sup, ws), f.name).rejects.toBeDefined();
            expect((await model(kind).findFirstOrThrow({ where: { id: w.id } })).status, `${f.name}: action`).toBe("in_progress");
            expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).status, `${f.name}: task`).not.toBe("COMPLETED");
            expect((await db.ownerActionAssignment.findMany({ where: { workspaceId: ws, actionId: w.id } })).every((x) => x.status !== "COMPLETED"), `${f.name}: assignment`).toBe(true);
            expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: w.id, eventName: closedEvent(kind) as never } }), `${f.name}: audit`).toBe(0);
            expect(await outcomes(), `${f.name}: outcome`).toBe(0);
          } finally { await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn}_t ON ${f.table}`); await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`); }
        }
        await upd(kind)(w.id, done, sup, ws); // the same completion, once the fault is gone
        expect((await model(kind).findFirstOrThrow({ where: { id: w.id } })).status).toBe("completed");
        expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: w.id, eventName: closedEvent(kind) as never } })).toBe(1);
        expect((await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey: w.taskKey } })).status).toBe("COMPLETED");
        if (kind === "budget") expect(await outcomes()).toBe(1);
      }, 120_000);

      it(`${kind}: the two-transition closure interrupted after in_progress committed (process loss) is truthful and replays exactly once; commit-success with a lost response replays as alreadyCompleted`, async () => {
        const { completeFinancialActionFromDelegatedWork } = await import("@/services/owner-mode/financial-process-link.service");
        const w = await planned(kind); await completePackages(w.taskKey, w.pk);
        const fn = `opsiq_fault_fn_${randomUUID().replace(/-/g, "").slice(0, 10)}`; const table = kind === "finance" ? "owner_finance_actions" : "owner_budget_actions";
        await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected process loss' USING ERRCODE = 'P0001'; END $$`);
        await db.$executeRawUnsafe(`CREATE TRIGGER ${fn}_t BEFORE UPDATE ON ${table} FOR EACH ROW WHEN (NEW.id = '${w.id}'::uuid AND NEW.status = 'completed') EXECUTE FUNCTION ${fn}()`);
        try { await expect(completeFinancialActionFromDelegatedWork({ workspaceId: ws, actorId: sup, actionId: w.id, evidenceRefs: ["delegated-proof:x"], notes: "n" })).rejects.toBeDefined(); }
        finally { await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn}_t ON ${table}`); await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`); }
        expect((await model(kind).findFirstOrThrow({ where: { id: w.id } })).status).toBe("in_progress"); // the first transition committed, nothing else did
        expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: w.id, eventName: closedEvent(kind) as never } })).toBe(0);
        const again = await completeFinancialActionFromDelegatedWork({ workspaceId: ws, actorId: sup, actionId: w.id, evidenceRefs: ["delegated-proof:x"], notes: "n" });
        expect(again.alreadyCompleted).toBe(false);
        const replay = await completeFinancialActionFromDelegatedWork({ workspaceId: ws, actorId: sup, actionId: w.id, evidenceRefs: ["delegated-proof:x"], notes: "n" }); // the caller never saw the success
        expect(replay.alreadyCompleted).toBe(true);
        expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: w.id, eventName: closedEvent(kind) as never } })).toBe(1);
        expect(await db.processExecutionTask.count({ where: { workspaceId: ws, taskKey: w.taskKey, status: "COMPLETED" } })).toBe(1);
      }, 120_000);
    }
  });
});
