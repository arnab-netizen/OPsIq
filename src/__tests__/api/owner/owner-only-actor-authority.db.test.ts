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
  beforeAll(async () => {
    for (const [u, n] of [[owner, "o"], [admin, "a"]] as const) await db.user.create({ data: { id: u, email: `oo-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "OO", slug: `oo-${ws.slice(0, 8)}` } });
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
});
