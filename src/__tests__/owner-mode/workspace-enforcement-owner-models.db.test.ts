// @vitest-environment node
/** OwnerDailyBriefPreference and OwnerReadToken are workspace-owned: the real enforcement extension guards them and their governed consumers still work. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { WORKSPACE_OWNED_MODELS } from "@/lib/prisma-workspace-enforcement";
import { seedTenant } from "@/__tests__/owner-outcome/outcome-db-fixtures";
import { createOwnerReadToken, listOwnerReadTokens, revokeOwnerReadToken, authenticateOwnerReadToken } from "@/services/owner-mode/owner-read-token.service";
import { setDailyBriefPreference, getDailyBriefPreference } from "@/services/owner-mode/owner-daily-brief.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] workspace enforcement covers the proactive-assistance and read-token models", () => {
  it("both models are registered", () => {
    expect(WORKSPACE_OWNED_MODELS.has("OwnerDailyBriefPreference")).toBe(true);
    expect(WORKSPACE_OWNED_MODELS.has("OwnerReadToken")).toBe(true);
  });

  it("the extension refuses unscoped creates and all-tenant bulk mutations on both models", async () => {
    const a = await seedTenant();
    await expect(db.ownerDailyBriefPreference.create({ data: { userId: a.actor, enabled: true } as never })).rejects.toThrow(/WORKSPACE ISOLATION VIOLATION/);
    await expect(db.ownerDailyBriefPreference.createMany({ data: [{ userId: a.actor, enabled: true }] as never })).rejects.toThrow(/WORKSPACE ISOLATION VIOLATION/);
    await expect(db.ownerDailyBriefPreference.updateMany({ where: {}, data: { enabled: false } })).rejects.toThrow(/WORKSPACE ISOLATION VIOLATION/);
    await expect(db.ownerDailyBriefPreference.deleteMany({ where: {} })).rejects.toThrow(/WORKSPACE ISOLATION VIOLATION/);
    const tok = { id: randomUUID(), name: "n", scopes: ["priorities"], tokenHash: randomUUID(), createdById: a.actor, expiresAt: new Date(Date.now() + 86_400_000) };
    await expect(db.ownerReadToken.create({ data: tok as never })).rejects.toThrow(/WORKSPACE ISOLATION VIOLATION/);
    await expect(db.ownerReadToken.updateMany({ where: {}, data: { revokedAt: new Date() } })).rejects.toThrow(/WORKSPACE ISOLATION VIOLATION/);
    await expect(db.ownerReadToken.deleteMany({ where: {} })).rejects.toThrow(/WORKSPACE ISOLATION VIOLATION/);
  });

  it("governed consumers still work and stay tenant-scoped", async () => {
    const seedWs = async () => {
      const t = await seedTenant();
      await db.workspace.create({ data: { id: t.ws, name: "WE", slug: `we-${t.ws.slice(0, 8)}` } });
      await db.workspaceMembership.create({ data: { workspaceId: t.ws, userId: t.actor, role: "owner", isActive: true } as never });
      return t;
    };
    const a = await seedWs(); const b = await seedWs();
    // daily-brief preference: opt in / out per workspace+user
    expect(await setDailyBriefPreference({ workspaceId: a.ws, userId: a.actor, enabled: true })).toMatchObject({ enabled: true, changed: true });
    expect(await getDailyBriefPreference(a.ws, a.actor)).toEqual({ enabled: true });
    expect(await getDailyBriefPreference(b.ws, a.actor)).toEqual({ enabled: false }); // another workspace sees nothing
    expect(await setDailyBriefPreference({ workspaceId: a.ws, userId: a.actor, enabled: false })).toMatchObject({ enabled: false, changed: true });
    // read tokens: issue, list, authenticate (resolves its own workspace from the hash), revoke only in its own workspace
    const issued = await createOwnerReadToken(a.ws, a.actor, { name: "agent", scopes: ["priorities"], expiresInDays: 7 });
    const raw = (issued as unknown as { token: string }).token;
    expect((await listOwnerReadTokens(a.ws, a.actor)).map((t: { id: string }) => t.id)).toContain(issued.id);
    expect((await listOwnerReadTokens(b.ws, b.actor)).map((t: { id: string }) => t.id)).not.toContain(issued.id);
    expect(await authenticateOwnerReadToken(`Bearer ${raw}`)).toMatchObject({ workspaceId: a.ws, tokenId: issued.id });
    expect(await revokeOwnerReadToken(b.ws, b.actor, issued.id)).toEqual({ revoked: false }); // cross-workspace revoke changes nothing
    await expect(authenticateOwnerReadToken(`Bearer ${raw}`)).resolves.toMatchObject({ workspaceId: a.ws });
    expect(await revokeOwnerReadToken(a.ws, a.actor, issued.id)).toEqual({ revoked: true });
    await expect(authenticateOwnerReadToken(`Bearer ${raw}`)).rejects.toThrow();
  });
});
