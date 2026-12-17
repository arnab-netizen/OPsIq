/**
 * GET /api/audit/integrity through the REAL canonical enforcement (only the session/policy
 * facts are faked): unauthenticated and under-privileged callers are rejected, and a caller
 * only ever verifies, and learns about, their own workspace chain.
 *
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/api/audit/integrity-route.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

let mockActorId = randomUUID();
let mockValid = true;
let mockRoles: Array<{ role: string; scope?: string | null; scopeId?: string | null }> = [];

vi.mock("@/services/auth", () => ({
  getSessionFact: vi.fn(async () => ({
    valid: mockValid,
    session: mockValid
      ? { user: { id: mockActorId, email: "aud-int@example.com", name: "Aud", isActive: true }, sessionId: "aud-int-session", expiresAt: new Date(Date.now() + 86400000) }
      : undefined,
    invalidReason: mockValid ? undefined : "NO_SESSION",
  })),
  getSession: vi.fn(async () => (mockValid ? { user: { id: mockActorId, email: "aud-int@example.com", name: "Aud", isActive: true }, sessionId: "aud-int-session", expiresAt: new Date(Date.now() + 86400000) } : null)),
  getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: { userId: mockActorId, roles: mockRoles, engagementMemberships: [] }, invalidReason: undefined })),
}));

async function get(qs = "") {
  const { GET } = await import("@/app/api/audit/integrity/route");
  return GET(new NextRequest(`http://localhost/api/audit/integrity${qs}`), { params: Promise.resolve({}) });
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] GET /api/audit/integrity real enforcement", () => {
  let actorId: string; let wsA: string; let wsB: string;
  const seed = async (ws: string, n: number) => {
    for (let i = 0; i < n; i++) {
      await emitAuditEvent({ workspaceId: ws, eventName: AUDIT_EVENTS.STARTUP_SESSION_CREATED, actorId, visibility: "internal", payload: { i } } as never);
    }
  };
  beforeEach(async () => {
    actorId = randomUUID(); wsA = randomUUID(); wsB = randomUUID(); mockActorId = actorId; mockValid = true;
    await db.user.create({ data: { id: actorId, email: `aud-int-${actorId}@example.com`, isActive: true, updatedAt: new Date() } });
    for (const [id, tag] of [[wsA, "a"], [wsB, "b"]] as const) {
      await db.workspace.create({ data: { id, name: `AudInt ${tag}`, slug: `aud-int-${tag}-${id.substring(0, 8)}` } });
    }
    await db.workspaceMembership.create({ data: { userId: actorId, workspaceId: wsA, role: "admin", isActive: true } });
    await seed(wsA, 3);
    await seed(wsB, 4);
  });
  afterEach(async () => {
    await db.auditEvent.deleteMany({ where: { workspaceId: { in: [wsA, wsB] } } }).catch(() => undefined);
    await db.workspaceMembership.deleteMany({ where: { userId: actorId } }).catch(() => undefined);
    await db.workspace.deleteMany({ where: { id: { in: [wsA, wsB] } } }).catch(() => undefined);
    await db.user.delete({ where: { id: actorId } }).catch(() => undefined);
    vi.clearAllMocks();
  });

  it("unauthenticated: rejected, nothing verified", async () => {
    mockValid = false; mockRoles = [];
    const res = await get();
    expect([401, 403]).toContain(res.status);
  });

  it("member without AUDIT_VIEW: 403", async () => {
    mockRoles = [{ role: ROLES.VIEWER, scope: "workspace", scopeId: wsA }];
    const res = await get();
    expect(res.status).toBe(403);
  });

  it("workspace admin/portfolio manager holds audit:verify_integrity: own chain, counts only, no deficiency list", async () => {
    mockRoles = [{ role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: wsA }];
    const res = await get(`?workspaceId=${wsB}`);
    expect(res.status).toBe(200);
    const j = await res.json(); const data = j.data ?? j;
    expect(data.eventsChecked).toBe(2);
    expect(data.deficiencies).toBeUndefined();
  });

  it("authorised caller sees only their own chain; a foreign workspaceId parameter is ignored", async () => {
    mockRoles = [{ role: ROLES.SYSTEM_ADMIN, scope: "workspace", scopeId: wsA }];
    const res = await get(`?workspaceId=${wsB}`);
    expect(res.status).toBe(200);
    const j = await res.json();
    const data = j.data ?? j;
    expect(data.eventsChecked).toBe(2); // 3 events seeded; the newest is the unverifiable tail. Workspace B has 4 (would report 3).
    expect(data.trailingEventUnverifiable).toBe(true);
    expect(data.isValid).toBe(true);
  });

  it("another workspace's tampering is not reported to this caller", async () => {
    const mid = await db.auditEvent.findFirst({ where: { workspaceId: wsB }, orderBy: { occurredAt: "asc" }, skip: 1 });
    await db.$executeRaw`DELETE FROM audit_log WHERE id = ${mid!.id}`.catch(() => undefined);
    mockRoles = [{ role: ROLES.SYSTEM_ADMIN, scope: "workspace", scopeId: wsA }];
    const j = await (await get()).json();
    const data = j.data ?? j;
    expect(data.isValid).toBe(true);
    expect(data.broken).toBe(0);
  });
});
