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

export async function setMemberAuthority(workspaceId: string, actorId: string, userId: string, input: unknown) {
  const { allowedTaskTypes, maxAmountCents } = memberAuthoritySchema.parse(input);
  const types = [...new Set(allowedTaskTypes)];
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    assertCanInviteMembers(await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
    if (userId === actorId) throw new BadRequestError("You cannot change your own delegated authority.");
    const m = await tx.workspaceMembership.findFirst({ where: { workspaceId, userId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true, allowedTaskTypes: true, authorityLimits: true } });
    if (!m) throw new BadRequestError("That person is not an active member of this workspace.");
        await tx.workspaceMembership.update({ where: { id: m.id }, data: { allowedTaskTypes: types, authorityLimits: maxAmountCents === null ? Prisma.DbNull : { maxAmountCents } } });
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
    select: { userId: true, role: true, allowedTaskTypes: true, authorityLimits: true, user: { select: { name: true, email: true } } },
  });
  type Row = (typeof rows)[number];
  return rows.map((r: Row) => ({
    userId: r.userId, role: r.role, name: r.user?.name ?? null, email: r.user?.email ?? null,
    allowedTaskTypes: r.allowedTaskTypes,
    maxAmountCents: typeof (r.authorityLimits as { maxAmountCents?: unknown } | null)?.maxAmountCents === "number" ? (r.authorityLimits as { maxAmountCents: number }).maxAmountCents : null,
  }));
}
