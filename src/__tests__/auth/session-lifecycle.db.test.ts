/**
 * Canonical session lifecycle — real login/logout-era routes, real canonical enforcement, real Postgres, NO auth mock:
 * only the Next.js cookie jar is stubbed. Proves: hashed-at-rest tokens, legacy raw sessions still valid (transition),
 * a stored hash is not replayable, revoked credentials are rejected on the next request, own-user scope, audit atomicity,
 * and the enforced per-user session cap (so the self-service list is never truncated).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { ROLES } from "@/domain/constants/roles";

const jar = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && jar.token ? { value: jar.token } : undefined), set: vi.fn(), delete: vi.fn() }),
}));

const ctx = { params: Promise.resolve({}) };
let U = ""; let V = ""; let WS = "";
const mkUser = async (id: string) => db.user.create({ data: { id, email: `sl-${id}@test.local`, name: "S", isActive: true, hashedPassword: "$2a$10$ownerownerownerownerownerownerownerownerownerownerow", updatedAt: new Date() } });
async function seed(): Promise<void> {
  U = randomUUID(); V = randomUUID(); WS = randomUUID();
  await mkUser(U); await mkUser(V);
  await db.workspace.create({ data: { id: WS, name: "SL WS", slug: `sl-${WS.slice(0, 8)}` } });
  for (const u of [U, V]) {
    await db.workspaceMembership.create({ data: { userId: u, workspaceId: WS, role: "owner", isActive: true } });
    await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: WS, isActive: true } });
  }
}
const list = async () => (await import("@/app/api/auth/sessions/route")).GET(new NextRequest("https://example.com/api/auth/sessions"), ctx);
const end = async (id: string) => (await import("@/app/api/auth/sessions/[sessionId]/route")).DELETE(new NextRequest(`https://example.com/api/auth/sessions/${id}`, { method: "DELETE" }), { params: Promise.resolve({ sessionId: id }) });
const issue = async (userId: string) => (await import("@/services/auth/session-lifecycle.service")).issueSession(db, { userId, ipAddress: null, userAgent: "UA" });

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] canonical session lifecycle", () => {
  beforeAll(seed);
  afterAll(async () => { await db.session.deleteMany({ where: { userId: { in: [U, V] } } }); });

  it("stores only a hash, accepts the raw cookie, rejects the stored hash used as a cookie, and rejects a revoked session on the next request", async () => {
    const s = await issue(U);
    const row = await db.session.findUniqueOrThrow({ where: { id: s.sessionId } });
    expect(row.token).toMatch(/^h1:[0-9a-f]{64}$/);
    expect(row.token).not.toContain(s.token);

    jar.token = s.token;
    const ok = await list();
    expect(ok.status).toBe(200);
    const body = await ok.json() as { sessions: { id: string; current: boolean }[] };
    expect(body.sessions.find((x) => x.id === s.sessionId)?.current).toBe(true);
    expect(JSON.stringify(body)).not.toContain(s.token);

    jar.token = row.token; // an attacker who read the table presents the stored value
    expect((await list()).status).toBe(401);

    jar.token = s.token;
    expect((await end(s.sessionId)).status).toBe(200);
    expect((await list()).status).toBe(401); // revoked credential rejected
    expect((await end(s.sessionId)).status).toBe(401); // and cannot be used to act again
  });

  it("keeps a pre-existing raw-token session valid during the transition", async () => {
    const raw = `legacy-${randomUUID()}`;
    await db.session.create({ data: { id: randomUUID(), userId: U, token: raw, expiresAt: new Date(Date.now() + 3_600_000) } });
    jar.token = raw;
    expect((await list()).status).toBe(200);
  });

  it("the owner-run backfill hashes a legacy row without invalidating its cookie, and is idempotent", async () => {
    const raw = `legacy-${randomUUID()}`;
    const id = randomUUID();
    await db.session.create({ data: { id, userId: U, token: raw, expiresAt: new Date(Date.now() + 3_600_000) } });
    const sql = (await import("node:fs")).readFileSync("scripts/backfill-session-token-hashes.sql", "utf8");
    for (let i = 0; i < 2; i++) await db.$executeRawUnsafe(sql);
    const row = await db.session.findUniqueOrThrow({ where: { id } });
    const { hashSessionToken } = await import("@/services/auth/session-token");
    expect(row.token).toBe(hashSessionToken(raw));
    jar.token = raw;
    expect((await list()).status).toBe(200);
  });

  it("cannot revoke another user's session; the target stays valid", async () => {
    const mine = await issue(U); const theirs = await issue(V);
    jar.token = mine.token;
    const res = await end(theirs.sessionId);
    expect((await res.json() as { revoked: boolean }).revoked).toBe(false);
    jar.token = theirs.token;
    expect((await list()).status).toBe(200);
  });

  it("rolls the revocation back when its audit write fails (never revoked-but-unaudited), and a retry succeeds", async () => {
    const s = await issue(U);
    const audit = await import("@/infra/audit");
    const spy = vi.spyOn(audit, "emitAuditEvent").mockRejectedValueOnce(new Error("audit down"));
    const svc = await import("@/services/auth/session-management.service");
    await expect(svc.revokeOwnSession(U, s.sessionId, WS)).rejects.toThrow("audit down");
    expect((await db.session.findUniqueOrThrow({ where: { id: s.sessionId } })).revokedAt).toBeNull();
    spy.mockRestore();
    expect(await svc.revokeOwnSession(U, s.sessionId, WS)).toEqual({ revoked: true });
    expect(await svc.revokeOwnSession(U, s.sessionId, WS)).toEqual({ revoked: false });
    expect(await db.auditEvent.count({ where: { eventName: "user.session_revoked", entityId: s.sessionId } })).toBe(1);
  });

  it("concurrent revokes of one session audit it exactly once", async () => {
    const s = await issue(U);
    const svc = await import("@/services/auth/session-management.service");
    const r = await Promise.all([1, 2, 3, 4].map(() => svc.revokeOwnSession(U, s.sessionId, WS)));
    expect(r.filter((x) => x.revoked)).toHaveLength(1);
    expect(await db.auditEvent.count({ where: { eventName: "user.session_revoked", entityId: s.sessionId } })).toBe(1);
  });

  it("enforces the active-session cap so the list is never truncated", async () => {
    const { MAX_ACTIVE_SESSIONS_PER_USER } = await import("@/services/auth/session-lifecycle.service");
    for (let i = 0; i < MAX_ACTIVE_SESSIONS_PER_USER + 3; i++) await issue(V);
    const active = await db.session.count({ where: { userId: V, revokedAt: null, expiresAt: { gt: new Date() } } });
    expect(active).toBe(MAX_ACTIVE_SESSIONS_PER_USER);
  });
});
