/**
 * Team invitation lifecycle — REAL routes (canonical enforcement), REAL services, REAL Postgres.
 * Only the session/policy fact, the email provider transport and the cookie jar are supplied.
 * Proves: pending invite is not a membership; single-use, hashed, rotating token; uniform refusals; concurrency;
 * least-privilege roles; authorisation (non-owner/admin refused); tenant isolation; existing-account join without credential change; audit.
 * Requires TEST_WITH_DB=true and a migrated PostgreSQL; self-skips otherwise.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { ROLES } from "@/domain/constants/roles";
import { hashToken } from "@/services/auth/email-ownership.service";

const caller = { actor: "", ws: "", workspaceRole: "owner" as string };
const policyFor = () => ({ userId: caller.actor, roles: [{ role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: caller.ws }], engagementMemberships: [], workspaceRole: caller.workspaceRole });
const sessionFor = () => ({ user: { id: caller.actor, email: "t@example.com", name: "T", isActive: true }, sessionId: "s", expiresAt: new Date(Date.now() + 86_400_000) });
vi.mock("@/services/auth", async (orig) => ({
  ...(await orig<typeof import("@/services/auth")>()),
  getSessionFact: vi.fn(async () => ({ valid: true, session: sessionFor(), invalidReason: undefined })),
  getSession: vi.fn(async () => sessionFor()),
  getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: policyFor(), invalidReason: undefined })),
  getPolicyContext: vi.fn(async () => policyFor()),
}));
const sent: Array<{ to: string; html: string; text?: string }> = [];
vi.mock("@/lib/integrations/email-provider", async (orig) => ({
  ...(await orig<typeof import("@/lib/integrations/email-provider")>()),
  getEmailProvider: () => ({ send: async (m: { to: string; html: string; text?: string }) => { sent.push(m); return { accepted: true }; } }),
}));
const cookieSet = vi.fn();
vi.mock("next/headers", async (orig) => ({ ...(await orig<typeof import("next/headers")>()), cookies: async () => ({ set: cookieSet, get: () => undefined }) }));

const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const tokenFromMail = (m: { text?: string }) => /token=([0-9a-f]{64})/.exec(m.text ?? "")![1];
const asCaller = (actor: string, ws: string, workspaceRole = "owner") => Object.assign(caller, { actor, ws, workspaceRole });

let ws = ""; let owner = ""; let ws2 = ""; let owner2 = "";
async function seedWorkspace(): Promise<{ ws: string; owner: string }> {
  const w = randomUUID(); const u = randomUUID();
  await db.user.create({ data: { id: u, email: `owner-${u}@test.local`, name: "Owner", isActive: true, hashedPassword: "$2a$10$ownerownerownerownerownerownerownerownerownerownerow", updatedAt: new Date() } });
  await db.workspace.create({ data: { id: w, name: `Invite WS ${w.slice(0, 6)}`, slug: `inv-${w.slice(0, 8)}` } });
  await db.workspaceMembership.create({ data: { userId: u, workspaceId: w, role: "owner", isActive: true } });
  await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: w, isActive: true } });
  return { ws: w, owner: u };
}
const clearBuckets = () => db.rateLimitBucket.deleteMany({ where: { OR: [{ key: { startsWith: "invite-redeem:" } }, { key: { startsWith: "workspace-invite:" } }] } });
beforeAll(async () => {
  if (!SHOULD_RUN_DB_TESTS) return;
  await clearBuckets(); // shared per-IP buckets persist across runs on the same database
  ({ ws, owner } = await seedWorkspace());
  ({ ws: ws2, owner: owner2 } = await seedWorkspace());
});

// Leave no workspaces behind (other suites count workspaces for the beta cap); all fixture users have passwords so they never count as password-setup limbo.
afterAll(async () => {
  if (!SHOULD_RUN_DB_TESTS) return;
  await clearBuckets();
  const ids = [ws, ws2].filter(Boolean);
  // Users are deliberately kept: they authored audit events (audit rows are never deleted or modified, and actor_id is an FK).
  await db.workspace.deleteMany({ where: { id: { in: ids } } }); // cascades memberships and invitations
});

const issue = async (email: string, role = "submitter") => {
  const { POST } = await import("@/app/api/onboarding/invite/route");
  return POST(new NextRequest("https://example.com/api/onboarding/invite", json({ email, role })), { params: Promise.resolve({}) });
};
const accept = async (body: unknown) => {
  const { POST } = await import("@/app/api/auth/accept-invite/route");
  return POST(new NextRequest("https://example.com/api/auth/accept-invite", json(body)));
};
const resend = async (id: string) => (await import("@/app/api/onboarding/invitations/[invitationId]/resend/route")).POST(new NextRequest(`https://example.com/x/${id}/resend`, { method: "POST" }), { params: Promise.resolve({ invitationId: id }) });
const revoke = async (id: string) => (await import("@/app/api/onboarding/invitations/[invitationId]/route")).DELETE(new NextRequest(`https://example.com/x/${id}`, { method: "DELETE" }), { params: Promise.resolve({ invitationId: id }) });
const events = (name: string, w = ws) => db.auditEvent.count({ where: { workspaceId: w, eventName: name } });

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] team invitation lifecycle through the real routes", () => {
  it("issues a pending invitation that is NOT a membership, emails a hashed single-use token, and redeems exactly once", async () => {
    asCaller(owner, ws);
    const email = `new-${randomUUID()}@Test.Local`;
    sent.length = 0;
    const res = await issue(email, "submitter");
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.emailOutcome).toBe("SENT");
    expect(body.invitation).toMatchObject({ role: "submitter", status: "PENDING", email: email.toLowerCase() });
    expect(JSON.stringify(body)).not.toMatch(/token/i);
    // Pending invitation: no user, no membership.
    expect(await db.user.findUnique({ where: { email: email.toLowerCase() } })).toBeNull();
    const raw = tokenFromMail(sent[0]);
    const row = await db.workspaceInvitation.findUnique({ where: { id: body.invitation.id } });
    expect(row?.tokenHash).toBe(hashToken(raw));
    expect(JSON.stringify(row)).not.toContain(raw);

    // New person without password/consents: refused, token NOT consumed.
    const noPw = await accept({ token: raw });
    expect(noPw.status).toBe(400);
    expect((await noPw.json()).code).toBe("CONSENT_REQUIRED");
    expect((await db.workspaceInvitation.findUnique({ where: { id: body.invitation.id } }))?.status).toBe("PENDING");

    const ok = await accept({ token: raw, password: "a-long-enough-pw", acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true, name: "New Person" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ status: "joined", needsLogin: false });
    expect(cookieSet).toHaveBeenCalled();
    const user = await db.user.findUnique({ where: { email: email.toLowerCase() } });
    expect(user).toMatchObject({ isActive: true, requiresEmailVerification: false });
    expect(user?.hashedPassword).toMatch(/^\$2[aby]\$/);
    expect(await db.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId: ws, userId: user!.id } } })).toMatchObject({ role: "submitter", isActive: true, invitationStatus: "ACCEPTED" });
    expect(await db.session.count({ where: { userId: user!.id } })).toBe(1);

    // Replay of the same link: the single uniform refusal.
    const replay = await accept({ token: raw, password: "a-long-enough-pw", acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true });
    expect(replay.status).toBe(400);
    expect((await replay.json()).error).toMatch(/invalid or has expired/);
    expect((await accept({ token: "f".repeat(64) })).status).toBe(400);
    expect(await events("workspace.invitation_issued")).toBeGreaterThanOrEqual(1);
    expect(await events("workspace.invitation_accepted")).toBeGreaterThanOrEqual(1);
  });

  it("two simultaneous redemptions of one link: exactly one wins", async () => {
    asCaller(owner, ws);
    const email = `race-${randomUUID()}@test.local`;
    sent.length = 0;
    await issue(email, "viewer");
    const raw = tokenFromMail(sent[0]);
    const body = { token: raw, password: "a-long-enough-pw", acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true };
    const rs = await Promise.all([accept(body), accept(body)]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await db.workspaceMembership.count({ where: { workspaceId: ws, user: { email } } })).toBe(1);
  });

  it("resend rotates the token (old link dies), is rate-bounded, and revoke kills the link; both are tenant-isolated", async () => {
    asCaller(owner, ws);
    const email = `rot-${randomUUID()}@test.local`;
    sent.length = 0;
    const inv = (await (await issue(email, "approver")).json()).invitation;
    const first = tokenFromMail(sent[0]);
    // Cooldown: immediate resend refused.
    expect((await resend(inv.id)).status).toBe(429);
    await db.workspaceInvitation.update({ where: { id: inv.id }, data: { lastSentAt: new Date(Date.now() - 120_000) } });
    const r2 = await resend(inv.id);
    expect(r2.status).toBe(200);
    const second = tokenFromMail(sent[1]);
    expect(second).not.toBe(first);
    expect((await accept({ token: first, password: "a-long-enough-pw", acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true })).status).toBe(400);
    // Another workspace cannot see, resend or revoke it.
    asCaller(owner2, ws2);
    expect((await resend(inv.id)).status).toBe(404);
    expect((await revoke(inv.id)).status).toBe(404);
    asCaller(owner, ws);
    expect((await revoke(inv.id)).status).toBe(200);
    expect((await revoke(inv.id)).status).toBe(200); // idempotent
    expect((await accept({ token: second, password: "a-long-enough-pw", acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true })).status).toBe(400);
    expect(await db.user.findUnique({ where: { email } })).toBeNull();
    expect(await events("workspace.invitation_revoked")).toBeGreaterThanOrEqual(1);
  });

  it("re-inviting the same address supersedes the earlier invitation (one live invitation per address)", async () => {
    asCaller(owner, ws);
    const email = `dup-${randomUUID()}@test.local`;
    sent.length = 0;
    await issue(email, "viewer");
    expect((await issue(email, "submitter")).status).toBe(429); // cooldown: an immediate re-invite is refused
    await db.workspaceInvitation.updateMany({ where: { workspaceId: ws, email }, data: { lastSentAt: new Date(Date.now() - 120_000) } });
    await issue(email, "submitter");
    expect(await db.workspaceInvitation.count({ where: { workspaceId: ws, email, status: "PENDING" } })).toBe(1);
    expect((await accept({ token: tokenFromMail(sent[0]), password: "a-long-enough-pw", acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true })).status).toBe(400);
    expect((await accept({ token: tokenFromMail(sent[1]), password: "a-long-enough-pw", acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true })).status).toBe(200);
  });

  it("an existing OpsIQ account is added without any credential change and must sign in", async () => {
    asCaller(owner, ws);
    const email = `exist-${randomUUID()}@test.local`;
    const uid = randomUUID();
    await db.user.create({ data: { id: uid, email, hashedPassword: "$2a$10$existingexistingexistingexistingexistingexistingexistin", isActive: true, updatedAt: new Date() } });
    sent.length = 0;
    await issue(email, "viewer");
    const r = await accept({ token: tokenFromMail(sent[0]) });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ status: "joined", needsLogin: true });
    expect((await db.user.findUnique({ where: { id: uid } }))?.hashedPassword).toBe("$2a$10$existingexistingexistingexistingexistingexistingexistin");
    expect(await db.session.count({ where: { userId: uid } })).toBe(0);
    // Inviting an active member is a conflict.
    expect((await issue(email, "viewer")).status).toBe(409);
  });

  it("refuses privilege escalation, bad input, non-authorised inviters and expired links", async () => {
    asCaller(owner, ws);
    expect((await issue(`a-${randomUUID()}@test.local`, "admin")).status).toBe(400);
    expect((await issue(`b-${randomUUID()}@test.local`, "owner")).status).toBe(400);
    expect((await issue("not-an-email", "viewer")).status).toBe(400);
    // A plain submitter member cannot invite.
    const sub = randomUUID(); // cleaned up via workspace membership lookup in afterAll
    await db.user.create({ data: { id: sub, email: `sub-${sub}@test.local`, isActive: true, hashedPassword: "$2a$10$ownerownerownerownerownerownerownerownerownerownerow", updatedAt: new Date() } });
    await db.workspaceMembership.create({ data: { userId: sub, workspaceId: ws, role: "submitter", isActive: true } });
    asCaller(sub, ws, "member");
    expect([401, 403]).toContain((await issue(`c-${randomUUID()}@test.local`, "viewer")).status);
    // Expired link.
    asCaller(owner, ws);
    const email = `exp-${randomUUID()}@test.local`;
    sent.length = 0;
    const inv = (await (await issue(email, "viewer")).json()).invitation;
    await db.workspaceInvitation.update({ where: { id: inv.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await accept({ token: tokenFromMail(sent[0]), password: "a-long-enough-pw", acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true })).status).toBe(400);
    expect(await db.user.findUnique({ where: { email } })).toBeNull();
  });
});
