/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows and route payloads are untyped */
/**
 * Source-level concerns on delegated execution and standing authority, each reproduced at the exact interleaving:
 *  1 stale delegate authority (reassigned after the route's assignee check)
 *  2 revocation / expiry of standing authority after the gate's check, before the commit
 *  3 finance completion must be atomic with closing the delegation
 *  4 standing authority is bound to the governed action itself, not to caller-supplied descriptions
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-decision/delegate-authority-races.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { recordStandingInstruction, revokeStandingInstruction } from "@/services/owner-mode/owner-load.service";
import { resolveOwnerApproval } from "@/services/owner-mode/owner-approval-resolution.service";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { assignAction } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";

let actor = ""; let mockWs = ""; let staffId = "";
const session = () => ({ user: { id: actor, email: "a@example.com", name: "A", isActive: true }, sessionId: "s", expiresAt: new Date(Date.now() + 86400000) });
vi.mock("@/services/auth", () => ({
  getSessionFact: vi.fn(async () => ({ valid: true, session: session() })),
  getSession: vi.fn(async () => session()),
  getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: { userId: actor, roles: [{ role: actor === staffId ? ROLES.ANALYST : ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: mockWs }], engagementMemberships: [] } })),
}));

const hooks: { beforeService?: () => Promise<void>; beforeCas?: () => Promise<void>; failClosure?: boolean } = {};
vi.mock("@/services/owner-finance/action.service", async (orig) => {
  const m: any = await orig();
  return { ...m, updateFinanceAction: async (...a: unknown[]) => { await hooks.beforeService?.(); return m.updateFinanceAction(...a); } };
});
vi.mock("@/services/owner-mode/owner-action-transition", async (orig) => {
  const m: any = await orig();
  return { ...m, applyGuardedActionTransition: async (...a: unknown[]) => { await hooks.beforeCas?.(); return m.applyGuardedActionTransition(...a); } };
});
vi.mock("@/services/owner-mode/owner-action-assignment-lifecycle.service", async (orig) => {
  const m: any = await orig();
  return { ...m, recordOutcome: async (...a: unknown[]) => { if (hooks.failClosure) throw new Error("closure failed"); return (m.recordOutcome as any)(...a); } };
});

const json = { "content-type": "application/json" };
async function exec(actionId: string, body: unknown) {
  const mod = await import("@/app/api/owner/finance/actions/[actionId]/execute/route");
  return mod.PATCH(new NextRequest(`http://localhost/x/${actionId}`, { method: "PATCH", body: JSON.stringify(body), headers: json }), { params: Promise.resolve({ actionId }) });
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] delegate authority races and binding", () => {
  const ws = randomUUID(); const other = randomUUID(); const biz = randomUUID(); const bizOther = randomUUID();
  const owner = randomUUID(); const staff = randomUUID(); const staff2 = randomUUID();
  const scope = "finance.routine"; let cycleId = "";
  const mkAction = async (code: string, extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId: biz, cycleId, recommendationCode: code, findingCode: "FC", title: "t", description: "d", ownerRole: "owner", status: "assigned", assignedTo: staff, priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date(), ...extra } });
    return id;
  };
  const instr = (o: Record<string, unknown> = {}) => recordStandingInstruction({ workspaceId: ws, businessId: biz, actorId: owner, actorIsOwner: true, scope, allowedActionTypes: ["REC_A"], forbiddenActionTypes: [], riskClass: "low", ...o } as any);
  const authorise = (actionId: string, code = "REC_A") => resolveOwnerApproval({ workspaceId: ws, scope, contentHash: actionId.replace(/-/g, "").padEnd(64, "0"), riskClass: "low", actionType: code, amount: null, businessId: biz, subjectRef: actionId });

  beforeAll(async () => {
    mockWs = ws; staffId = staff;
    for (const id of [ws, other]) { await db.workspace.create({ data: { id, name: "r", slug: `r-${id.slice(0, 8)}` } }); await db.clientAccount.create({ data: { id, name: "r", updatedAt: new Date() } }); }
    for (const u of [owner, staff, staff2]) {
      await db.user.create({ data: { id: u, email: `${u}@example.com`, isActive: true, updatedAt: new Date() } });
      await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: u === owner ? "admin" : "member", isActive: true } });
      await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: u === owner ? ROLES.ADMIN_OR_PORTFOLIO_MANAGER : ROLES.ANALYST, scope: "workspace", scopeId: ws, isActive: true } });
    }
    await db.ownerBusiness.create({ data: { id: biz, workspaceId: ws, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    for (const u of [staff, staff2]) await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: u, businessId: biz } });
    await db.ownerBusiness.create({ data: { id: bizOther, workspaceId: other, name: "b2", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    // Current evidence + a real diagnosis, so the safety gates see the same state they would in operation
    const end = new Date(Date.now() - 40 * 86_400_000); const iso = (d: Date) => d.toISOString().slice(0, 10);
    const p = { periodStart: iso(new Date(end.getTime() - 20 * 86_400_000)), periodEnd: iso(end), currency: "INR" };
    await createCashflowSnapshot(biz, { ...p, bankBalance: 0 } as any, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...p, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as any, owner, ws);
    cycleId = (await runFinanceDiagnosis(biz, snap.id, owner, ws)).id;
  });
  beforeEach(() => { hooks.beforeService = undefined; hooks.beforeCas = undefined; hooks.failClosure = false; actor = staff; });
  afterAll(async () => {
    for (const m of ["ownerActionAssignment", "ownerFinanceAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerStandingInstruction", "ownerBusiness", "auditEvent"]) await (db as any)[m].deleteMany({ where: { workspaceId: { in: [ws, other] } } }).catch(() => undefined);
    await db.membershipBusinessScope.deleteMany({ where: { workspaceId: ws } });
    await db.userRoleAssignment.deleteMany({ where: { scopeId: ws } });
    await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
    await db.clientAccount.deleteMany({ where: { id: { in: [ws, other] } } });
    await db.workspace.deleteMany({ where: { id: { in: [ws, other] } } });
    await db.user.deleteMany({ where: { id: { in: [owner, staff, staff2] } } });
  });

  it("1. a delegate reassigned between the route's check and the mutation cannot act", async () => {
    const a = await mkAction("REC_X");
    hooks.beforeService = async () => { await db.ownerFinanceAction.update({ where: { id: a }, data: { assignedTo: staff2 } }); };
    const res = await exec(a, { status: "in_progress" });
        expect(res.status).toBe(409);
    expect(await db.ownerFinanceAction.findFirst({ where: { id: a } })).toMatchObject({ status: "assigned", assignedTo: staff2 });
  });

  it("2a. revocation after the gate's check but before the commit stops the execution", async () => {
    await instr(); const a = await mkAction("REC_A"); expect((await authorise(a)).outcome).toBe("auto_handled");
    hooks.beforeCas = async () => { const i = await db.ownerStandingInstruction.findFirst({ where: { workspaceId: ws, status: "active" } }); await revokeStandingInstruction({ workspaceId: ws, instructionId: i!.id, actorId: owner, actorIsOwner: true }); };
    const res = await exec(a, { status: "in_progress" });
    expect(res.status).toBe(409);
    expect((await db.ownerFinanceAction.findFirst({ where: { id: a } }))!.status).toBe("assigned");
  });

  it("2b. expiry after the gate's check but before the commit stops the execution", async () => {
    await instr({ validUntil: new Date(Date.now() + 1500) }); const a = await mkAction("REC_A"); expect((await authorise(a)).outcome).toBe("auto_handled");
    hooks.beforeCas = async () => { await new Promise((r) => setTimeout(r, 1800)); };
    const res = await exec(a, { status: "in_progress" });
    expect(res.status).toBe(409);
    expect((await db.ownerFinanceAction.findFirst({ where: { id: a } }))!.status).toBe("assigned");
  });

  it("3. a failed delegation closure rolls the completion back (atomic), never a completed action with an open delegation", async () => {
    await db.ownerStandingInstruction.deleteMany({ where: { workspaceId: ws } });
    const a = await mkAction("REC_Z", { status: "in_progress", exposureCents: BigInt(0) });
    await assignAction({ workspaceId: ws, actorId: owner, idempotencyKey: `a-${a}`, businessId: biz, actionId: a, actionDomain: "finance", assignedTo: staff });
    hooks.failClosure = true;
    const res = await exec(a, { status: "completed", completionNotes: "done", completionEvidence: ["e"] });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await db.ownerFinanceAction.findFirst({ where: { id: a } }))!.status).toBe("in_progress");
    expect((await db.ownerActionAssignment.findFirst({ where: { workspaceId: ws, actionId: a } }))!.status).toBe("ASSIGNED");
    hooks.failClosure = false;
    expect((await exec(a, { status: "completed", completionNotes: "done", completionEvidence: ["e"] })).status).toBe(200);
    expect((await db.ownerActionAssignment.findFirst({ where: { workspaceId: ws, actionId: a } }))!.status).toBe("COMPLETED");
  });

  it("4. authority binds to the actual governed action: its workspace, business and own action type; unknown amounts never pass a limit", async () => {
    actor = owner;
    await instr({ allowedActionTypes: ["REC_A", "REC_B"] });
    const a = await mkAction("REC_A");
    const call = (o: Record<string, unknown>) => resolveOwnerApproval({ workspaceId: ws, scope, contentHash: "h".repeat(64), riskClass: "low", actionType: "REC_A", amount: null, businessId: biz, subjectRef: a, ...o } as any);
    await expect(call({ subjectRef: randomUUID() })).rejects.toThrow(); // no such action in this workspace
    await expect(call({ workspaceId: other })).rejects.toThrow(); // another tenant's authority cannot cover it
    await expect(call({ businessId: bizOther })).rejects.toThrow(); // not the action's business
    await expect(call({ actionType: "REC_B" })).rejects.toThrow(); // allowed by policy, but not what this action is
    await expect(call({ scope: "ops.routine" })).rejects.toThrow(); // a policy of another domain
    expect((await call({})).outcome).toBe("auto_handled");
    await instr({ allowedActionTypes: ["REC_A"], maxAmount: 100 }); // supersedes: now amount-limited
    expect((await call({})).outcome).toBe("needs_owner_approval"); // the action carries no governed amount: unknown is not zero
  });
});
