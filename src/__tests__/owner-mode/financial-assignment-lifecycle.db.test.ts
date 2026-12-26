/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows are untyped here */
/**
 * Lifecycle propagation between a finance/budget action and its delegation (real PostgreSQL).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/financial-assignment-lifecycle.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { assignAction, reassignAction } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { ValidationError } from "@/infra/errors";
import { updateFinanceAction } from "@/services/owner-finance/action.service";
import { updateBudgetAction } from "@/services/owner-budget/action-link.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] finance/budget action <-> delegation lifecycle", () => {
  const ws = randomUUID(); const other = randomUUID(); const biz = randomUUID(); const bizB = randomUUID(); const bizOther = randomUUID();
  const owner = randomUUID(); const staff = randomUUID(); const staff2 = randomUUID(); const outsider = randomUUID();
  let cycleId = "";
  const a = (o: Record<string, unknown>) => ({ workspaceId: ws, actorId: owner, idempotencyKey: randomUUID(), businessId: biz, assignedTo: staff, ...o }) as any;
  const mkFinance = async (extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId: biz, cycleId, recommendationCode: "REC_A", findingCode: "FC", title: "t", description: "d", ownerRole: "owner", exposureCents: BigInt(0), status: "proposed", priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date(), ...extra } });
    return id;
  };
  const mkBudget = async (extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await db.ownerBudgetAction.create({ data: { id, workspaceId: ws, businessId: biz, sourceKey: `k-${id}`, title: "t", decisionType: "REDUCE", exposureCents: BigInt(0), accountableRole: "owner", reviewInDays: 7, requiredProof: "p", expectedFinancialImpact: "x", verificationMethod: "m", escalationPath: "e", status: "proposed", updatedAt: new Date(), ...extra } as any });
    return id;
  };

  beforeAll(async () => {
    for (const id of [ws, other]) { await db.workspace.create({ data: { id, name: "r", slug: `r-${id.slice(0, 8)}` } }); await db.clientAccount.create({ data: { id, name: "r", updatedAt: new Date() } }); }
    for (const u of [owner, staff, staff2, outsider]) await db.user.create({ data: { id: u, email: `${u}@example.com`, isActive: true, updatedAt: new Date() } });
    for (const u of [owner, staff, staff2]) await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: u === owner ? "admin" : "member", isActive: true } });
    await db.workspaceMembership.create({ data: { userId: outsider, workspaceId: other, role: "member", isActive: true } });
    for (const [id, w] of [[biz, ws], [bizB, ws], [bizOther, other]] as const) await db.ownerBusiness.create({ data: { id, workspaceId: w, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    // Combined policy: a plain member of a business WITHOUT active sites executes its financial actions only through an explicit whole-business assignment.
    for (const u of [staff, staff2]) for (const b of [biz, bizB]) await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: u, businessId: b, createdById: owner } });
    const end = new Date(Date.now() - 40 * 86_400_000); const iso = (d: Date) => d.toISOString().slice(0, 10);
    const p = { periodStart: iso(new Date(end.getTime() - 20 * 86_400_000)), periodEnd: iso(end), currency: "INR" };
    await createCashflowSnapshot(biz, { ...p, bankBalance: 0 } as any, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...p, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as any, owner, ws);
    cycleId = (await runFinanceDiagnosis(biz, snap.id, owner, ws)).id;
  });
  afterAll(async () => {
    for (const m of ["ownerActionAssignment", "ownerFinanceAction", "ownerBudgetAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerBusiness", "auditEvent"]) await (db as any)[m].deleteMany({ where: { workspaceId: { in: [ws, other] } } }).catch(() => undefined);
    await db.membershipBusinessScope.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
    await db.workspaceMembership.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
  });

  const open = (id: string) => db.ownerActionAssignment.findFirst({ where: { workspaceId: ws, actionId: id }, orderBy: { createdAt: "desc" } });
  const done = { status: "completed", completionNotes: "done", completionEvidence: ["ref"] } as any;

  it("a budget action completed by the owner closes its open delegation as COMPLETED", async () => {
    const id = await mkBudget();
    await assignAction(a({ actionId: id, actionDomain: "budget" }));
    await updateBudgetAction(id, { status: "assigned" } as any, owner, ws);
    await updateBudgetAction(id, { status: "in_progress" } as any, owner, ws);
    await updateBudgetAction(id, done, owner, ws);
    expect((await open(id))?.status).toBe("COMPLETED");
  });

  it("cancelling a finance or budget action closes the delegation as CANCELLED", async () => {
    const f = await mkFinance(); const b = await mkBudget();
    await assignAction(a({ actionId: f, actionDomain: "finance" }));
    await assignAction(a({ actionId: b, actionDomain: "budget" }));
    await updateFinanceAction(f, { status: "cancelled" } as any, owner, ws);
    await updateBudgetAction(b, { status: "cancelled" } as any, owner, ws);
    expect((await open(f))?.status).toBe("CANCELLED");
    expect((await open(b))?.status).toBe("CANCELLED");
    const audits = await db.auditEvent.count({ where: { workspaceId: ws, eventName: AUDIT_EVENTS.OWNER_ACTION_OUTCOME_CLOSED, entityId: (await open(f))!.id } });
    expect(audits).toBeGreaterThan(0);
  });

  it("assignment sets the source's assignee; reassignment moves execution authority off the previous assignee", async () => {
    const id = await mkFinance();
    const asg = await assignAction(a({ actionId: id, actionDomain: "finance" }));
    expect((await db.ownerFinanceAction.findUnique({ where: { id } }))?.assignedTo).toBe(staff);
    await reassignAction({ workspaceId: ws, actorId: owner, assignmentId: asg.id, assignedTo: staff2, reason: "cover" } as any);
    expect((await db.ownerFinanceAction.findUnique({ where: { id } }))?.assignedTo).toBe(staff2);
    await updateFinanceAction(id, { status: "assigned" } as any, owner, ws);
    await expect(updateFinanceAction(id, { status: "in_progress" } as any, staff, ws, { expectedAssignee: staff })).rejects.toBeDefined();
    await expect(updateFinanceAction(id, { status: "in_progress" } as any, staff2, ws, { expectedAssignee: staff2 })).resolves.toBeDefined();
  });

  it("owner reassigning the source action directly keeps the delegation in step, and refuses a non-member", async () => {
    const id = await mkBudget();
    const asg = await assignAction(a({ actionId: id, actionDomain: "budget" }));
    await updateBudgetAction(id, { assignedTo: staff2 } as any, owner, ws);
    expect((await db.ownerActionAssignment.findUnique({ where: { id: asg.id } }))?.assignedTo).toBe(staff2);
    await expect(updateBudgetAction(id, { assignedTo: outsider } as any, owner, ws)).rejects.toBeInstanceOf(ValidationError);
    expect((await db.ownerBudgetAction.findUnique({ where: { id } }))?.assignedTo).toBe(staff2);
  });

  it("a role label is refused as the assignee of a financial source", async () => {
    const id = await mkFinance();
    await expect(assignAction(a({ actionId: id, actionDomain: "finance", assignedTo: "operations-lead" }))).rejects.toBeInstanceOf(ValidationError);
  });

  it("budget delegate path: only the assignee may progress the action (compare-and-set on assignee)", async () => {
    const id = await mkBudget();
    await assignAction(a({ actionId: id, actionDomain: "budget" }));
    await updateBudgetAction(id, { status: "assigned" } as any, owner, ws);
    await expect(updateBudgetAction(id, { status: "in_progress" } as any, staff2, ws, { expectedAssignee: staff2 })).rejects.toBeDefined();
    await expect(updateBudgetAction(id, { status: "in_progress" } as any, staff, ws, { expectedAssignee: staff })).resolves.toBeDefined();
    await updateBudgetAction(id, done, staff, ws, { expectedAssignee: staff });
    expect((await open(id))?.status).toBe("COMPLETED");
  });
});
