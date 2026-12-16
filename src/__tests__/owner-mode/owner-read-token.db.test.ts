/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows and seeded payloads are untyped */
/**
 * Agent read tokens (G13) on real Postgres: read-only, scoped, workspace-bound, expiring, revocable, audited; the token
 * stops working when its creator loses owner/admin; a foreign businessId is indistinguishable from a missing one.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/owner-read-token.db.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { teardownOwnerBusiness } from "../test-helpers/owner-business-teardown";
import { createBusiness } from "@/services/founder-recovery/business.service";
import {
  createOwnerReadToken, listOwnerReadTokens, revokeOwnerReadToken, authenticateOwnerReadToken, readAgentResource,
  MAX_OWNER_READ_TOKENS_PER_WORKSPACE,
} from "@/services/owner-mode/owner-read-token.service";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";

const owner = randomUUID();
const member = randomUUID();
beforeAll(async () => {
  for (const id of [owner, member]) await db.user.upsert({ where: { id }, update: {}, create: { id, email: `ort-${id}@example.com`, name: "ORT QA", isActive: true, updatedAt: new Date() } });
});
const bearer = (t: string) => `Bearer ${t}`;
async function seed() {
  const ws = randomUUID();
  await db.workspace.create({ data: { id: ws, name: "ORT WS", slug: `ort-${ws.substring(0, 8)}` } });
  await db.workspaceMembership.create({ data: { workspaceId: ws, userId: owner, role: "owner", isActive: true } as any });
  await db.workspaceMembership.create({ data: { workspaceId: ws, userId: member, role: "member", isActive: true } as any });
  return ws;
}
async function cleanup(ws: string, businessIds: string[] = []) {
  await db.alert.deleteMany({ where: { workspaceId: ws } });
  await db.ownerReadToken.deleteMany({ where: { workspaceId: ws } });
  await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
  for (const b of businessIds) await teardownOwnerBusiness(b);
  await db.workspace.delete({ where: { id: ws } }).catch(() => undefined);
}

describe("[db] owner read tokens (agent read-only access)", () => {
  it("only an owner/admin can mint; the token is shown once, stored hashed, with mandatory bounded expiry", async () => {
    const ws = await seed();
    await expect(createOwnerReadToken(ws, member, { name: "a", scopes: ["alerts"] })).rejects.toBeTruthy();
    await expect(createOwnerReadToken(ws, owner, { name: "a", scopes: ["alerts"], expiresInDays: 400 })).rejects.toBeTruthy();
    await expect(createOwnerReadToken(ws, owner, { name: "a", scopes: ["write_everything"] })).rejects.toBeTruthy();
    await expect(createOwnerReadToken(ws, owner, { name: "a", scopes: [] })).rejects.toBeTruthy();
    const t = await createOwnerReadToken(ws, owner, { name: "agent", scopes: ["alerts"] });
    expect(t.token).toMatch(/^orp_[0-9a-f]{48}$/);
    const row = await db.ownerReadToken.findUnique({ where: { id: t.id } });
    expect(row!.tokenHash).not.toContain(t.token);
    expect(row!.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(JSON.stringify(await listOwnerReadTokens(ws, owner))).not.toContain(t.token);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: AUDIT_EVENTS.OWNER_READ_TOKEN_CREATED } })).toBe(1);
    await cleanup(ws);
  });

  it("caps active tokens per workspace", async () => {
    const ws = await seed();
    for (let i = 0; i < MAX_OWNER_READ_TOKENS_PER_WORKSPACE; i++) await createOwnerReadToken(ws, owner, { name: `t${i}`, scopes: ["alerts"] });
    await expect(createOwnerReadToken(ws, owner, { name: "over", scopes: ["alerts"] })).rejects.toBeTruthy();
    await cleanup(ws);
  });

  it("authenticates a live token; refuses malformed, unknown, revoked, expired and orphaned ones identically", async () => {
    const ws = await seed();
    const t = await createOwnerReadToken(ws, owner, { name: "agent", scopes: ["alerts"] });
    expect(await authenticateOwnerReadToken(bearer(t.token))).toMatchObject({ workspaceId: ws, actorId: owner, scopes: ["alerts"] });
    for (const bad of [null, "", "Bearer nope", bearer("orp_" + "0".repeat(48)), t.token]) await expect(authenticateOwnerReadToken(bad as any)).rejects.toThrow("Invalid credentials.");
    // expired
    await expect(authenticateOwnerReadToken(bearer(t.token), new Date(Date.now() + 31 * 86_400_000))).rejects.toThrow("Invalid credentials.");
    // orphaned: creator loses owner role
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: owner }, data: { isActive: false } });
    await expect(authenticateOwnerReadToken(bearer(t.token))).rejects.toThrow("Invalid credentials.");
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: owner }, data: { isActive: true } });
    // revoked (idempotent)
    expect(await revokeOwnerReadToken(ws, owner, t.id)).toEqual({ revoked: true });
    expect(await revokeOwnerReadToken(ws, owner, t.id)).toEqual({ revoked: false });
    await expect(authenticateOwnerReadToken(bearer(t.token))).rejects.toThrow("Invalid credentials.");
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: AUDIT_EVENTS.OWNER_READ_TOKEN_REVOKED } })).toBe(1);
    await cleanup(ws);
  });

  it("serves only allowlisted, in-scope resources, is workspace-bound, and audits each read", async () => {
    const wsA = await seed();
    const wsB = await seed();
    const bizB = await createBusiness({ name: "ORT B", businessType: "generic_local_service", currency: "INR", b2cSupported: true, b2bSupported: false }, owner, wsB);
    const bizA = await createBusiness({ name: "ORT A", businessType: "generic_local_service", currency: "INR", b2cSupported: true, b2bSupported: false }, owner, wsA);
    const t = await createOwnerReadToken(wsA, owner, { name: "agent", scopes: ["alerts", "priorities"] });
    const p = await authenticateOwnerReadToken(bearer(t.token));
    const alerts = (await readAgentResource(p, "alerts", {})) as { alerts: unknown[] };
    expect(Array.isArray(alerts.alerts)).toBe(true);
    const prio = (await readAgentResource(p, "priorities", { businessId: bizA.id as string })) as { workspaceId: string };
    expect(prio.workspaceId).toBe(wsA);
    // another tenant's business id is indistinguishable from a missing one
    await expect(readAgentResource(p, "priorities", { businessId: bizB.id as string })).rejects.toThrow();
    await expect(readAgentResource(p, "priorities", { businessId: "not-a-uuid" })).rejects.toThrow();
    // not allowlisted at all
    await expect(readAgentResource(p, "approvals", {})).rejects.toThrow();
    expect(await db.auditEvent.count({ where: { workspaceId: wsA, eventName: AUDIT_EVENTS.OWNER_READ_TOKEN_READ } })).toBe(2);
    // a token scoped to alerts only cannot read priorities
    const narrow = await createOwnerReadToken(wsA, owner, { name: "narrow", scopes: ["alerts"] });
    const np = await authenticateOwnerReadToken(bearer(narrow.token));
    await expect(readAgentResource(np, "priorities", { businessId: bizA.id as string })).rejects.toThrow("not scoped");
    await cleanup(wsA, [bizA.id as string]);
    await cleanup(wsB, [bizB.id as string]);
  });
});
