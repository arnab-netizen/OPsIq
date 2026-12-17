// @vitest-environment node
/** SCIM deprovisioning — real routes, real lifecycle service, real Postgres. */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createScimToken, revokeScimToken } from "@/services/workspace/scim.service";

const mkUser = (id: string, email: string) => db.user.create({ data: { id, email, name: "S", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
const mkSession = (userId: string) => db.session.create({ data: { id: randomUUID(), userId, token: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) } });
let WS = ""; let OTHER_WS = ""; let owner = ""; let member = ""; let outsider = ""; let TOKEN = "";
const req = (path: string, init: RequestInit & { token?: string | null } = {}) => new NextRequest(`https://example.com${path}`, { ...init, headers: { ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? TOKEN}` }), "content-type": "application/scim+json" } });
const users = () => import("@/app/api/scim/v2/Users/route");
const one = () => import("@/app/api/scim/v2/Users/[userId]/route");
const c = (userId: string) => ({ params: Promise.resolve({ userId }) });
const patch = (userId: string, active: boolean) => one().then((m) => m.PATCH(req(`/api/scim/v2/Users/${userId}`, { method: "PATCH", body: JSON.stringify({ schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "Replace", path: "active", value: active }] }) }), c(userId)));

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] SCIM deprovisioning", () => {
  beforeAll(async () => {
    [WS, OTHER_WS, owner, member, outsider] = Array.from({ length: 5 }, () => randomUUID());
    await db.rateLimitBucket.deleteMany({});
    for (const id of [WS, OTHER_WS]) await db.workspace.create({ data: { id, name: "S", slug: `sc-${id.slice(0, 8)}` } });
    for (const [id, tag] of [[owner, "o"], [member, "m"], [outsider, "x"]] as const) await mkUser(id, `sc-${tag}-${id}@test.local`);
    await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: WS, role: "owner" }, { userId: member, workspaceId: WS, role: "submitter" }, { userId: outsider, workspaceId: OTHER_WS, role: "owner" }] });
    TOKEN = (await createScimToken(WS, owner, { name: "okta" })).token;
  });
  beforeEach(async () => { await db.rateLimitBucket.deleteMany({}); });
  afterAll(async () => { await db.rateLimitBucket.deleteMany({}); });

  it("token: only owner/admin can create; stored hashed; missing, malformed, wrong and revoked tokens are all 401", async () => {
    await expect(createScimToken(WS, member, { name: "x" })).rejects.toThrow();
    expect(await db.scimToken.findFirstOrThrow({ where: { workspaceId: WS } })).toMatchObject({ createdById: owner });
    expect(JSON.stringify(await db.scimToken.findMany({ where: { workspaceId: WS } }))).not.toContain(TOKEN);
    const { GET } = await users();
    expect((await GET(req("/api/scim/v2/Users", { token: null }))).status).toBe(401);
    expect((await GET(req("/api/scim/v2/Users", { token: "scim_" + "0".repeat(48) }))).status).toBe(401);
    expect((await GET(req("/api/scim/v2/Users", { token: "garbage" }))).status).toBe(401);
    const t2 = await createScimToken(WS, owner, { name: "temp" });
    expect((await GET(req("/api/scim/v2/Users", { token: t2.token }))).status).toBe(200);
    expect(await revokeScimToken(WS, owner, t2.id)).toEqual({ revoked: true });
    expect((await GET(req("/api/scim/v2/Users", { token: t2.token }))).status).toBe(401);
    expect(await revokeScimToken(WS, owner, t2.id)).toEqual({ revoked: false });
  });

  it("lists only this workspace's members, supports the userName filter, and refuses POST (provisioning is by invitation)", async () => {
    const { GET, POST } = await users();
    const list = await (await GET(req("/api/scim/v2/Users"))).json() as { totalResults: number; Resources: Array<{ id: string; active: boolean }> };
    expect(list.Resources.map((r) => r.id).sort()).toEqual([owner, member].sort());
    expect(list.Resources.every((r) => r.active)).toBe(true);
    const m = await db.user.findUniqueOrThrow({ where: { id: member }, select: { email: true } });
    const f = await (await GET(req(`/api/scim/v2/Users?filter=${encodeURIComponent(`userName eq "${m.email}"`)}`))).json() as { totalResults: number };
    expect(f.totalResults).toBe(1);
    expect((await GET(req("/api/scim/v2/Users?filter=" + encodeURIComponent("userName co \"a\"")))).status).toBe(400);
    expect((await POST(req("/api/scim/v2/Users", { method: "POST", body: "{}" }))).status).toBe(501);
  });

  it("PATCH active=false suspends, revokes sessions atomically, audits, is idempotent; active=true reactivates; another workspace's user is 404", async () => {
    await mkSession(member);
    const r = await patch(member, false);
    expect(r.status).toBe(200);
    expect((await r.json() as { active: boolean }).active).toBe(false);
    expect(await db.session.count({ where: { userId: member, revokedAt: null } })).toBe(0);
    expect(await db.auditEvent.count({ where: { workspaceId: WS, eventName: "workspace.scim_user_deactivated" } })).toBe(1);
    expect((await patch(member, false)).status).toBe(200); // idempotent
    expect(await db.auditEvent.count({ where: { workspaceId: WS, eventName: "workspace.scim_user_deactivated" } })).toBe(1);
    expect((await (await patch(member, true)).json() as { active: boolean }).active).toBe(true);
    expect((await patch(outsider, false)).status).toBe(404);
    expect((await (await one()).GET(req(`/api/scim/v2/Users/${outsider}`), c(outsider))).status).toBe(404);
    expect((await (await one()).PATCH(req(`/api/scim/v2/Users/${member}`, { method: "PATCH", body: JSON.stringify({ Operations: [{ op: "replace", path: "userName", value: "x" }] }) }), c(member))).status).toBe(400);
  });

  it("DELETE offboards (never deletes), ends sessions, is idempotent, can't revive via PATCH; the last owner cannot be removed", async () => {
    await mkSession(member);
    const { DELETE } = await one();
    expect((await DELETE(req(`/api/scim/v2/Users/${member}`, { method: "DELETE" }), c(member))).status).toBe(204);
    expect(await db.session.count({ where: { userId: member, revokedAt: null } })).toBe(0);
    const m = await db.workspaceMembership.findFirstOrThrow({ where: { workspaceId: WS, userId: member } });
    expect(m.offboardedAt).not.toBeNull();
    expect(await db.user.count({ where: { id: member } })).toBe(1);
    expect((await DELETE(req(`/api/scim/v2/Users/${member}`, { method: "DELETE" }), c(member))).status).toBe(204);
    expect((await patch(member, true)).status).toBe(409);
    expect((await DELETE(req(`/api/scim/v2/Users/${owner}`, { method: "DELETE" }), c(owner))).status).toBe(409);
    expect((await patch(owner, false)).status).toBe(409);
  });

  it("a token whose creator is no longer an active owner/admin confers nothing", async () => {
    const t = await createScimToken(WS, owner, { name: "ephemeral-admin" });
    await db.workspaceMembership.updateMany({ where: { workspaceId: WS, userId: owner }, data: { role: "viewer" } });
    expect(((await (await users()).GET(req("/api/scim/v2/Users", { token: t.token })))).status).toBe(401);
    await db.workspaceMembership.updateMany({ where: { workspaceId: WS, userId: owner }, data: { role: "owner" } });
  });
});
