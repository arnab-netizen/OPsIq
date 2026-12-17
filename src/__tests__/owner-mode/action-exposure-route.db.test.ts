// @vitest-environment node
/**
 * Owner exposure controls through the REAL route (GET/POST /api/owner/action-exposure) on a disposable loopback PostgreSQL:
 * establish and correct an exposure, see its source/currency/ceilings/approval state, understand a blocked execution, owner-only,
 * tenant-isolated, validated, idempotent, audited. Only @/services/auth is mocked (session/policy for the chosen actor).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { ROLES } from "@/domain/constants/roles";
import { recordStandingInstruction } from "@/services/owner-mode/owner-load.service";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";

let actor = randomUUID(), wsId = randomUUID(), wsRole = "owner";
vi.mock("@/services/auth", () => {
  const sess = () => ({ user: { id: actor, email: "t@example.com", name: "T", isActive: true }, sessionId: "test-session", expiresAt: new Date(Date.now() + 86400000) });
  const pol = () => ({ userId: actor, roles: [{ role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: wsId }], engagementMemberships: [], workspaceRole: wsRole });
  return { getSessionFact: vi.fn(async () => ({ valid: true, session: sess() })), getSession: vi.fn(async () => sess()), getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: pol() })), getPolicyContext: vi.fn(async () => pol()) };
});

const URL_ = "https://example.com/api/owner/action-exposure";
async function call(method: "GET" | "POST", arg: Record<string, string> | unknown) {
  const mod = await import("@/app/api/owner/action-exposure/route");
  const req = method === "GET"
    ? new NextRequest(`${URL_}?${new URLSearchParams(arg as Record<string, string>)}`, { method })
    : new NextRequest(URL_, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(arg) });
  const res = await (method === "GET" ? mod.GET : mod.POST)(req, { params: Promise.resolve({}) });
  return { status: res.status, body: await res.json() };
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] owner exposure controls through the real route", () => {
  const ws = randomUUID(), other = randomUUID(), owner = randomUUID(), admin = randomUUID(), sup = randomUUID(), biz = randomUUID();
  let cycleId = "";
  const as = (id: string, w: string, role: string) => { actor = id; wsId = w; wsRole = role; };
  const mkFinance = async () => {
    const id = randomUUID();
    await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId: biz, cycleId, recommendationCode: "send_reminder", findingCode: "FC", title: "t", description: "d", ownerRole: "owner", status: "assigned", priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date() } });
    return id;
  };

  beforeAll(async () => {
    for (const id of [ws, other]) await db.workspace.create({ data: { id, name: "ex", slug: `exr-${id.slice(0, 8)}` } });
    for (const u of [owner, admin, sup]) await db.user.create({ data: { id: u, email: `${u}@example.com`, updatedAt: new Date() } });
    await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: ws, role: "owner" }, { userId: admin, workspaceId: ws, role: "admin" }, { userId: sup, workspaceId: ws, role: "admin" }] });
    for (const u of [owner, admin]) await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: ws, isActive: true } });
    await db.ownerBusiness.create({ data: { id: biz, workspaceId: ws, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    const end = new Date(Date.now() - 40 * 86_400_000); const iso = (d: Date) => d.toISOString().slice(0, 10);
    const per = { periodStart: iso(new Date(end.getTime() - 20 * 86_400_000)), periodEnd: iso(end), currency: "INR" };
    await createCashflowSnapshot(biz, { ...per, bankBalance: 0 } as never, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...per, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as never, owner, ws);
    cycleId = (await runFinanceDiagnosis(biz, snap.id, owner, ws)).id;
  });

  it("establish → review → correct: unknown first, then recorded in the business currency with its source; owner-only, validated, idempotent, audited", async () => {
    const id = await mkFinance();
    as(owner, ws, "owner");
    const first = await call("GET", { actionId: id });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ kind: "finance", currency: "INR", exposureCents: null, source: "not_established" });
    expect(first.body.blocked.map((b: { code: string }) => b.code)).toContain("EXPOSURE_NOT_ESTABLISHED");

    as(admin, ws, "admin");
    expect((await call("POST", { kind: "finance", actionId: id, exposure: "1250.50" })).status).toBeGreaterThanOrEqual(400); // not the owner
    as(owner, ws, "owner");
    for (const bad of ["12.345", "-1", "abc", "1e3"]) expect((await call("POST", { kind: "finance", actionId: id, exposure: bad })).status).toBe(400);
    const rec = await call("POST", { kind: "finance", actionId: id, exposure: "1250.50" });
    expect(rec.status).toBe(200);
    expect(rec.body).toMatchObject({ changed: true, exposureCents: "125050" });
    expect(rec.body.view).toMatchObject({ exposureCents: "125050", source: "owner_recorded", recordedBy: owner, currency: "INR" });
    expect(rec.body.view.blocked).toEqual([]);
    expect((await call("POST", { kind: "finance", actionId: id, exposure: "1250.50" })).body.changed).toBe(false); // idempotent
    expect((await call("POST", { kind: "finance", actionId: id, exposure: "900" })).body).toMatchObject({ changed: true, exposureCents: "90000" }); // correction
    expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: id, eventName: "owner.action_exposure_recorded" } })).toBe(2);
  });

  it("tenant isolation: another workspace cannot read or record an action it does not own", async () => {
    const id = await mkFinance();
    as(randomUUID(), other, "owner");
    expect((await call("GET", { actionId: id })).status).toBeGreaterThanOrEqual(400);
    expect((await call("POST", { kind: "finance", actionId: id, exposure: "5" })).status).toBeGreaterThanOrEqual(400);
    expect((await db.ownerFinanceAction.findFirstOrThrow({ where: { id } })).exposureCents).toBeNull();
  });

  it("shows the standing-instruction ceiling and explains an exposure above it; shows an all-business delegated ceiling as not comparable across currencies", async () => {
    const id = await mkFinance();
    as(owner, ws, "owner");
    await recordStandingInstruction({ workspaceId: ws, actorId: owner, actorIsOwner: true, riskClass: "low", businessId: biz, scope: "finance.capped", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [], maxAmount: 100 });
    await call("POST", { kind: "finance", actionId: id, exposure: "100.01" });
    let v = (await call("GET", { actionId: id })).body;
    expect(v.standingCeilings).toEqual([expect.objectContaining({ scope: "finance.capped", maxAmount: 100, withinCeiling: false })]);
    expect(v.blocked.map((b: { code: string }) => b.code)).toContain("STANDING_CEILING_EXCEEDED");
    await call("POST", { kind: "finance", actionId: id, exposure: "100" });
    v = (await call("GET", { actionId: id })).body;
    expect(v.standingCeilings[0].withinCeiling).toBe(true);
    expect(v.blocked).toEqual([]);

    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: sup }, data: { authorityLimits: { approvalGrant: { domains: ["OPERATIONS"], businessId: null, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), maxAmountCents: 20000 } } } });
    v = (await call("GET", { actionId: id })).body;
    expect(v.delegatedCeilings).toEqual([expect.objectContaining({ userId: sup, maxAmountCents: "20000", scope: "all_businesses", comparable: true })]);
    await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "usd", businessType: "generic_local_service", currency: "USD", version: 1, updatedAt: new Date() } });
    v = (await call("GET", { actionId: id })).body;
    expect(v.delegatedCeilings[0].comparable).toBe(false);
    expect(v.blocked.map((b: { code: string }) => b.code)).toContain("CURRENCY_NOT_COMPARABLE");
    await db.ownerBusiness.updateMany({ where: { workspaceId: ws, currency: "USD" }, data: { isActive: false } });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: sup }, data: { authorityLimits: {} } });
  });

  it("a process task reuses its recorded cost estimate as the exposure and explains a stale approval", async () => {
    const taskKey = `ex-${randomUUID()}`;
    await db.processExecutionTask.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz, taskKey, sourceFamily: "PROCESS_CORRECTION", sourceFindingKey: "f", executionRoute: "CREATE_OWNER_APPROVAL_TASK", actionOwner: "OWNER", approvalLevel: "OWNER_APPROVAL_REQUIRED", status: "PROPOSED", requiredEvidence: [], evidenceRefs: [], completionCriteria: "c", reassessmentTrigger: "r", riskIfIgnored: "x", ownerVisibleSummary: "s", severity: "HIGH", priorityRank: 1, costEstimate: 100, updatedAt: new Date() } as never });
    as(owner, ws, "owner");
    expect((await call("GET", { actionId: taskKey })).body).toMatchObject({ kind: "process", exposureCents: "10000", source: "task_cost_estimate", blocked: [] });
    const { applyProcessExecutionAction } = await import("@/services/owner-mode/process-execution-bridge.service");
    await applyProcessExecutionAction({ workspaceId: ws, taskKey, action: "ACKNOWLEDGE", actorId: owner, actorRole: "owner" } as never);
    expect(await applyProcessExecutionAction({ workspaceId: ws, taskKey, action: "APPROVE", actorId: owner, actorRole: "owner" } as never)).toMatchObject({ ok: true });
    expect((await call("GET", { actionId: taskKey })).body.blocked).toEqual([]);
    await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey }, data: { costEstimate: 500 } });
    const v = (await call("GET", { actionId: taskKey })).body;
    expect(v.exposureCents).toBe("50000");
    expect(v.blocked.map((b: { code: string }) => b.code)).toEqual(["EXPOSURE_CHANGED"]);
  });
});
