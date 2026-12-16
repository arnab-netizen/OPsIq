/**
 * Delegated-authority limits for a workspace member (allowedTaskTypes, authorityLimits.maxAmountCents). Read by task
 * assignment (`assertWithinDelegatedAuthority`). Changing them needs an active workspace owner/admin, never applies to
 * the actor's own record (no self-escalation), is bound to ONE workspace, and is audited with before/after values.
 */
import { z } from "zod/v4";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError } from "@/infra/errors";
import { assertCanInviteMembers } from "@/services/auth/workspace-invite-policy";

export const memberAuthoritySchema = z.object({
  allowedTaskTypes: z.array(z.string().trim().min(1).max(80)).max(50),
  maxAmountCents: z.number().int().min(0).max(100_000_000_000).nullable(),
});

export async function setMemberAuthority(workspaceId: string, actorId: string, userId: string, input: unknown, sessionId?: string) {
  { const { assertPrivilegedAssurance } = await import("@/services/auth/privileged-mfa-policy"); await assertPrivilegedAssurance({ workspaceId, userId: actorId, sessionId: sessionId ?? null }); }
  const { allowedTaskTypes, maxAmountCents } = memberAuthoritySchema.parse(input);
  const types = [...new Set(allowedTaskTypes)];
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    assertCanInviteMembers(await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
    if (userId === actorId) throw new BadRequestError("You cannot change your own delegated authority.");
    const m = await tx.workspaceMembership.findFirst({ where: { workspaceId, userId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true, allowedTaskTypes: true, authorityLimits: true } });
    if (!m) throw new BadRequestError("That person is not an active member of this workspace.");
        await tx.workspaceMembership.update({ where: { id: m.id }, data: { allowedTaskTypes: types, authorityLimits: (() => { const { maxAmountCents: _o, ...keep } = (m.authorityLimits as Record<string, unknown> | null) ?? {}; void _o; const next = maxAmountCents === null ? keep : { ...keep, maxAmountCents }; return Object.keys(next).length ? (next as Prisma.InputJsonValue) : Prisma.DbNull; })() } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_MEMBER_AUTHORITY_CHANGED, workspaceId, actorId, entityType: "workspace_membership", entityId: m.id, payload: { userId, before: { allowedTaskTypes: m.allowedTaskTypes, authorityLimits: m.authorityLimits }, after: { allowedTaskTypes: types, maxAmountCents } }, visibility: "internal" }, tx as never);
    return { allowedTaskTypes: types, maxAmountCents };
  });
}

/** Active members of ONE workspace with their delegated-authority limits; owner/admin only. */
export async function listMemberAuthority(workspaceId: string, actorId: string) {
  assertCanInviteMembers(await db.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
  const rows = await db.workspaceMembership.findMany({
    where: { workspaceId, isActive: true, suspendedAt: null, offboardedAt: null },
    orderBy: { addedAt: "asc" }, take: 200,
    select: { userId: true, role: true, managerId: true, allowedTaskTypes: true, authorityLimits: true, user: { select: { name: true, email: true } } },
  });
  type Row = (typeof rows)[number];
  return rows.map((r: Row) => ({
    userId: r.userId, role: r.role, managerId: r.managerId ?? null, name: r.user?.name ?? null, email: r.user?.email ?? null,
    allowedTaskTypes: r.allowedTaskTypes,
    maxAmountCents: typeof (r.authorityLimits as { maxAmountCents?: unknown } | null)?.maxAmountCents === "number" ? (r.authorityLimits as { maxAmountCents: number }).maxAmountCents : null,
  }));
}

/**
 * Record a member's reporting line (WorkspaceMembership.managerId), which scopes who a non-owner may delegate to.
 * Same guards as authority changes (owner/admin actor, active members of ONE workspace, no self-edit), plus: a manager
 * cannot be the member themselves or anyone who already reports (directly or indirectly) to them (no cycles).
 */
export async function setMemberManager(workspaceId: string, actorId: string, userId: string, managerId: string | null) {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    assertCanInviteMembers(await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
    if (userId === actorId) throw new BadRequestError("You cannot change your own reporting line.");
    const active = { workspaceId, isActive: true, suspendedAt: null, offboardedAt: null };
    const m = await tx.workspaceMembership.findFirst({ where: { ...active, userId }, select: { id: true, managerId: true } });
    if (!m) throw new BadRequestError("That person is not an active member of this workspace.");
    if (managerId) {
      if (managerId === userId) throw new BadRequestError("A person cannot report to themselves.");
      const mgr = await tx.workspaceMembership.findFirst({ where: { ...active, userId: managerId }, select: { id: true } });
      if (!mgr) throw new BadRequestError("That manager is not an active member of this workspace.");
      const lines = (await tx.workspaceMembership.findMany({ where: { workspaceId, managerId: { not: null } }, select: { userId: true, managerId: true } })) as Array<{ userId: string; managerId: string }>;
      const up = new Map(lines.map((r) => [r.userId, r.managerId]));
      let cur: string | undefined = managerId;
      for (let i = 0; cur && i < 50; i++) { if (cur === userId) throw new BadRequestError("That would create a reporting loop."); cur = up.get(cur); }
    }
    await tx.workspaceMembership.update({ where: { id: m.id }, data: { managerId } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_MEMBER_AUTHORITY_CHANGED, workspaceId, actorId, entityType: "workspace_membership", entityId: m.id, payload: { userId, change: "reporting_line", before: { managerId: m.managerId }, after: { managerId } }, visibility: "internal" }, tx as never);
    return { userId, managerId };
  });
}
