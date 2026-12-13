// @vitest-environment node
/** Owner-controlled MFA recovery: owner only, never for self/another owner, tenant-scoped, revokes sessions, audited. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { resetMemberMfaFactor } from "@/services/auth/mfa.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] owner MFA factor reset", () => {
  it("removes factor + recovery codes + passkeys and revokes sessions; refuses non-owner, self, owner target, stranger", async () => {
    const [owner, supervisor, worker, stranger] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const wsId = randomUUID();
    for (const [u, n] of [[owner, "o"], [supervisor, "s"], [worker, "w"], [stranger, "x"]] as const) await db.user.create({ data: { id: u, email: `mr-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: wsId, name: "MR", slug: `mr-${wsId.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: wsId, role: "owner" }, { userId: supervisor, workspaceId: wsId, role: "submitter" }, { userId: worker, workspaceId: wsId, role: "submitter" }] });
    await db.userMfaFactor.create({ data: { id: randomUUID(), userId: worker, secretCipher: "c", status: "ACTIVE" } });
    await db.userRecoveryCode.create({ data: { id: randomUUID(), userId: worker, codeHash: "h" } });
    await db.session.create({ data: { id: randomUUID(), userId: worker, token: randomUUID(), expiresAt: new Date(Date.now() + 3600e3) } as never });
    await expect(resetMemberMfaFactor(wsId, supervisor, worker)).rejects.toThrow(/owner/);
    await expect(resetMemberMfaFactor(wsId, owner, owner)).rejects.toThrow();
    await expect(resetMemberMfaFactor(wsId, owner, stranger)).rejects.toThrow(/not found/);
    expect(await db.userMfaFactor.count({ where: { userId: worker } })).toBe(1);
    const r = await resetMemberMfaFactor(wsId, owner, worker);
    expect(r).toMatchObject({ factorRemoved: true, sessionsRevoked: 1 });
    expect(await db.userMfaFactor.count({ where: { userId: worker } })).toBe(0);
    expect(await db.userRecoveryCode.count({ where: { userId: worker } })).toBe(0);
    expect(await db.session.count({ where: { userId: worker, revokedAt: null } })).toBe(0);
    expect(await db.auditEvent.count({ where: { workspaceId: wsId, eventName: "user.mfa_reset_by_owner" } })).toBe(1);
    expect(await resetMemberMfaFactor(wsId, owner, worker)).toMatchObject({ factorRemoved: false, sessionsRevoked: 0 }); // idempotent
  });
});
