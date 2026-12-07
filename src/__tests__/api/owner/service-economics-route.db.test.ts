/**
 * /api/owner/finance/service-economics through the REAL canonical enforcement (only session/policy facts are faked):
 * validation, own-workspace persistence + audit, tenant isolation for list and for businessId.
 *
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/api/owner/service-economics-route.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

let mockActorId = randomUUID();
let mockWs = "";
const session = () => ({ user: { id: mockActorId, email: "se@example.com", name: "SE", isActive: true }, sessionId: "se-session", expiresAt: new Date(Date.now() + 86400000) });
vi.mock("@/services/auth", () => ({
  getSessionFact: vi.fn(async () => ({ valid: true, session: session() })),
  getSession: vi.fn(async () => session()),
  getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: { userId: mockActorId, roles: [{ role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: mockWs }], engagementMemberships: [] } })),
}));

const orders = [{ revenue: 1000, labourCost: 300, materialCost: 200 }, { revenue: 500, labourCost: 400, deliveryCost: 250 }];
async function call(method: "GET" | "POST", body?: unknown) {
  const mod = await import("@/app/api/owner/finance/service-economics/route");
  const req = new NextRequest("http://localhost/api/owner/finance/service-economics", { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
  return mod[method](req, { params: Promise.resolve({}) });
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] service-economics route", () => {
  let actorId: string; let wsA: string; let wsB: string; let bizB: string;
  beforeEach(async () => {
    actorId = randomUUID(); wsA = randomUUID(); wsB = randomUUID(); bizB = randomUUID(); mockActorId = actorId; mockWs = wsA;
    await db.user.create({ data: { id: actorId, email: `se-${actorId}@example.com`, isActive: true, updatedAt: new Date() } });
    for (const [id, tag] of [[wsA, "a"], [wsB, "b"]] as const) await db.workspace.create({ data: { id, name: `SE ${tag}`, slug: `se-${tag}-${id.substring(0, 8)}` } });
    await db.workspaceMembership.create({ data: { userId: actorId, workspaceId: wsA, role: "admin", isActive: true } });
    await db.ownerServiceEconomics.create({ data: { id: randomUUID(), workspaceId: wsB, serviceLine: "other-tenant", revenue: 1, directCost: 0, contributionMargin: 1, contributionMarginPct: 1 } });
  });
  afterEach(async () => {
    await db.ownerServiceEconomics.deleteMany({ where: { workspaceId: { in: [wsA, wsB] } } }).catch(() => undefined);
    await db.auditEvent.deleteMany({ where: { workspaceId: { in: [wsA, wsB] } } }).catch(() => undefined);
    await db.workspaceMembership.deleteMany({ where: { userId: actorId } }).catch(() => undefined);
    await db.workspace.deleteMany({ where: { id: { in: [wsA, wsB] } } }).catch(() => undefined);
    await db.user.delete({ where: { id: actorId } }).catch(() => undefined);
    vi.clearAllMocks();
  });

  it("computes contribution margin, persists in the caller's workspace, audits, and lists only own records", async () => {
    const res = await call("POST", { serviceLine: "Installation", orders, usage: { labourHours: 10 } });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ serviceLine: "Installation", revenue: 1500, directCost: 1150, contributionMargin: 350, lossMaking: false });
    expect(body.profitPerLabourHour).toBeCloseTo(35);
    expect(await db.auditEvent.count({ where: { workspaceId: wsA, eventName: "owner.service_economics_recorded" } })).toBe(1);
    const list = await (await call("GET")).json();
    expect(list.map((r: { serviceLine: string }) => r.serviceLine)).toEqual(["Installation"]);
  });

  it("audit failure rolls the record back (record and audit commit together)", async () => {
    const audit = await import("@/infra/audit");
    const spy = vi.spyOn(audit, "emitAuditEvent").mockRejectedValueOnce(new Error("audit store down"));
    const res = await call("POST", { serviceLine: "Atomic", orders });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await db.ownerServiceEconomics.count({ where: { workspaceId: wsA, serviceLine: "Atomic" } })).toBe(0);
    spy.mockRestore();
  });

  it("rejects invalid input and another tenant's businessId; nothing is persisted", async () => {
    expect((await call("POST", { serviceLine: "X", orders: [{ revenue: -5 }] })).status).toBeGreaterThanOrEqual(400);
    expect((await call("POST", { serviceLine: "X", orders: [] })).status).toBeGreaterThanOrEqual(400);
    expect((await call("POST", { serviceLine: "X", orders, unexpected: 1 })).status).toBeGreaterThanOrEqual(400);
    expect((await call("POST", { serviceLine: "X", orders, businessId: bizB })).status).toBe(404);
    expect(await db.ownerServiceEconomics.count({ where: { workspaceId: wsA } })).toBe(0);
  });
});
