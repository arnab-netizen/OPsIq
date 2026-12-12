/**
 * Team invitation lifecycle: issue -> email -> redeem (single use) -> membership active; plus resend (token rotation) and revoke.
 *
 * Invariants:
 *  - A pending invitation is not a membership and creates no user. Membership exists only after redemption of the emailed token.
 *  - Only sha256(token) is stored; the raw token exists only in the emailed link. Resend rotates it (old link dies).
 *  - Redemption is one-time: the row is locked FOR UPDATE and re-checked, so concurrent redeems cannot both succeed.
 *  - Every refusal of a link collapses to one message (no oracle for "existed / used / expired / revoked").
 *  - Invitable roles are least-privilege only (approver, submitter, viewer); owner/admin are never granted by invitation.
 *  - Authority: only an ACTIVE workspace owner/admin (assertCanInviteMembers) may issue, resend or revoke.
 *  - Every state change writes a chained audit event in the same transaction; the email is sent after commit and its outcome is returned.
 */
import { randomUUID } from "crypto";
import { screenPassword } from "@/infra/password-screening";
import { passwordSchema } from "@/lib/validation";
import { z } from "zod/v4";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, ConflictError, NotFoundError, TooManyRequestsError } from "@/infra/errors";
import { getEmailProvider } from "@/lib/integrations/email-provider";
import { escapeHtml } from "@/lib/integrations/email-html";
import { getConfig } from "@/lib/config";
import { assertCanInviteMembers } from "@/services/auth/workspace-invite-policy";
import { newOpaqueToken, hashToken, lockUserRow, recordPolicyAcceptances } from "@/services/auth/email-ownership.service";

export const INVITABLE_ROLES = ["approver", "submitter", "viewer"] as const;
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INVITATION_RESEND_COOLDOWN_MS = 60 * 1000;
export const INVITATION_MAX_SENDS = 6;
export /** Invitations created for one address in a rolling 24h (any status). */
const INVITATION_MAX_PER_ADDRESS_PER_DAY = 5;
const INVITATION_MAX_PENDING_PER_WORKSPACE = 50;
/** Beta seat limit: active members per workspace. Becomes a plan entitlement when pricing tiers define seats (see restrictions register). */
export const MAX_ACTIVE_MEMBERS_PER_WORKSPACE = 25;
export const INVALID_INVITATION_TEXT = "This invitation link is invalid or has expired. Ask the person who invited you to send a new one.";

export const issueInvitationSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  role: z.enum(INVITABLE_ROLES),
});

export type InvitationEmailOutcome = "SENT" | "FAILED" | "NO_PROVIDER";
export interface InvitationView { id: string; email: string; role: string; status: string; expiresAt: string; sendCount: number }
export interface InvitationResult { invitation: InvitationView; emailOutcome: InvitationEmailOutcome }

const view = (r: { id: string; email: string; role: string; status: string; expiresAt: Date; sendCount: number }): InvitationView => ({
  id: r.id, email: r.email, role: r.role, status: r.status, expiresAt: r.expiresAt.toISOString(), sendCount: r.sendCount,
});

async function requireInviter(tx: Prisma.TransactionClient, workspaceId: string, actorId: string): Promise<void> {
  const m = await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } });
  assertCanInviteMembers(m);
}

const lock = (tx: Prisma.TransactionClient, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

/** Email side effect, after commit. Never throws; never logs the token or address. */
async function sendInvitationEmail(workspaceId: string, email: string, rawToken: string): Promise<InvitationEmailOutcome> {
  try {
    const provider = getEmailProvider();
    if (!provider) return "NO_PROVIDER";
    const ws = await db.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
    const url = `${getConfig().NEXT_PUBLIC_APP_URL}/accept-invite#token=${rawToken}`;
    const name = escapeHtml(ws?.name ?? "an OpsIQ workspace");
    await provider.send({
      to: email,
      subject: "You have been invited to join an OpsIQ workspace",
      html: `<p>You have been invited to join <strong>${name}</strong> on OpsIQ.</p><p><a href="${url}">Accept the invitation</a>. The link works once and expires in 7 days.</p><p>If you were not expecting this, ignore this email; nothing happens unless you accept.</p>`,
      text: `You have been invited to join ${ws?.name ?? "an OpsIQ workspace"} on OpsIQ.\n\nAccept: ${url}\n\nThe link works once and expires in 7 days. If you were not expecting this, ignore this email.`,
      idempotencyKey: `workspace-invitation:${hashToken(rawToken).slice(0, 32)}`,
    });
    return "SENT";
  } catch {
    return "FAILED";
  }
}

export async function issueWorkspaceInvitation(workspaceId: string, actorId: string, input: unknown): Promise<InvitationResult> {
  const { email, role } = issueInvitationSchema.parse(input);
  const { raw, hash } = newOpaqueToken();
  const now = new Date();
  const row = await db.$transaction(async (tx: Prisma.TransactionClient) => {
    // One lock per WORKSPACE (not per address): the pending cap and the per-address limits below are checked and consumed atomically.
    await lock(tx, `workspace-invitation:${workspaceId}`);
    await requireInviter(tx, workspaceId, actorId);
    const existingUser = await tx.user.findUnique({ where: { email }, select: { id: true } });
    if (existingUser) {
      const m = await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: existingUser.id } }, select: { isActive: true } });
      if (m?.isActive) throw new ConflictError("This person is already a member of the workspace.");
    }
    const seatsInUse = (await tx.workspaceMembership.count({ where: { workspaceId, isActive: true } })) + (await tx.workspaceInvitation.count({ where: { workspaceId, status: "PENDING", expiresAt: { gt: now }, NOT: { email } } }));
    if (seatsInUse >= MAX_ACTIVE_MEMBERS_PER_WORKSPACE) throw new ConflictError("This workspace has no free seats for another invitation.");
    // Lapsed invitations no longer hold capacity (they can only be re-issued, never redeemed).
    const pendingElsewhere = await tx.workspaceInvitation.count({ where: { workspaceId, status: "PENDING", expiresAt: { gt: now }, NOT: { email } } });
    if (pendingElsewhere >= INVITATION_MAX_PENDING_PER_WORKSPACE) throw new TooManyRequestsError("Too many pending invitations. Revoke some before inviting more.");
    // One live invitation per workspace+email: a re-invite supersedes (revokes) the previous one.
    const prior = await tx.workspaceInvitation.findFirst({ where: { workspaceId, email, status: "PENDING" }, select: { id: true, lastSentAt: true } });
    // Re-invite abuse bounds: a cooldown after the last send, and a rolling 24h ceiling per address across all statuses.
    if (prior?.lastSentAt && now.getTime() - prior.lastSentAt.getTime() < INVITATION_RESEND_COOLDOWN_MS) throw new TooManyRequestsError("Please wait a minute before inviting this address again.");
    const recentToAddress = await tx.workspaceInvitation.count({ where: { workspaceId, email, createdAt: { gt: new Date(now.getTime() - 24 * 3_600_000) } } });
    if (recentToAddress >= INVITATION_MAX_PER_ADDRESS_PER_DAY) throw new TooManyRequestsError("This address has been invited too many times today. Try again tomorrow.");
    if (prior) await tx.workspaceInvitation.update({ where: { id: prior.id }, data: { status: "REVOKED", revokedAt: now, revokedById: actorId } });
    const created = await tx.workspaceInvitation.create({
      data: { id: randomUUID(), workspaceId, email, role, invitedById: actorId, tokenHash: hash, status: "PENDING", expiresAt: new Date(now.getTime() + INVITATION_TTL_MS), sendCount: 1, lastSentAt: now },
    });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_INVITATION_ISSUED, workspaceId, actorId, entityType: "workspace_invitation", entityId: created.id, payload: { role, supersededInvitationId: prior?.id ?? null }, visibility: "internal" }, tx as never);
    return created;
  });
  return { invitation: view(row), emailOutcome: await sendInvitationEmail(workspaceId, email, raw) };
}

export async function resendWorkspaceInvitation(workspaceId: string, actorId: string, invitationId: string): Promise<InvitationResult> {
  const { raw, hash } = newOpaqueToken();
  const now = new Date();
  const row = await db.$transaction(async (tx: Prisma.TransactionClient) => {
    await requireInviter(tx, workspaceId, actorId);
    await tx.$queryRaw`SELECT id FROM workspace_invitations WHERE id = ${invitationId}::uuid AND workspace_id = ${workspaceId}::uuid FOR UPDATE`;
    const inv = await tx.workspaceInvitation.findFirst({ where: { id: invitationId, workspaceId } });
    if (!inv) throw new NotFoundError("Invitation", invitationId);
    if (inv.status !== "PENDING") throw new ConflictError("Only a pending invitation can be resent.");
    if (inv.sendCount >= INVITATION_MAX_SENDS) throw new TooManyRequestsError("This invitation has been sent too many times. Revoke it and invite again.");
    if (inv.lastSentAt && now.getTime() - inv.lastSentAt.getTime() < INVITATION_RESEND_COOLDOWN_MS) throw new TooManyRequestsError("Please wait a minute before resending.");
    const updated = await tx.workspaceInvitation.update({
      where: { id: inv.id },
      data: { tokenHash: hash, expiresAt: new Date(now.getTime() + INVITATION_TTL_MS), sendCount: { increment: 1 }, lastSentAt: now },
    });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_INVITATION_RESENT, workspaceId, actorId, entityType: "workspace_invitation", entityId: inv.id, payload: { sendCount: updated.sendCount }, visibility: "internal" }, tx as never);
    return updated;
  });
  return { invitation: view(row), emailOutcome: await sendInvitationEmail(workspaceId, row.email, raw) };
}

export async function revokeWorkspaceInvitation(workspaceId: string, actorId: string, invitationId: string): Promise<InvitationView> {
  const now = new Date();
  const row = await db.$transaction(async (tx: Prisma.TransactionClient) => {
    await requireInviter(tx, workspaceId, actorId);
    await tx.$queryRaw`SELECT id FROM workspace_invitations WHERE id = ${invitationId}::uuid AND workspace_id = ${workspaceId}::uuid FOR UPDATE`;
    const inv = await tx.workspaceInvitation.findFirst({ where: { id: invitationId, workspaceId } });
    if (!inv) throw new NotFoundError("Invitation", invitationId);
    if (inv.status === "REVOKED") return inv; // idempotent
    if (inv.status !== "PENDING") throw new ConflictError("An accepted invitation cannot be revoked; remove the member instead.");
    const updated = await tx.workspaceInvitation.update({ where: { id: inv.id }, data: { status: "REVOKED", revokedAt: now, revokedById: actorId } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_INVITATION_REVOKED, workspaceId, actorId, entityType: "workspace_invitation", entityId: inv.id, payload: {}, visibility: "internal" }, tx as never);
    return updated;
  });
  return view(row);
}

export async function listWorkspaceInvitations(workspaceId: string, actorId: string): Promise<InvitationView[]> {
  await requireInviter(db as unknown as Prisma.TransactionClient, workspaceId, actorId);
  const rows = await db.workspaceInvitation.findMany({ where: { workspaceId, status: "PENDING" }, orderBy: { createdAt: "desc" }, take: 100 });
  return rows.map(view);
}

export const redeemInvitationSchema = z.object({
  token: z.string().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  password: passwordSchema.optional(),
  acceptTerms: z.boolean().optional(),
  acceptPrivacy: z.boolean().optional(),
  acceptBetaNotice: z.boolean().optional(),
});

export interface RedeemOutcome { workspaceId: string; userId: string; createdAccount: boolean }
export class InvitationConsentRequiredError extends Error {}
export class InvitationPasswordRejectedError extends Error {}

/**
 * Redeems the emailed token. A new person must choose a password and give the three consents; a person who already has an
 * OpsIQ account is added without any credential change and simply logs in. `hashPassword` is injected so this stays free of bcrypt.
 */
export async function redeemWorkspaceInvitation(
  input: z.infer<typeof redeemInvitationSchema>,
  deps: { hashPassword: (p: string) => Promise<string>; ipAddress: string | null }
): Promise<RedeemOutcome> {
  const tokenHash = hashToken(input.token);
  const pre = await db.workspaceInvitation.findUnique({ where: { tokenHash } });
  if (!pre || pre.status !== "PENDING" || pre.expiresAt < new Date()) throw new BadRequestError(INVALID_INVITATION_TEXT);
  const existing = await db.user.findUnique({ where: { email: pre.email }, select: { id: true } });
  const consents = input.acceptTerms === true && input.acceptPrivacy === true && input.acceptBetaNotice === true;
  if (!existing && (!input.password || !consents)) throw new InvitationConsentRequiredError();
  if (!existing && !(await screenPassword(input.password as string, { email: pre.email })).ok) throw new InvitationPasswordRejectedError();
  const hashedPassword = existing ? null : await deps.hashPassword(input.password as string);

  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    // Same per-workspace lock as issuing (taken first, in the same order, so the two can never deadlock): seat checks and
    // membership creation are serialised, so concurrent redemptions cannot overshoot the seat limit.
    await lock(tx, `workspace-invitation:${pre.workspaceId}`);
    await tx.$queryRaw`SELECT id FROM workspace_invitations WHERE id = ${pre.id}::uuid FOR UPDATE`;
    const now = new Date();
    const inv = await tx.workspaceInvitation.findUnique({ where: { id: pre.id } });
    if (!inv || inv.status !== "PENDING" || inv.tokenHash !== tokenHash || inv.expiresAt < now) throw new BadRequestError(INVALID_INVITATION_TEXT);

    // The inviter's authority is re-verified at redemption: an invitation outlives neither its issuer's membership nor role.
    const inviter = await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId: inv.workspaceId, userId: inv.invitedById } }, select: { role: true, isActive: true } });
    try { assertCanInviteMembers(inviter); } catch { throw new BadRequestError(INVALID_INVITATION_TEXT); }

    let userId: string;
    let createdAccount = false;
    const user = await tx.user.findUnique({ where: { email: inv.email }, select: { id: true, isActive: true, requiresEmailVerification: true, emailVerifiedAt: true } });
    if (user) {
      await lockUserRow(tx, user.id);
      // A deactivated account, or one still awaiting its own mailbox proof, is never joined through an invitation.
      if (!user.isActive || (user.requiresEmailVerification && !user.emailVerifiedAt)) throw new BadRequestError(INVALID_INVITATION_TEXT);
      userId = user.id;
    } else {
      userId = randomUUID();
      await tx.user.create({ data: { id: userId, email: inv.email, name: input.name ?? null, hashedPassword, isActive: true, emailVerifiedAt: now, requiresEmailVerification: false, updatedAt: now } });
      await recordPolicyAcceptances(tx, userId, deps.ipAddress);
      createdAccount = true;
    }

    const m = await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId: inv.workspaceId, userId } } });
    if (m?.isActive) throw new ConflictError("You are already a member of this workspace.");
    const activeMembers = await tx.workspaceMembership.count({ where: { workspaceId: inv.workspaceId, isActive: true } });
    if (activeMembers >= MAX_ACTIVE_MEMBERS_PER_WORKSPACE) throw new ConflictError("This workspace has no free seats. Ask the owner to free one up.");
    // A suspension is lifted only by the explicit lifecycle action, never by accepting an invitation.
    if (m?.suspendedAt) throw new BadRequestError(INVALID_INVITATION_TEXT);
    // A returning member starts from the invited role only: stale delegated authority, task scope, reporting line and any
    // still-active workspace-scoped role assignment are cleared rather than restored.
    const data = {
      designation: null, managerId: null, allowedTaskTypes: [] as string[], authorityLimits: Prisma.DbNull, role: inv.role, isActive: true, removedAt: null, offboardedAt: null, suspendedAt: null, addedBy: inv.invitedById, invitationStatus: "ACCEPTED", invitedAt: inv.createdAt, acceptedAt: now };
    if (m) {
      await tx.workspaceMembership.update({ where: { id: m.id }, data });
      await tx.userRoleAssignment.updateMany({ where: { userId, scope: "workspace", scopeId: inv.workspaceId, isActive: true }, data: { isActive: false } });
    }
    else await tx.workspaceMembership.create({ data: { ...data, workspaceId: inv.workspaceId, userId } });

    await tx.workspaceInvitation.update({ where: { id: inv.id }, data: { status: "ACCEPTED", acceptedAt: now, acceptedUserId: userId } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_INVITATION_ACCEPTED, workspaceId: inv.workspaceId, actorId: userId, entityType: "workspace_invitation", entityId: inv.id, payload: { role: inv.role, createdAccount, reactivatedMembership: Boolean(m) }, visibility: "internal" }, tx as never);
    return { workspaceId: inv.workspaceId, userId, createdAccount };
  });
}
