/**
 * Owner-only mutations behind OWNER_MANAGE must be performed by the verified workspace OWNER, not by any holder of the capability.
 * A workspace administrator's role bundle carries OWNER_MANAGE; routes that pass a hard-coded actorIsOwner:true would therefore
 * let an administrator act as the owner. Real enforcement + real policy, real PostgreSQL.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

let currentUser: string | null = null;
const session = () => ({ user: { id: currentUser!, email: "x@example.com", name: "X", isActive: true }, sessionId: randomUUID(), expiresAt: new Date(Date.now() + 86400000) });
vi.mock("@/services/auth", async (orig) => {
  const actual = await orig<typeof import("@/services/auth")>();
  return {
    ...actual,
    getSessionFact: vi.fn(async () => (currentUser ? { valid: true, session: session() } : { valid: false, reason: "NO_SESSION" })),
    getSession: vi.fn(async () => (currentUser ? session() : null)),
    getPolicyContextFact: vi.fn(async (workspaceId?: string) => {
      const policy = currentUser ? await actual.runPolicyContextReads(db, session() as never, workspaceId) : null;
      return policy ? { valid: true, policy } : { valid: false, reason: "not_found" };
    }),
  };
});

type Case = { name: string; path: string; method: "POST" | "DELETE"; body: () => unknown; routeModule: string };
const CASES: Case[] = [
  { name: "safety-gate opt-out", path: "/api/owner/gates/opt-out", method: "POST", routeModule: "@/app/api/owner/gates/opt-out/route", body: () => ({ reason: "approved", riskClass: "low" }) },
  { name: "approval memory", path: "/api/owner/approvals/memory", method: "POST", routeModule: "@/app/api/owner/approvals/memory/route", body: () => ({ scope: "ops.routine", contentHash: "abcdef0123456789", riskClass: "low" }) },
  { name: "standing instruction", path: "/api/owner/standing-instructions", method: "POST", routeModule: "@/app/api/owner/standing-instructions/route", body: () => ({ scope: "ops.routine", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [], riskClass: "low" }) },
];

async function call(user: string, c: Case) {
  currentUser = user;
  const mod = await import(c.routeModule);
  const req = new NextRequest(`http://localhost${c.path}`, { method: c.method, body: JSON.stringify(c.body()), headers: { "content-type": "application/json" } });
  const res = await mod[c.method](req, { params: Promise.resolve({}) });
  return res.status as number;
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] owner-only mutations require the verified workspace owner", () => {
  const owner = randomUUID(); const admin = randomUUID(); const ws = randomUUID();
  const worker = randomUUID(); const ownerB = randomUUID(); const wsB = randomUUID();
  beforeAll(async () => {
    for (const [u, n] of [[owner, "o"], [admin, "a"], [worker, "w"], [ownerB, "b"]] as const) await db.user.create({ data: { id: u, email: `oo-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "OO", slug: `oo-${ws.slice(0, 8)}` } });
    await db.workspace.create({ data: { id: wsB, name: "OOB", slug: `oob-${wsB.slice(0, 8)}` } });
    await db.clientAccount.create({ data: { id: wsB, name: "OOB", workspaceId: wsB } });
    await db.workspaceMembership.createMany({ data: [{ userId: ownerB, workspaceId: wsB, role: "owner" }, { userId: worker, workspaceId: ws, role: "submitter" }] });
    await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: ownerB, role: "admin_or_portfolio_manager", scope: "workspace", scopeId: wsB } });
    await db.clientAccount.create({ data: { id: ws, name: "OO", workspaceId: ws } });
    await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: ws, role: "owner" }, { userId: admin, workspaceId: ws, role: "admin" }] });
    for (const u of [owner, admin]) await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: "admin_or_portfolio_manager", scope: "workspace", scopeId: ws } });
  });
  for (const c of CASES) {
    it(`${c.name}: the owner succeeds, a workspace administrator is refused`, async () => {
      expect(await call(owner, c)).toBeLessThan(300);
      expect(await call(admin, c)).toBe(403);
    });
  }

  const READ_ROUTES = [
    ["equipment", "@/app/api/owner/equipment/route", "/api/owner/equipment"],
    ["processes", "@/app/api/owner/processes/route", "/api/owner/processes"],
    ["sop-documents", "@/app/api/owner/sop-documents/route", "/api/owner/sop-documents"],
    ["staff-training", "@/app/api/owner/staff-training/route", "/api/owner/staff-training"],
    ["standing-instructions", "@/app/api/owner/standing-instructions/route", "/api/owner/standing-instructions"],
  ] as const;
  const get = async (user: string | null, mod: string, path: string) => {
    currentUser = user;
    const m = await import(mod);
    const res = await m.GET(new NextRequest(`http://localhost${path}`), { params: Promise.resolve({}) });
    return { status: res.status as number, text: await res.text() };
  };
  for (const [name, mod, path] of READ_ROUTES) {
    it(`GET ${name}: OWNER_VIEW holders read; a plain member and an unauthenticated caller are refused`, async () => {
      expect((await get(owner, mod, path)).status).toBe(200);
      expect((await get(worker, mod, path)).status).toBe(403);
      expect([401, 403]).toContain((await get(null, mod, path)).status);
    });
  }
  it("GET standing-instructions never returns another tenant's rows", async () => {
    const created = await call(ownerB, { name: "b", path: "/api/owner/standing-instructions", method: "POST", routeModule: "@/app/api/owner/standing-instructions/route", body: () => ({ scope: "tenant-b-secret-scope", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [], riskClass: "low" }) });
    expect(created).toBeLessThan(300);
    const a = await get(owner, "@/app/api/owner/standing-instructions/route", "/api/owner/standing-instructions");
    expect(a.status).toBe(200);
    expect(a.text).not.toContain("tenant-b-secret-scope");
    expect((await get(ownerB, "@/app/api/owner/standing-instructions/route", "/api/owner/standing-instructions")).text).toContain("tenant-b-secret-scope");
  });
});
