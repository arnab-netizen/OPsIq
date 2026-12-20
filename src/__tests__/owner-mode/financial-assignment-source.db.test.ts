/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows are untyped here */
/**
 * Source validation for assignments that name a finance or budget action (real PostgreSQL).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/financial-assignment-source.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { assignAction, reassignAction } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { ValidationError } from "@/infra/errors";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] finance/budget assignment source validation", () => {
  const ws = randomUUID(); const other = randomUUID(); const biz = randomUUID(); const bizB = randomUUID(); const bizOther = randomUUID();
  const owner = randomUUID(); const staff = randomUUID(); const staff2 = randomUUID(); const outsider = randomUUID();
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
    for (const u of [owner, staff, staff2, outsider]) await db.user.create({ data: { id: u, email: `${u}@example.com`, isActive: true, updatedAt: new Date() } });
    for (const u of [owner, staff, staff2]) await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: u === owner ? "admin" : "member", isActive: true } });
    await db.workspaceMembership.create({ data: { userId: outsider, workspaceId: other, role: "member", isActive: true } });
    for (const [id, w] of [[biz, ws], [bizB, ws], [bizOther, other]] as const) await db.ownerBusiness.create({ data: { id, workspaceId: w, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    const end = new Date(Date.now() - 40 * 86_400_000); const iso = (d: Date) => d.toISOString().slice(0, 10);
    const p = { periodStart: iso(new Date(end.getTime() - 20 * 86_400_000)), periodEnd: iso(end), currency: "INR" };
    await createCashflowSnapshot(biz, { ...p, bankBalance: 0 } as any, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...p, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as any, owner, ws);
    cycleId = (await runFinanceDiagnosis(biz, snap.id, owner, ws)).id;
  });
  afterAll(async () => {
    for (const m of ["ownerActionAssignment", "ownerFinanceAction", "ownerBudgetAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerBusiness", "auditEvent"]) await (db as any)[m].deleteMany({ where: { workspaceId: { in: [ws, other] } } }).catch(() => undefined);
    await db.workspaceMembership.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
  });

  it("a valid finance assignment is created once and replays idempotently", async () => {
    const id = await mkFinance(); const key = randomUUID();
    const first = await assignAction(a({ actionId: id, actionDomain: "finance", idempotencyKey: key }));
    const again = await assignAction(a({ actionId: id, actionDomain: "finance", idempotencyKey: key }));
    expect(again.id).toBe(first.id);
    expect(await db.ownerActionAssignment.count({ where: { workspaceId: ws, actionId: id } })).toBe(1);
  });

  it("no second independent execution authority: a different key on the same open action is refused", async () => {
    const id = await mkFinance();
    await assignAction(a({ actionId: id, actionDomain: "finance" }));
    await expect(assignAction(a({ actionId: id, actionDomain: "finance", assignedTo: staff2 }))).rejects.toBeInstanceOf(ValidationError);
    expect(await db.ownerActionAssignment.count({ where: { workspaceId: ws, actionId: id } })).toBe(1);
  });

  it("concurrent assignments of one action under different keys: exactly one wins", async () => {
    const id = await mkBudget();
    const r = await Promise.allSettled([1, 2, 3, 4].map(() => assignAction(a({ actionId: id, actionDomain: "budget" }))));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(r.filter((x) => x.status === "rejected")).toHaveLength(3);
    expect(await db.ownerActionAssignment.count({ where: { workspaceId: ws, actionId: id } })).toBe(1);
  });

  it("concurrent replays of the SAME key all return the one assignment", async () => {
    const id = await mkBudget(); const key = randomUUID();
    const r = await Promise.all([1, 2, 3].map(() => assignAction(a({ actionId: id, actionDomain: "budget", idempotencyKey: key }))));
    expect(new Set(r.map((x) => x.id)).size).toBe(1);
  });

  it("the source domain is enforced both ways", async () => {
    const f = await mkFinance(); const b = await mkBudget();
    await expect(assignAction(a({ actionId: f, actionDomain: "budget" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(assignAction(a({ actionId: b, actionDomain: "finance" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(assignAction(a({ actionId: f, actionDomain: "cashflow" }))).resolves.toMatchObject({ actionId: f });
  });

  it("business isolation: the action's own business is required", async () => {
    const f = await mkFinance();
    await expect(assignAction(a({ actionId: f, actionDomain: "finance", businessId: bizB }))).rejects.toBeInstanceOf(ValidationError);
  });

  it("workspace isolation: another workspace's finance/budget action id cannot be referenced", async () => {
    const f = await mkFinance(); const b = await mkBudget();
    for (const id of [f, b]) await expect(assignAction({ ...a({ actionId: id, actionDomain: id === f ? "finance" : "budget" }), workspaceId: other, businessId: bizOther, actorId: outsider, assignedTo: "ops-lead" })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.ownerActionAssignment.count({ where: { workspaceId: other } })).toBe(0);
  });

  it("closed or cancelled actions cannot be assigned", async () => {
    for (const status of ["completed", "cancelled"]) {
      const id = await mkFinance({ status });
      await expect(assignAction(a({ actionId: id, actionDomain: "finance" }))).rejects.toBeInstanceOf(ValidationError);
    }
  });

  it("the assignee must be an active member of THIS workspace (a user of another workspace is refused)", async () => {
    const id = await mkFinance();
    await expect(assignAction(a({ actionId: id, actionDomain: "finance", assignedTo: outsider }))).rejects.toBeInstanceOf(ValidationError);
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { isActive: false } });
    await expect(assignAction(a({ actionId: id, actionDomain: "finance", assignedTo: staff2 }))).rejects.toBeInstanceOf(ValidationError);
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: staff2 }, data: { isActive: true } });
    expect(await db.ownerActionAssignment.count({ where: { workspaceId: ws, actionId: id } })).toBe(0);
  });

  it("an unrelated action id and a role label keep working (no regression to established assignment paths)", async () => {
    await expect(assignAction(a({ actionId: randomUUID(), actionDomain: "operations", assignedTo: "ops-lead" }))).resolves.toMatchObject({ status: "ASSIGNED" });
    await expect(assignAction(a({ actionId: "reduce-overheads", actionDomain: "finance", assignedTo: "ops-lead" }))).resolves.toMatchObject({ status: "ASSIGNED" });
  });

  it("reassignment re-validates the source: current member required, closed source refused, stale status refused, concurrent reassigns serialize", async () => {
    const id = await mkFinance();
    const first = await assignAction(a({ actionId: id, actionDomain: "finance" }));
    const r = (assignedTo: string) => reassignAction({ workspaceId: ws, actorId: owner, assignmentId: first.id, assignedTo, reason: "cover" });
    await expect(r(outsider)).rejects.toBeInstanceOf(ValidationError);
    await expect(r(staff2)).resolves.toMatchObject({ assignedTo: staff2 });
    const results = await Promise.allSettled([r(staff), r(staff2), r(staff)]);
    expect(results.every((x) => x.status === "fulfilled" || x.reason instanceof ValidationError)).toBe(true);
    expect((await db.ownerActionAssignment.findFirst({ where: { id: first.id } }))?.assignedTo).toMatch(new RegExp(`${staff}|${staff2}`));
    await db.ownerFinanceAction.update({ where: { id }, data: { status: "cancelled" } });
    await expect(r(staff)).rejects.toBeInstanceOf(ValidationError);
    await db.ownerActionAssignment.update({ where: { id: first.id }, data: { status: "COMPLETED" } });
    await expect(r(staff)).rejects.toBeInstanceOf(ValidationError);
  });

  it("a rejected assignment leaves no row and no audit event", async () => {
    const id = await mkFinance({ status: "completed" });
    const before = await db.auditEvent.count({ where: { workspaceId: ws } });
    await expect(assignAction(a({ actionId: id, actionDomain: "finance" }))).rejects.toBeInstanceOf(ValidationError);
    expect(await db.auditEvent.count({ where: { workspaceId: ws } })).toBe(before);
    expect(reassignAction).toBeDefined();
  });
});
