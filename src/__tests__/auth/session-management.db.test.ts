/** Self-service session management — real service, real Postgres. Own-user scope, token never exposed, idempotent revoke, audit. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { listOwnActiveSessions, revokeOwnSession } from "@/services/auth/session-management.service";

const d = SHOULD_RUN_DB_TESTS ? describe : describe.skip;
const A = randomUUID(); const B = randomUUID(); const WS = randomUUID();
const sess = { cur: randomUUID(), other: randomUUID(), expired: randomUUID(), revoked: randomUUID(), bs: randomUUID() };
const mkUser = (id: string) => db.user.create({ data: { id, email: `sm-${id}@test.local`, name: "S", isActive: true, hashedPassword: "$2a$10$ownerownerownerownerownerownerownerownerownerownerow", updatedAt: new Date() } });
const mkSession = (id: string, userId: string, extra: { expiresAt?: Date; revokedAt?: Date } = {}) =>
  db.session.create({ data: { id, userId, token: `tok-${id}`, expiresAt: extra.expiresAt ?? new Date(Date.now() + 3_600_000), revokedAt: extra.revokedAt ?? null, userAgent: "UA", ipAddress: "203.0.113.5" } });

d("session management", () => {
  beforeAll(async () => {
    await mkUser(A); await mkUser(B);
    await db.workspace.create({ data: { id: WS, name: "SM WS", slug: `sm-${WS.slice(0, 8)}` } });
    await mkSession(sess.cur, A); await mkSession(sess.other, A);
    await mkSession(sess.expired, A, { expiresAt: new Date(Date.now() - 1000) });
    await mkSession(sess.revoked, A, { revokedAt: new Date() });
    await mkSession(sess.bs, B);
  });
  afterAll(async () => { await db.session.deleteMany({ where: { userId: { in: [A, B] } } }); await db.workspace.deleteMany({ where: { id: WS } }); });

  it("lists only the caller's active sessions, flags the current one, and never exposes tokens", async () => {
    const list = await listOwnActiveSessions(A, sess.cur);
    expect(list.map((s) => s.id).sort()).toEqual([sess.cur, sess.other].sort());
    expect(list.find((s) => s.id === sess.cur)?.current).toBe(true);
    expect(JSON.stringify(list)).not.toContain("tok-");
  });

  it("revokes own session once (idempotent), audits it, and cannot touch another user's session", async () => {
    expect(await revokeOwnSession(A, sess.other, WS)).toEqual({ revoked: true });
    expect(await revokeOwnSession(A, sess.other, WS)).toEqual({ revoked: false });
    expect((await listOwnActiveSessions(A, sess.cur)).map((s) => s.id)).toEqual([sess.cur]);
    expect(await revokeOwnSession(A, sess.bs, WS)).toEqual({ revoked: false });
    expect((await db.session.findUnique({ where: { id: sess.bs } }))?.revokedAt).toBeNull();
    const ev = await db.auditEvent.count({ where: { eventName: "user.session_revoked", entityId: sess.other } });
    expect(ev).toBe(1);
  });
});
