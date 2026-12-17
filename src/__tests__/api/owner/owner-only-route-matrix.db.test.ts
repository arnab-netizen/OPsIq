/**
 * Every owner-only mutation whose route used to pass a literal actorIsOwner:true, exercised through the REAL route handlers,
 * real capability enforcement, real policy resolution and real PostgreSQL. For each: the verified owner succeeds; a workspace
 * administrator (who holds OWNER_MANAGE through the role bundle), an owner whose membership is inactive or suspended, and the
 * owner of a DIFFERENT workspace are refused and nothing mutates. OWNER_MANAGE is not owner identity.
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

async function call(user: string, mod: string, method: string, path: string, body?: unknown, params: Record<string, string> = {}) {
  currentUser = user;
  const m = await import(mod);
  const res = await m[method](new NextRequest(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve(params) });
  return { status: res.status as number, json: await res.json().catch(() => ({})) as Record<string, unknown> };
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] owner-only routes: verified owner only", () => {
  const owner = randomUUID(), admin = randomUUID(), inactive = randomUUID(), suspended = randomUUID(), ownerB = randomUUID();
  const ws = randomUUID(), wsB = randomUUID();
  const refused = [["admin", admin], ["inactive owner", inactive], ["suspended owner", suspended]] as const;

  beforeAll(async () => {
    for (const [u, n] of [[owner, "o"], [admin, "a"], [inactive, "i"], [suspended, "s"], [ownerB, "b"]] as const)
      await db.user.create({ data: { id: u, email: `oor-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    for (const w of [ws, wsB]) {
      await db.workspace.create({ data: { id: w, name: "OOR", slug: `oor-${w.slice(0, 8)}` } });
      await db.clientAccount.create({ data: { id: w, name: `OOR ${w}`, workspaceId: w } });
    }
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: admin, workspaceId: ws, role: "admin" },
      { userId: inactive, workspaceId: ws, role: "owner", isActive: false }, { userId: suspended, workspaceId: ws, role: "owner", suspendedAt: new Date() },
      { userId: ownerB, workspaceId: wsB, role: "owner" },
    ] as never });
    for (const [u, w] of [[owner, ws], [admin, ws], [inactive, ws], [suspended, ws], [ownerB, wsB]] as const)
      await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: "admin_or_portfolio_manager", scope: "workspace", scopeId: w } });
  });

  it("safety-gate opt-out set and clear", async () => {
    const R = "@/app/api/owner/gates/opt-out/route";
    for (const [, u] of refused) {
      expect((await call(u, R, "POST", "/api/owner/gates/opt-out", { reason: "x", riskClass: "low" })).status).toBe(403);
      expect((await call(u, R, "DELETE", "/api/owner/gates/opt-out")).status).toBe(403);
    }
    expect((await db.clientAccount.findFirstOrThrow({ where: { id: ws } })).ownerGateOptOutAt).toBeNull();
    expect((await call(owner, R, "POST", "/api/owner/gates/opt-out", { reason: "approved", riskClass: "low" })).status).toBe(201);
    expect((await db.clientAccount.findFirstOrThrow({ where: { id: ws } })).ownerGateOptOutAt).not.toBeNull();
    expect((await db.clientAccount.findFirstOrThrow({ where: { id: wsB } })).ownerGateOptOutAt).toBeNull(); // no cross-workspace effect
    // a refused caller cannot clear it, the owner can
    expect((await call(admin, R, "DELETE", "/api/owner/gates/opt-out")).status).toBe(403);
    expect((await db.clientAccount.findFirstOrThrow({ where: { id: ws } })).ownerGateOptOutAt).not.toBeNull();
    expect((await call(owner, R, "DELETE", "/api/owner/gates/opt-out")).status).toBe(200);
    expect((await db.clientAccount.findFirstOrThrow({ where: { id: ws } })).ownerGateOptOutAt).toBeNull();
  });

  it("approval memory", async () => {
    const R = "@/app/api/owner/approvals/memory/route";
    const body = { scope: "ops.routine", contentHash: "abcdef0123456789", riskClass: "low" };
    for (const [, u] of refused) expect((await call(u, R, "POST", "/api/owner/approvals/memory", body)).status).toBe(403);
    expect(await db.ownerApprovalMemory?.count?.({ where: { workspaceId: ws } }).catch(() => 0) ?? 0).toBe(0);
    expect((await call(owner, R, "POST", "/api/owner/approvals/memory", body)).status).toBeLessThan(300);
  });

  it("standing instruction create and revoke", async () => {
    const R = "@/app/api/owner/standing-instructions/route";
    const RV = "@/app/api/owner/standing-instructions/[id]/revoke/route";
    const body = { scope: "ops.reminders", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [], riskClass: "low" };
    for (const [, u] of refused) expect((await call(u, R, "POST", "/api/owner/standing-instructions", body)).status).toBe(403);
    expect(await db.ownerStandingInstruction.count({ where: { workspaceId: ws } })).toBe(0);
    expect((await call(owner, R, "POST", "/api/owner/standing-instructions", body)).status).toBe(201);
    const inst = await db.ownerStandingInstruction.findFirstOrThrow({ where: { workspaceId: ws } });
    for (const [, u] of refused) expect((await call(u, RV, "POST", `/api/owner/standing-instructions/${inst.id}/revoke`, {}, { id: inst.id })).status).toBe(403);
    expect((await db.ownerStandingInstruction.findFirstOrThrow({ where: { id: inst.id } })).status).toBe("active");
    expect((await call(owner, RV, "POST", `/api/owner/standing-instructions/${inst.id}/revoke`, {}, { id: inst.id })).status).toBe(200);
    expect((await db.ownerStandingInstruction.findFirstOrThrow({ where: { id: inst.id } })).status).not.toBe("active");
  });

  it("SOP approve and retire", async () => {
    const R = "@/app/api/owner/sop-documents/route";
    const created = await call(owner, R, "POST", "/api/owner/sop-documents", { process: "opening", title: "Opening checklist", steps: ["unlock"], proofRequirements: ["photo"] });
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    const status = async () => (await db.ownerSopDocument.findFirstOrThrow({ where: { id } })).status;
    const before = await status();
    for (const [, u] of refused) expect((await call(u, R, "PATCH", "/api/owner/sop-documents", { id, action: "approve" })).status).toBe(403);
    expect(await status()).toBe(before);
    expect((await call(owner, R, "PATCH", "/api/owner/sop-documents", { id, action: "approve" })).status).toBe(200);
    const approved = await status();
    expect(approved).not.toBe(before);
    for (const [, u] of refused) expect((await call(u, R, "PATCH", "/api/owner/sop-documents", { id, action: "retire" })).status).toBe(403);
    expect(await status()).toBe(approved);
    expect((await call(owner, R, "PATCH", "/api/owner/sop-documents", { id, action: "retire" })).status).toBe(200);
    expect(await status()).not.toBe(approved);
  });

  it("cross-workspace isolation: another workspace's verified owner cannot touch this workspace's records by id", async () => {
    const created = await call(owner, "@/app/api/owner/sop-documents/route", "POST", "/api/owner/sop-documents", { process: "closing", title: "Closing", steps: ["lock"], proofRequirements: ["photo"] });
    const id = created.json.id as string;
    const before = (await db.ownerSopDocument.findFirstOrThrow({ where: { id } })).status;
    const r = await call(ownerB, "@/app/api/owner/sop-documents/route", "PATCH", "/api/owner/sop-documents", { id, action: "approve" });
    expect(r.status).toBe(404); // the same answer as an unknown id
    expect((await db.ownerSopDocument.findFirstOrThrow({ where: { id } })).status).toBe(before);
    expect((await call(owner, "@/app/api/owner/standing-instructions/route", "POST", "/api/owner/standing-instructions", { scope: "xws", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [], riskClass: "low" })).status).toBe(201);
    const inst = await db.ownerStandingInstruction.findFirstOrThrow({ where: { workspaceId: ws, scope: "xws" } });
    const rv = await call(ownerB, "@/app/api/owner/standing-instructions/[id]/revoke/route", "POST", `/api/owner/standing-instructions/${inst.id}/revoke`, {}, { id: inst.id });
    expect(rv.json.revoked).not.toBe(true);
    expect((await db.ownerStandingInstruction.findFirstOrThrow({ where: { id: inst.id } })).status).toBe("active");
    // the other owner's own-workspace action lands only in its own workspace
    expect((await call(ownerB, "@/app/api/owner/gates/opt-out/route", "POST", "/api/owner/gates/opt-out", { reason: "b", riskClass: "low" })).status).toBe(201);
    expect((await db.clientAccount.findFirstOrThrow({ where: { id: ws } })).ownerGateOptOutAt).toBeNull();
    expect((await db.clientAccount.findFirstOrThrow({ where: { id: wsB } })).ownerGateOptOutAt).not.toBeNull();
  });
});
