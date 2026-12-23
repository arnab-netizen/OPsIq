/**
 * Workspace locations (multi-location / remote-ownership scope). Every read and write is bound to ONE workspace; a location
 * id from another workspace is indistinguishable from an unknown one. Managing locations needs an active workspace
 * owner/admin (same policy as inviting members). Work bound to a location can only be delegated to an owner/admin or to a
 * member explicitly scoped to that location (enforced in task-assignment via `assertAssigneeAtLocation`).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, ConflictError, NotFoundError } from "@/infra/errors";
import { assertCanInviteMembers } from "@/services/auth/workspace-invite-policy";

export const createLocationSchema = z.object({ name: z.string().trim().min(1).max(100), businessId: z.string().uuid().optional() });
export const scopeMemberSchema = z.object({ userId: z.string().uuid() });
export const MAX_LOCATIONS_PER_WORKSPACE = 200;

async function requireManager(tx: Prisma.TransactionClient, workspaceId: string, actorId: string): Promise<void> {
  assertCanInviteMembers(await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
}
const lockWs = (tx: Prisma.TransactionClient, workspaceId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace-location:${workspaceId}`}, 0))`;

/**
 * The completing transaction of delegated financial work reads the business's sites and the actor's location scopes (an INSERT of a site or a
 * scope cannot be blocked by a row lock). Every location writer already takes `lockWs` (exclusive); the reader takes the same key in SHARED mode,
 * so a site/scope change and a completion serialise in either order. Reuses the existing protocol; no new lock.
 */
export const lockWorkspaceLocationsShared = (tx: Prisma.TransactionClient, workspaceId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`workspace-location:${workspaceId}`}, 0))`;

export async function createLocation(workspaceId: string, actorId: string, input: unknown) {
  const { name, businessId } = createLocationSchema.parse(input);
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await lockWs(tx, workspaceId);
    await requireManager(tx, workspaceId, actorId);
    if ((await tx.workspaceLocation.count({ where: { workspaceId, status: "ACTIVE" } })) >= MAX_LOCATIONS_PER_WORKSPACE) throw new ConflictError("Too many locations in this workspace.");
    if (await tx.workspaceLocation.findUnique({ where: { workspaceId_name: { workspaceId, name } }, select: { id: true } })) throw new ConflictError("A location with that name already exists.");
    if (businessId && !(await tx.ownerBusiness.findFirst({ where: { id: businessId, workspaceId, isActive: true }, select: { id: true } }))) throw new BadRequestError("That business is not available in this workspace.");
    const row = await tx.workspaceLocation.create({ data: { id: randomUUID(), workspaceId, name, businessId: businessId ?? null, createdById: actorId } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_LOCATION_CREATED, workspaceId, actorId, entityType: "workspace_location", entityId: row.id, visibility: "internal" }, tx as never);
    return { id: row.id, name: row.name, status: row.status, businessId: row.businessId };
  });
}

export async function listLocations(workspaceId: string, actorId: string) {
  const m = await db.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { isActive: true } });
  if (!m?.isActive) throw new NotFoundError("Workspace", workspaceId);
  const rows = await db.workspaceLocation.findMany({ where: { workspaceId, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, name: true, status: true, businessId: true } });
  return rows as Array<{ id: string; name: string; status: string; businessId: string | null }>;
}

/** Archive (never delete): historical tasks keep their reference; all member scopes to it stop granting anything. Idempotent. */
export async function archiveLocation(workspaceId: string, actorId: string, locationId: string): Promise<{ archived: boolean }> {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await lockWs(tx, workspaceId);
    await requireManager(tx, workspaceId, actorId);
    const res = await tx.workspaceLocation.updateMany({ where: { id: locationId, workspaceId, status: "ACTIVE" }, data: { status: "ARCHIVED", archivedAt: new Date() } });
    if (res.count === 0) {
      if (!(await tx.workspaceLocation.findFirst({ where: { id: locationId, workspaceId }, select: { id: true } }))) throw new NotFoundError("Location", locationId);
      return { archived: false };
    }
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_LOCATION_ARCHIVED, workspaceId, actorId, entityType: "workspace_location", entityId: locationId, visibility: "internal" }, tx as never);
    return { archived: true };
  });
}

export async function scopeMemberToLocation(workspaceId: string, actorId: string, locationId: string, input: unknown): Promise<{ scoped: boolean }> {
  const { userId } = scopeMemberSchema.parse(input);
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await lockWs(tx, workspaceId);
    await requireManager(tx, workspaceId, actorId);
    const loc = await tx.workspaceLocation.findFirst({ where: { id: locationId, workspaceId, status: "ACTIVE" }, select: { id: true } });
    if (!loc) throw new NotFoundError("Location", locationId);
    const m = await tx.workspaceMembership.findFirst({ where: { workspaceId, userId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true } });
    if (!m) throw new BadRequestError("That person is not an active member of this workspace.");
    const existing = await tx.membershipLocationScope.findUnique({ where: { userId_locationId: { userId, locationId } }, select: { id: true } });
    if (existing) return { scoped: false };
    await tx.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId, userId, locationId } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_LOCATION_MEMBER_SCOPED, workspaceId, actorId, entityType: "workspace_location", entityId: locationId, payload: { userId }, visibility: "internal" }, tx as never);
    return { scoped: true };
  });
}

/** Used by task assignment: the location must be an ACTIVE one of THIS workspace, and the assignee an owner/admin or scoped to it. */
export async function assertAssigneeAtLocation(
  tx: { workspaceLocation: { findFirst(a: unknown): Promise<unknown> }; membershipLocationScope: { findUnique(a: unknown): Promise<unknown> }; membershipBusinessScope: { count(a: unknown): Promise<number> }; workspaceMembership: { findFirst(a: unknown): Promise<{ role: string } | null | unknown> } },
  workspaceId: string, assigneeId: string, locationId: string
): Promise<void> {
  if (!(await memberHoldsLocationAccess(tx, workspaceId, assigneeId, locationId))) throw new BadRequestError("That person is not assigned to this location.");
}

/**
 * The ONE rule for "may this member work at this site": the site must be an ACTIVE one of this workspace, and the member an active
 * owner/admin, OR hold an explicit location scope on it, OR hold an explicit WHOLE-BUSINESS scope on the (active) business the site
 * belongs to. Grants are a union (there is no deny rule); a site-only scope never widens to other sites, a business scope never
 * grants capability. An archived site or archived business grants nothing.
 */
export async function memberHoldsLocationAccess(
  tx: { workspaceLocation: { findFirst(a: unknown): Promise<unknown> }; membershipLocationScope: { findUnique(a: unknown): Promise<unknown> }; membershipBusinessScope: { count(a: unknown): Promise<number> }; workspaceMembership: { findFirst(a: unknown): Promise<unknown> } },
  workspaceId: string, userId: string, locationId: string
): Promise<boolean> {
  const loc = (await tx.workspaceLocation.findFirst({ where: { id: locationId, workspaceId, status: "ACTIVE" }, select: { id: true, businessId: true } })) as { id: string; businessId: string | null } | null;
  if (!loc) throw new BadRequestError("That location is not available in this workspace.");
  const m = (await tx.workspaceMembership.findFirst({ where: { workspaceId, userId, isActive: true }, select: { role: true } })) as { role: string } | null;
  if (m && (m.role === "owner" || m.role === "admin")) return true;
  if (await tx.membershipLocationScope.findUnique({ where: { userId_locationId: { userId, locationId } }, select: { id: true } })) return true;
  if (loc.businessId && (await tx.membershipBusinessScope.count({ where: { workspaceId, userId, businessId: loc.businessId, business: { isActive: true } } })) > 0) return true;
  return false;
}

export const businessScopeSchema = z.object({ userId: z.string().uuid() });

/** Grant an explicit WHOLE-BUSINESS assignment. Owner/admin only (same policy as inviting members and scoping to a site); never to oneself; the business and the member must belong to THIS workspace. Idempotent. */
export async function scopeMemberToBusiness(workspaceId: string, actorId: string, businessId: string, input: unknown): Promise<{ scoped: boolean }> {
  const { userId } = businessScopeSchema.parse(input);
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await lockWs(tx, workspaceId);
    await requireManager(tx, workspaceId, actorId);
    if (userId === actorId) throw new BadRequestError("You cannot change your own business assignments.");
    const biz = await tx.ownerBusiness.findFirst({ where: { id: businessId, workspaceId, isActive: true }, select: { id: true } });
    if (!biz) throw new NotFoundError("Business", businessId);
    const m = await tx.workspaceMembership.findFirst({ where: { workspaceId, userId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true } });
    if (!m) throw new BadRequestError("That person is not an active member of this workspace.");
    const existing = await tx.membershipBusinessScope.findUnique({ where: { userId_businessId: { userId, businessId } }, select: { id: true } });
    if (existing) return { scoped: false };
    await tx.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId, userId, businessId, createdById: actorId } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_BUSINESS_MEMBER_SCOPED, workspaceId, actorId, entityType: "owner_business", entityId: businessId, payload: { userId }, visibility: "internal" }, tx as never);
    return { scoped: true };
  });
}

/** Revoke a whole-business assignment (audited, idempotent). Site scopes and every other grant are untouched; authority is re-derived live at every execution boundary, so pending work stops at its next check. */
export async function revokeMemberBusinessScope(workspaceId: string, actorId: string, businessId: string, input: unknown): Promise<{ revoked: boolean }> {
  const { userId } = businessScopeSchema.parse(input);
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await lockWs(tx, workspaceId);
    await requireManager(tx, workspaceId, actorId);
    if (!(await tx.ownerBusiness.findFirst({ where: { id: businessId, workspaceId }, select: { id: true } }))) throw new NotFoundError("Business", businessId);
    const res = await tx.membershipBusinessScope.deleteMany({ where: { workspaceId, userId, businessId } });
    if (res.count === 0) return { revoked: false };
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_BUSINESS_MEMBER_UNSCOPED, workspaceId, actorId, entityType: "owner_business", entityId: businessId, payload: { userId }, visibility: "internal" }, tx as never);
    return { revoked: true };
  });
}
