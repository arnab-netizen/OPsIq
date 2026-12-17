/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows and service payloads are untyped */
/**
 * The thirteen shared operating-lifecycle stages (PERMANENT_PRODUCT_OBJECTIVE.md §1) demonstrated end to end on the
 * existing Finance domain, through the existing services only — each stage asserts the persisted artefact it produced.
 *
 *   Business Facts → Business Condition → Diagnosis → Alternative Evaluation → Decision → Authority Validation →
 *   Approval or Standing Policy → Execution → Monitoring → Proof → Outcome → Learning → Reassessment
 *
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-decision/thirteen-stage-lifecycle.finance.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { runFinanceDiagnosis, getFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { updateFinanceAction } from "@/services/owner-finance/action.service";
import { recordFinanceVerification } from "@/services/owner-finance/verification.service";
import { recordStandingInstruction } from "@/services/owner-mode/owner-load.service";
import { resolveOwnerApproval } from "@/services/owner-mode/owner-approval-resolution.service";
import { measureOwnerWorkload } from "@/services/owner-mode/owner-workload-measure.service";
import { ACTION_SERVICES } from "./action-services-fixture";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] thirteen-stage lifecycle on the Finance domain", () => {
  const ws = randomUUID(); const biz = randomUUID(); const owner = randomUUID(); const verifier = randomUUID();
  beforeAll(async () => {
    await db.workspace.create({ data: { id: ws, name: "life", slug: `life-${ws.slice(0, 8)}` } });
    await db.clientAccount.create({ data: { id: ws, name: "life", updatedAt: new Date() } });
    for (const u of [owner, verifier]) {
      await db.user.create({ data: { id: u, email: `${u}@example.com`, updatedAt: new Date() } });
      await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: "owner", isActive: true } });
      await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: ws, isActive: true } });
    }
    await db.ownerBusiness.create({ data: { id: biz, workspaceId: ws, name: "biz", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
  });
  afterAll(async () => {
    await db.ownerFinanceOutcomeSignal.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.controlledLearningCandidateAuditEntry.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.controlledLearningCandidate.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    for (const m of ["ownerFinanceVerification", "ownerFinanceAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerStandingInstruction", "ownerBusiness", "auditEvent"]) await (db as any)[m].deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.userRoleAssignment.deleteMany({ where: { scopeId: ws } });
    await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
    await db.clientAccount.deleteMany({ where: { id: ws } });
    await db.workspace.deleteMany({ where: { id: ws } });
    await db.user.deleteMany({ where: { id: { in: [owner, verifier] } } });
  });

  it("walks Business Facts → … → Reassessment, each stage leaving its own persisted evidence", async () => {
    const stages: string[] = [];
    const reached = (n: string) => stages.push(n);
    const period = (endDaysAgo: number) => { const end = new Date(Date.now() - endDaysAgo * DAY); return { periodStart: iso(new Date(end.getTime() - 20 * DAY)), periodEnd: iso(end) }; };

    // 1 Business Facts — the owner's figures, persisted as evidence
    const p1 = period(40);
    await createCashflowSnapshot(biz, { ...p1, currency: "INR", bankBalance: 0 } as any, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...p1, currency: "INR", revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as any, owner, ws);
    expect(await db.ownerFinancialSnapshot.count({ where: { workspaceId: ws, businessId: biz } })).toBe(1); reached("Business Facts");

    // 2 Business Condition + 3 Diagnosis — one diagnosis cycle derives the condition and the findings
    const cycle = await runFinanceDiagnosis(biz, snap.id, owner, ws);
    const read = await getFinanceDiagnosis(cycle.id, ws);
    expect(read.survivalState).toBeTruthy(); reached("Business Condition");
    expect(read.findings.length).toBeGreaterThan(0); reached("Diagnosis");

    // 4 Alternative Evaluation — ranked candidate actions with explicit impact / effort / confidence
    const actions = await db.ownerFinanceAction.findMany({ where: { cycleId: cycle.id }, orderBy: { priorityScore: "desc" } });
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((a: any) => a.expectedImpactScore !== null && a.effortScore !== null && a.confidence !== null)).toBe(true); reached("Alternative Evaluation");
    const action = actions[0];

    // 5 Decision — the owner assigns one alternative to a delegate (a governed transition, not a UI flag)
    await updateFinanceAction(action.id, { status: "assigned", assignedTo: verifier } as any, owner, ws);
    expect((await db.ownerFinanceAction.findFirst({ where: { id: action.id } }))!.status).toBe("assigned"); reached("Decision");

    // 6 Authority Validation + 7 Approval or Standing Policy — an owner standing instruction (owner-only) decides routine items
    await expect(recordStandingInstruction({ workspaceId: ws, businessId: biz, actorId: verifier, actorIsOwner: false, scope: "finance.routine", allowedActionTypes: ["send_payment_reminder"], forbiddenActionTypes: ["pay_vendor"], maxAmount: 5000, riskClass: "low" })).rejects.toThrow(); reached("Authority Validation");
    await recordStandingInstruction({ workspaceId: ws, businessId: biz, actorId: owner, actorIsOwner: true, scope: "finance.routine", allowedActionTypes: ["send_payment_reminder"], forbiddenActionTypes: ["pay_vendor"], maxAmount: 5000, riskClass: "low" });
    const routine = await resolveOwnerApproval({ workspaceId: ws, scope: "finance.routine", contentHash: "h1".padEnd(64, "0"), riskClass: "low", actionType: "send_payment_reminder", amount: 1000 });
    const material = await resolveOwnerApproval({ workspaceId: ws, scope: "finance.routine", contentHash: "h2".padEnd(64, "0"), riskClass: "low", actionType: "pay_vendor", amount: 1000 });
    const large = await resolveOwnerApproval({ workspaceId: ws, scope: "finance.routine", contentHash: "h3".padEnd(64, "0"), riskClass: "low", actionType: "send_payment_reminder", amount: 900000 });
    expect(routine).toMatchObject({ outcome: "auto_handled", handledByOpsIQ: true, ownerActionRequired: false });
    expect(material.outcome).toBe("forbidden");
    expect(large).toMatchObject({ outcome: "needs_owner_approval", ownerActionRequired: true }); reached("Approval or Standing Policy");

    // 8 Execution
    await updateFinanceAction(action.id, { status: "in_progress" } as any, owner, ws);
    await updateFinanceAction(action.id, { status: "completed", completionNotes: "Reminders sent to overdue customers", completionEvidence: ["bank statement 2026-11"] } as any, owner, ws);
    const done = await db.ownerFinanceAction.findFirst({ where: { id: action.id } });
    expect(done!.status).toBe("completed"); reached("Execution");

    // 9 Monitoring — OpsIQ's own handling is counted (attention events), measured, not assumed
    const w = await measureOwnerWorkload(ws);
    expect(w.current.handledByOpsIQ + w.current.decisionsRequested).toBeGreaterThanOrEqual(2);
    expect(w.current.decisionsCompleted).toBe(0); // requested is not completed
    reached("Monitoring");

    // 10 Proof — completion evidence is attached to the governed record
    expect(done!.completionEvidence).toEqual(["bank statement 2026-11"]); reached("Proof");

    // 11 Outcome — an independent verifier measures before/after against the target
    const { verification } = await recordFinanceVerification(action.id, { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15, evidence: ["bank statement 2026-12"] } as any, verifier, ws);
    expect(verification.independence).toBe("INDEPENDENT"); reached("Outcome");

    // 12 Learning — the verified outcome reaches the controlled-learning pipeline (candidate or outcome signal)
    const learning = (await db.controlledLearningCandidate.count({ where: { workspaceId: ws } })) + (await db.ownerFinanceOutcomeSignal.count({ where: { workspaceId: ws } }));
    expect(learning).toBeGreaterThan(0); reached("Learning");

    // 13 Reassessment — a later period is re-diagnosed; the new cycle supersedes the old one in sequence
    const p2 = period(10);
    await createCashflowSnapshot(biz, { ...p2, currency: "INR", bankBalance: 0 } as any, owner, ws);
    const snap2 = await createFinancialSnapshot(biz, { ...p2, currency: "INR", revenue: 130000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 5000, cashOnHand: 80000 } as any, owner, ws);
    const cycle2 = await runFinanceDiagnosis(biz, snap2.id, owner, ws);
    expect(cycle2.sequenceNumber).toBeGreaterThan(cycle.sequenceNumber); reached("Reassessment");

    expect(stages).toEqual(["Business Facts", "Business Condition", "Diagnosis", "Alternative Evaluation", "Decision", "Authority Validation", "Approval or Standing Policy", "Execution", "Monitoring", "Proof", "Outcome", "Learning", "Reassessment"]);
    void ACTION_SERVICES;
  });
});
