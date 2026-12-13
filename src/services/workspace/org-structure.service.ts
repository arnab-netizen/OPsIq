/**
 * Optional organisation structure: legal entities, departments and teams, kept distinct from OwnerBusiness (operating business)
 * and WorkspaceLocation (site). Workspace is the tenant boundary; every reference is verified to be in the caller's workspace.
 * Solopreneurs never need it: no unit is ever created implicitly, and a legal entity is only what the owner types in (an
 * OwnerBusiness is NOT auto-classified as one). Departments may span locations; a shared-service team must explicitly list the
 * businesses it serves. Reuses assertCanInviteMembers (owner/admin) like the location service; reporting lines and authority
 * still live on WorkspaceMembership.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, ConflictError } from "@/infra/errors";
import { assertCanInviteMembers } from "@/services/auth/workspace-invite-policy";

export const ORG_KINDS = ["LEGAL_ENTITY", "DEPARTMENT", "TEAM"] as const;
const PARENT_KINDS: Record<(typeof ORG_KINDS)[number], readonly string[]> = { LEGAL_ENTITY: [], DEPARTMENT: ["LEGAL_ENTITY", "DEPARTMENT"], TEAM: ["DEPARTMENT", "TEAM"] };
export const createOrgUnitSchema = z.object({
  kind: z.enum(ORG_KINDS), name: z.string().trim().min(1).max(120), parentId: z.string().uuid().nullable().optional(), businessId: z.string().uuid().nullable().optional(),
  sharedService: z.boolean().optional(), servesBusinessIds: z.array(z.string().uuid()).max(50).optional(),
  legalDetails: z.object({ legalName: z.string().trim().max(200).optional(), registrationNumber: z.string().trim().max(80).optional(), jurisdiction: z.string().trim().max(80).optional() }).optional(),
});
export const MAX_ORG_UNITS = 500;

async function actorGate(tx: Prisma.TransactionClient, workspaceId: string, actorId: string) {
  assertCanInviteMembers(await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
}

export async function createOrgUnit(workspaceId: string, actorId: string, input: unknown) {
  const v = createOrgUnitSchema.parse(input);
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await actorGate(tx, workspaceId, actorId);
    if ((await tx.orgUnit.count({ where: { workspaceId } })) >= MAX_ORG_UNITS) throw new BadRequestError("Organisation structure limit reached.");
    if (v.kind !== "LEGAL_ENTITY" && v.legalDetails) throw new BadRequestError("Legal details apply only to a legal entity.");
    if (v.parentId) {
      const parent = await tx.orgUnit.findFirst({ where: { id: v.parentId, workspaceId, status: "ACTIVE" }, select: { kind: true } });
      if (!parent) throw new BadRequestError("That parent unit is not in this workspace.");
      if (!PARENT_KINDS[v.kind].includes(parent.kind)) throw new BadRequestError(`A ${v.kind.toLowerCase().replace("_", " ")} cannot sit under a ${parent.kind.toLowerCase().replace("_", " ")}.`);
    }
    const biz = [...new Set([...(v.businessId ? [v.businessId] : []), ...(v.servesBusinessIds ?? [])])];
    if (biz.length) { const n = await tx.ownerBusiness.count({ where: { workspaceId, id: { in: biz } } }); if (n !== biz.length) throw new BadRequestError("A referenced business is not in this workspace."); }
    if (v.sharedService) {
      if (v.kind !== "TEAM") throw new BadRequestError("Only a team can be a shared service.");
      if (!v.servesBusinessIds?.length) throw new BadRequestError("A shared-service team must list the businesses it serves.");
    } else if (v.servesBusinessIds?.length) throw new BadRequestError("Only a shared-service team lists served businesses.");
    try {
      const row = await tx.orgUnit.create({ data: { id: randomUUID(), workspaceId, kind: v.kind, name: v.name, parentId: v.parentId ?? null, businessId: v.businessId ?? null, sharedService: v.sharedService ?? false, servesBusinessIds: v.servesBusinessIds ?? [], legalDetails: v.legalDetails ?? undefined, createdById: actorId } });
      await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_ORG_UNIT_CREATED, workspaceId, actorId, entityType: "org_unit", entityId: row.id, payload: { kind: v.kind, parentId: v.parentId ?? null, businessId: v.businessId ?? null, sharedService: v.sharedService ?? false }, visibility: "internal" }, tx as never);
      return { id: row.id, kind: row.kind, name: row.name };
    } catch (e) {
      if ((e as { code?: string })?.code === "P2002") throw new ConflictError("A unit of that kind with that name already exists.");
      throw e;
    }
  });
}

/** Add (or update the lead flag of) a unit member. Idempotent. Only ACTIVE members of the same workspace. */
export async function setOrgUnitMember(workspaceId: string, actorId: string, unitId: string, userId: string, isLead = false) {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await actorGate(tx, workspaceId, actorId);
    const unit = await tx.orgUnit.findFirst({ where: { id: unitId, workspaceId, status: "ACTIVE" }, select: { id: true } });
    if (!unit) throw new BadRequestError("That unit is not in this workspace.");
    const m = await tx.workspaceMembership.findFirst({ where: { workspaceId, userId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true } });
    if (!m) throw new BadRequestError("That person is not an active member of this workspace.");
    await tx.orgUnitMember.upsert({ where: { unitId_userId: { unitId, userId } }, create: { id: randomUUID(), workspaceId, unitId, userId, isLead }, update: { isLead } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_ORG_UNIT_MEMBER_SET, workspaceId, actorId, entityType: "org_unit", entityId: unitId, payload: { userId, isLead }, visibility: "internal" }, tx as never);
    return { unitId, userId, isLead };
  });
}

export async function listOrgStructure(workspaceId: string, actorId: string) {
  await actorGate(db as never, workspaceId, actorId);
  return db.orgUnit.findMany({ where: { workspaceId, status: "ACTIVE" }, orderBy: [{ kind: "asc" }, { name: "asc" }], select: { id: true, kind: true, name: true, parentId: true, businessId: true, sharedService: true, servesBusinessIds: true, members: { select: { userId: true, isLead: true } } } });
}
