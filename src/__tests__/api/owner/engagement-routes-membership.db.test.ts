/**
 * The remaining engagement routes require ACTIVE engagement membership (not just a workspace-wide role), through the REAL
 * canonical enforcement (only session/policy facts are faked).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/api/owner/engagement-routes-membership.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

let mockActorId = randomUUID();
let mockWs = "";
const session = () => ({ user: { id: mockActorId, email: "xm@example.com", name: "XM", isActive: true }, sessionId: "xm-session", expiresAt: new Date(Date.now() + 86400000) });
vi.mock("@/services/auth", () => ({
  getSessionFact: vi.fn(async () => ({ valid: true, session: session() })),
  getSession: vi.fn(async () => session()),
  getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: { userId: mockActorId, roles: [{ role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: mockWs }], engagementMemberships: [] } })),
}));

type Call = [string, "GET" | "POST" | "PUT"];
const ROUTES: Call[] = [
  ["escalation-checks", "POST"], ["escalation-checks", "GET"], ["business-impact/detail", "GET"], ["review-cycles", "POST"],
  ["acknowledge", "POST"], ["constraint-checks", "POST"], ["outcomes", "GET"], ["recommendations/rerank", "POST"],
  ["intervention-state", "GET"], ["intervention-state", "PUT"],
];
async function call(engagementId: string, [path, method]: Call) {
  const mod = (await import(`@/app/api/engagements/[engagementId]/${path}/route`)) as Record<string, (r: NextRequest, c: unknown) => Promise<Response>>;
  const body = method === "GET" ? undefined : JSON.stringify(path === "constraint-checks" ? { engagementId, capacityInput: { availableCapacity: 1, requiredCapacity: 1 }, cashInput: { monthlyBurn: 1, currentCash: 1 } } : {});
  const req = new NextRequest(`http://localhost/api/engagements/${engagementId}/${path}`, { method, ...(body ? { body, headers: { "content-type": "application/json", "idempotency-key": randomUUID() } } : {}) });
  return mod[method](req, { params: Promise.resolve({ engagementId }) });
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] experiment routes enforce engagement membership", () => {
  let actor: string; let ws: string; let eng: string;
  beforeEach(async () => {
    actor = randomUUID(); ws = randomUUID(); eng = randomUUID(); mockActorId = actor; mockWs = ws;
    await db.user.create({ data: { id: actor, email: `xm-${actor}@example.com`, isActive: true, updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "xm", slug: `xm-${ws.substring(0, 8)}` } });
    await db.workspaceMembership.create({ data: { userId: actor, workspaceId: ws, role: "admin", isActive: true } });
    const client = randomUUID();
    await db.clientAccount.create({ data: { id: client, workspaceId: ws, name: "c", updatedAt: new Date() } });
    await db.engagement.create({ data: { id: eng, code: `X-${eng.slice(0, 8)}`, title: "t", clientId: client, workspaceId: ws, serviceTier: "standard", engagementMode: "advisory", healthStatus: "healthy", updatedAt: new Date() } });
  });
  afterEach(async () => {
    await db.engagementMembership.deleteMany({ where: { engagementId: eng } }).catch(() => undefined);
    await db.engagement.deleteMany({ where: { id: eng } }).catch(() => undefined);
    await db.clientAccount.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.auditEvent.deleteMany({ where: { workspaceId: ws } }).catch(() => undefined);
    await db.workspaceMembership.deleteMany({ where: { userId: actor } }).catch(() => undefined);
    await db.workspace.deleteMany({ where: { id: ws } }).catch(() => undefined);
    await db.user.delete({ where: { id: actor } }).catch(() => undefined);
    vi.clearAllMocks();
  });

  it("a workspace admin who is not an engagement member is refused on every route; outcomes/intervention-state serve an active member", async () => {
    for (const r of ROUTES) expect([r.join(" "), (await call(eng, r)).status]).toEqual([r.join(" "), 403]);
    expect((await call(eng, ["escalation-checks", "POST"])).status).toBe(403);
    await db.engagementMembership.create({ data: { id: randomUUID(), userId: actor, engagementId: eng, role: "consultant" } });
    expect((await call(eng, ["outcomes", "GET"])).status).not.toBe(403);
    expect((await call(eng, ["intervention-state", "GET"])).status).not.toBe(403);
    expect((await call("not-a-uuid", ["outcomes", "GET"])).status).toBe(403);
  });
});
