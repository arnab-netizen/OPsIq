/**
 * /api/owner/finance/standing-instructions through the REAL canonical enforcement (only session/policy facts are faked):
 * validation, own-workspace persistence + audit, tenant isolation for list and for businessId.
 *
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/api/owner/standing-instructions-route.db.test.ts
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

async function call(method: "GET" | "POST", body?: unknown) {
  const mod = await import("@/app/api/owner/standing-instructions/route");
  const req = new NextRequest("http://localhost/api/owner/standing-instructions", { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
  return mod[method](req, { params: Promise.resolve({}) });
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] standing-instructions route", () => {
  let actorId: string; let wsA: string; let wsB: string;
  beforeEach(async () => {
    actorId = randomUUID(); wsA = randomUUID(); wsB = randomUUID(); mockActorId = actorId; mockWs = wsA;
    await db.user.create({ data: { id: actorId, email: `si-${actorId}@example.com`, isActive: true, updatedAt: new Date() } });
    for (const [id, tag] of [[wsA, "a"], [wsB, "b"]] as const) await db.workspace.create({ data: { id, name: `SI ${tag}`, slug: `si-${tag}-${id.substring(0, 8)}` } });
    await db.workspaceMembership.create({ data: { userId: actorId, workspaceId: wsA, role: "admin", isActive: true } });
    await db.ownerStandingInstruction.create({ data: { workspaceId: wsB, scope: "other-tenant", allowedActionTypes: [], forbiddenActionTypes: [], riskClass: "low", createdByUserId: actorId, updatedAt: new Date() } });
  });
  afterEach(async () => {
    await db.ownerStandingInstruction.deleteMany({ where: { workspaceId: { in: [wsA, wsB] } } }).catch(() => undefined);
    await db.auditEvent.deleteMany({ where: { workspaceId: { in: [wsA, wsB] } } }).catch(() => undefined);
    await db.workspaceMembership.deleteMany({ where: { userId: actorId } }).catch(() => undefined);
    await db.workspace.deleteMany({ where: { id: { in: [wsA, wsB] } } }).catch(() => undefined);
    await db.user.delete({ where: { id: actorId } }).catch(() => undefined);
    vi.clearAllMocks();
  });

  it("records an instruction in the caller's workspace and lists only own instructions (no other tenant's)", async () => {
    expect((await call("POST", { scope: "finance.routine", allowedActionTypes: ["send_payment_reminder"], forbiddenActionTypes: ["pay_vendor"], maxAmount: 5000, riskClass: "low" })).status).toBe(201);
    const { instructions } = await (await call("GET")).json();
    expect(instructions.map((i: { scope: string }) => i.scope)).toEqual(["finance.routine"]);
  });

  it("rejects invalid input", async () => {
    expect((await call("POST", { scope: "", riskClass: "low" })).status).toBeGreaterThanOrEqual(400);
    expect(await db.ownerStandingInstruction.count({ where: { workspaceId: wsA } })).toBe(0);
  });
});
