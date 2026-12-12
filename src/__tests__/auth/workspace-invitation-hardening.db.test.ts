/**
 * Invitation capacity and authority hardening — real services, real Postgres.
 * Concurrent issue to different addresses, lapsed invitations, re-invite abuse, inviter offboarding, suspension,
 * stale delegated authority on reactivation, concurrent redemption vs seat limit, fragment-only link.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { ROLES } from "@/domain/constants/roles";
import { hashToken } from "@/services/auth/email-ownership.service";
import { issueWorkspaceInvitation, redeemWorkspaceInvitation, MAX_ACTIVE_MEMBERS_PER_WORKSPACE } from "@/services/auth/workspace-invitation.service";

const sent: Array<{ to: string; text?: string }> = [];
vi.mock("@/lib/integrations/email-provider", async (orig) => ({
  ...(await orig<typeof import("@/lib/integrations/email-provider")>()),
  getEmailProvider: () => ({ send: async (m: { to: string; text?: string }) => { sent.push(m); return { accepted: true }; } }),
}));
const deps = { hashPassword: async (p: string) => `hashed:${p}`, ipAddress: null };
const tokenOf = (to: string) => /token=([0-9a-f]{64})/.exec(sent.filter((m) => m.to === to).at(-1)?.text ?? "")![1];
const PW = "a-long-enough-passphrase";
const consent = { acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true };

const mkUser = async (id: string, email = `u-${id}@test.local`) => db.user.create({ data: { id, email, name: "U", isActive: true, hashedPassword: "$2a$10$ownerownerownerownerownerownerownerownerownerownerow", updatedAt: new Date() } });
async function mkWorkspace(extraMembers = 0): Promise<{ ws: string; owner: string; members: string[] }> {
  const ws = randomUUID(); const owner = randomUUID();
  await mkUser(owner);
  await db.workspace.create({ data: { id: ws, name: `Hard ${ws.slice(0, 6)}`, slug: `hard-${ws.slice(0, 8)}` } });
  await db.workspaceMembership.create({ data: { userId: owner, workspaceId: ws, role: "owner", isActive: true } });
  const members: string[] = [];
  for (let i = 0; i < extraMembers; i++) { const u = randomUUID(); await mkUser(u); await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: "viewer", isActive: true } }); members.push(u); }
  return { ws, owner, members };
}
const addr = () => `inv-${randomUUID()}@test.local`;

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] invitation capacity and authority hardening", () => {
  beforeAll(() => { sent.length = 0; });

  it("concurrent invitations to different addresses cannot exceed the seat limit", async () => {
    const { ws, owner } = await mkWorkspace();
    const results = await Promise.allSettled(Array.from({ length: MAX_ACTIVE_MEMBERS_PER_WORKSPACE + 15 }, () => issueWorkspaceInvitation(ws, owner, { email: addr(), role: "viewer" })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(MAX_ACTIVE_MEMBERS_PER_WORKSPACE - 1);
    expect(await db.workspaceInvitation.count({ where: { workspaceId: ws, status: "PENDING" } })).toBe(MAX_ACTIVE_MEMBERS_PER_WORKSPACE - 1);
  });

  it("lapsed pending invitations do not hold capacity", async () => {
    const { ws, owner } = await mkWorkspace();
    for (let i = 0; i < MAX_ACTIVE_MEMBERS_PER_WORKSPACE; i++) {
      await db.workspaceInvitation.create({ data: { id: randomUUID(), workspaceId: ws, email: addr(), role: "viewer", invitedById: owner, tokenHash: hashToken(randomUUID()), status: "PENDING", expiresAt: new Date(Date.now() - 1000), sendCount: 1, lastSentAt: new Date(Date.now() - 86_400_000 * 9), createdAt: new Date(Date.now() - 86_400_000 * 8) } });
    }
    await expect(issueWorkspaceInvitation(ws, owner, { email: addr(), role: "viewer" })).resolves.toMatchObject({ invitation: { status: "PENDING" } });
  });

  it("bounds re-invitation of one address: cooldown, then a rolling daily ceiling", async () => {
    const { ws, owner } = await mkWorkspace();
    const email = addr();
    await issueWorkspaceInvitation(ws, owner, { email, role: "viewer" });
    await expect(issueWorkspaceInvitation(ws, owner, { email, role: "viewer" })).rejects.toThrow(/wait a minute/);
    await db.workspaceInvitation.updateMany({ where: { workspaceId: ws, email }, data: { status: "REVOKED", lastSentAt: new Date(Date.now() - 3_600_000) } });
    for (let i = 0; i < 4; i++) await db.workspaceInvitation.create({ data: { id: randomUUID(), workspaceId: ws, email, role: "viewer", invitedById: owner, tokenHash: hashToken(randomUUID()), status: "REVOKED", expiresAt: new Date(Date.now() + 1000), sendCount: 1 } });
    await expect(issueWorkspaceInvitation(ws, owner, { email, role: "viewer" })).rejects.toThrow(/too many times today/);
  });

  it("an invitation dies with its issuer's authority (offboarded or demoted inviter)", async () => {
    for (const change of [{ isActive: false }, { role: "viewer" }]) {
      const { ws, owner } = await mkWorkspace();
      const email = addr(); sent.length = 0;
      await issueWorkspaceInvitation(ws, owner, { email, role: "submitter" });
      const token = tokenOf(email);
      await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: owner }, data: change });
      await expect(redeemWorkspaceInvitation({ token, password: PW, ...consent }, deps)).rejects.toThrow();
      expect(await db.user.findUnique({ where: { email } })).toBeNull();
      expect((await db.workspaceInvitation.findFirst({ where: { workspaceId: ws, email } }))?.status).toBe("PENDING");
    }
  });

  it("a suspended former member is not un-suspended by an invitation", async () => {
    const { ws, owner } = await mkWorkspace();
    const u = randomUUID(); const email = addr(); await mkUser(u, email);
    await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: "approver", isActive: false, suspendedAt: new Date() } });
    sent.length = 0;
    await issueWorkspaceInvitation(ws, owner, { email, role: "viewer" });
    await expect(redeemWorkspaceInvitation({ token: tokenOf(email) }, deps)).rejects.toThrow();
    expect((await db.workspaceMembership.findFirstOrThrow({ where: { workspaceId: ws, userId: u } })).isActive).toBe(false);
  });

  it("reactivating a former member clears stale delegated authority and workspace role assignments", async () => {
    const { ws, owner } = await mkWorkspace();
    const u = randomUUID(); const email = addr(); await mkUser(u, email);
    const mgr = randomUUID(); await mkUser(mgr);
    await db.workspaceMembership.create({ data: { userId: u, workspaceId: ws, role: "approver", isActive: false, offboardedAt: new Date(), designation: "Finance lead", managerId: mgr, allowedTaskTypes: ["PAYMENTS"], authorityLimits: { approvalLimit: 100000 } } });
    await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: ws, isActive: true } });
    sent.length = 0;
    await issueWorkspaceInvitation(ws, owner, { email, role: "viewer" });
    await redeemWorkspaceInvitation({ token: tokenOf(email) }, deps);
    const m = await db.workspaceMembership.findFirstOrThrow({ where: { workspaceId: ws, userId: u } });
    expect(m).toMatchObject({ isActive: true, role: "viewer", designation: null, managerId: null, allowedTaskTypes: [], authorityLimits: null, suspendedAt: null });
    expect(await db.userRoleAssignment.count({ where: { userId: u, scopeId: ws, isActive: true } })).toBe(0);
  });

  it("concurrent redemptions cannot overshoot the seat limit, and each token works once", async () => {
    const { ws, owner } = await mkWorkspace(MAX_ACTIVE_MEMBERS_PER_WORKSPACE - 3);
    const emails = [addr(), addr(), addr(), addr(), addr()];
    for (const e of emails) await db.user.create({ data: { id: randomUUID(), email: e, name: "E", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    sent.length = 0;
    // Issue is seat-limited too; raise nothing — insert directly to model invitations issued when seats were free.
    for (const e of emails) {
      await db.workspaceInvitation.create({ data: { id: randomUUID(), workspaceId: ws, email: e, role: "viewer", invitedById: owner, tokenHash: hashToken(e), status: "PENDING", expiresAt: new Date(Date.now() + 3_600_000), sendCount: 1, lastSentAt: new Date() } });
    }
    const r = await Promise.allSettled(emails.map((e) => redeemWorkspaceInvitation({ token: e }, deps)));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(2);
    expect(await db.workspaceMembership.count({ where: { workspaceId: ws, isActive: true } })).toBe(MAX_ACTIVE_MEMBERS_PER_WORKSPACE);
  });

  it("emails a link whose credential is in the URL fragment, not the query string", async () => {
    const { ws, owner } = await mkWorkspace();
    const email = addr(); sent.length = 0;
    await issueWorkspaceInvitation(ws, owner, { email, role: "viewer" });
    expect(sent[0].text).toMatch(/\/accept-invite#token=[0-9a-f]{64}/);
    expect(sent[0].text).not.toMatch(/\?token=/);
  });
});
