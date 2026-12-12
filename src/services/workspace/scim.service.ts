/**
 * SCIM 2.0 (RFC 7644) deprovisioning for one workspace, driven by an identity provider with a per-workspace bearer token.
 * Scope of this slice: list/get members and deactivate / reactivate / offboard them through the EXISTING employee-lifecycle
 * service (atomic membership change + session revocation + audit; sole-active-owner guard). Provisioning is deliberately
 * NOT a SCIM create: an account is created only through an invitation the person redeems themselves (consents, own
 * password), so SCIM POST is answered 501. Nothing is ever deleted: DELETE offboards. Every action is attributed to the
 * owner/admin who created the token. Only a token's sha256 is stored; the raw token is shown once.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, ConflictError, NotFoundError, UnauthorizedError } from "@/infra/errors";
import { assertCanInviteMembers } from "@/services/auth/workspace-invite-policy";
import { LifecycleConflictError, LifecycleNotAllowedError, SoleActiveOwnerError, offboardEmployee, reactivateEmployee, suspendEmployee } from "@/services/workspace/employee-lifecycle.service";

export const SCIM_TOKEN_PREFIX = "scim_";
export const MAX_SCIM_TOKENS_PER_WORKSPACE = 5;
export const createScimTokenSchema = z.object({ name: z.string().trim().min(1).max(80) });
export const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";

const hashToken = (raw: string) => createHash("sha256").update(raw).digest("hex");

async function requireManager(tx: Prisma.TransactionClient | typeof db, workspaceId: string, actorId: string): Promise<void> {
  assertCanInviteMembers(await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
}

export async function createScimToken(workspaceId: string, actorId: string, input: unknown): Promise<{ id: string; name: string; token: string }> {
  const { name } = createScimTokenSchema.parse(input);
  const raw = SCIM_TOKEN_PREFIX + randomBytes(24).toString("hex");
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`scim-token:${workspaceId}`}, 0))`;
    await requireManager(tx, workspaceId, actorId);
    if ((await tx.scimToken.count({ where: { workspaceId, revokedAt: null } })) >= MAX_SCIM_TOKENS_PER_WORKSPACE) throw new ConflictError("Too many active SCIM tokens. Revoke one first.");
    const row = await tx.scimToken.create({ data: { id: randomUUID(), workspaceId, name, tokenHash: hashToken(raw), createdById: actorId } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.SCIM_TOKEN_CREATED, workspaceId, actorId, entityType: "scim_token", entityId: row.id, visibility: "internal" }, tx as never);
    return { id: row.id, name: row.name, token: raw };
  });
}

export async function listScimTokens(workspaceId: string, actorId: string) {
  await requireManager(db, workspaceId, actorId);
  const rows = await db.scimToken.findMany({ where: { workspaceId, revokedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, createdAt: true, lastUsedAt: true } });
  return rows as Array<{ id: string; name: string; createdAt: Date; lastUsedAt: Date | null }>;
}

export async function revokeScimToken(workspaceId: string, actorId: string, tokenId: string): Promise<{ revoked: boolean }> {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await requireManager(tx, workspaceId, actorId);
    const res = await tx.scimToken.updateMany({ where: { id: tokenId, workspaceId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (res.count === 0) return { revoked: false };
    await emitAuditEvent({ eventName: AUDIT_EVENTS.SCIM_TOKEN_REVOKED, workspaceId, actorId, entityType: "scim_token", entityId: tokenId, visibility: "internal" }, tx as never);
    return { revoked: true };
  });
}

export interface ScimPrincipal { workspaceId: string; actorId: string }

/** Resolves a bearer header to its workspace. Unknown, malformed and revoked tokens are indistinguishable. */
export async function authenticateScim(authorization: string | null): Promise<ScimPrincipal> {
  const m = /^Bearer (scim_[0-9a-f]{48})$/.exec(authorization ?? "");
  if (!m) throw new UnauthorizedError("Invalid credentials.");
  const row = await db.scimToken.findFirst({ where: { tokenHash: hashToken(m[1]), revokedAt: null }, select: { id: true, workspaceId: true, createdById: true } });
  if (!row) throw new UnauthorizedError("Invalid credentials.");
  await db.scimToken.updateMany({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
  // The accountable human must still be an active owner/admin, otherwise the token confers nothing.
  await requireManager(db, row.workspaceId, row.createdById).catch(() => { throw new UnauthorizedError("Invalid credentials."); });
  return { workspaceId: row.workspaceId, actorId: row.createdById };
}

interface MemberRow { userId: string; isActive: boolean; suspendedAt: Date | null; offboardedAt: Date | null; user: { email: string | null; name: string | null } | null }
const memberSelect = { userId: true, isActive: true, suspendedAt: true, offboardedAt: true, user: { select: { email: true, name: true } } } as const;
const toScim = (m: MemberRow) => ({
  schemas: [SCIM_USER_SCHEMA], id: m.userId, userName: m.user?.email ?? m.userId, displayName: m.user?.name ?? undefined,
  emails: m.user?.email ? [{ value: m.user.email, primary: true }] : [],
  active: m.isActive && !m.suspendedAt && !m.offboardedAt,
  meta: { resourceType: "User" },
});

export async function scimListUsers(p: ScimPrincipal, filter: string | null) {
  const eq = filter ? /^userName eq "([^"]{1,254})"$/i.exec(filter.trim()) : null;
  if (filter && !eq) throw new BadRequestError("Only the filter userName eq \"value\" is supported.");
  const rows = (await db.workspaceMembership.findMany({ where: { workspaceId: p.workspaceId, ...(eq ? { user: { email: eq[1].toLowerCase() } } : {}) }, orderBy: { addedAt: "asc" }, take: 200, select: memberSelect })) as MemberRow[];
  return { schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], totalResults: rows.length, startIndex: 1, itemsPerPage: rows.length, Resources: rows.map(toScim) };
}

async function member(p: ScimPrincipal, userId: string): Promise<MemberRow> {
  const m = (await db.workspaceMembership.findFirst({ where: { workspaceId: p.workspaceId, userId }, select: memberSelect })) as MemberRow | null;
  if (!m) throw new NotFoundError("User", userId);
  return m;
}
export async function scimGetUser(p: ScimPrincipal, userId: string) { return toScim(await member(p, userId)); }

const patchSchema = z.object({
  schemas: z.array(z.string()).optional(),
  Operations: z.array(z.object({ op: z.string().transform((s) => s.toLowerCase()), path: z.string().optional(), value: z.unknown().optional() })).min(1).max(10),
});

/** Maps lifecycle failures to the SCIM-visible outcome without leaking internals. */
async function lifecycle<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof SoleActiveOwnerError) throw new ConflictError("The last active owner cannot be deactivated.");
    if (e instanceof LifecycleConflictError || e instanceof LifecycleNotAllowedError) throw new ConflictError(e.message);
    throw e;
  }
}

/** PATCH supports only `active` (RFC 7644 replace). false suspends (reversible); true reactivates a SUSPENDED member only. */
export async function scimPatchUser(p: ScimPrincipal, userId: string, body: unknown) {
  const { Operations } = patchSchema.parse(body);
  let target: boolean | null = null;
  for (const op of Operations) {
    const value = op.path === "active" || (!op.path && typeof op.value === "object" && op.value !== null && "active" in (op.value as object))
      ? (op.path === "active" ? op.value : (op.value as { active?: unknown }).active) : undefined;
    if (!["replace", "add"].includes(op.op) || (value !== true && value !== false && value !== "true" && value !== "false")) throw new BadRequestError("Only replacing \"active\" is supported.");
    target = value === true || value === "true";
  }
  const cur = await member(p, userId);
  const isActive = cur.isActive && !cur.suspendedAt && !cur.offboardedAt;
  const cmd = { workspaceId: p.workspaceId, userId, actorId: p.actorId, reason: "scim" };
  if (target === false && isActive) {
    await lifecycle(() => suspendEmployee(cmd));
    await emitAuditEvent({ eventName: AUDIT_EVENTS.SCIM_USER_DEACTIVATED, workspaceId: p.workspaceId, actorId: p.actorId, entityType: "user", entityId: userId, visibility: "internal" });
  } else if (target === true && !isActive) {
    if (cur.offboardedAt) throw new ConflictError("An offboarded person can only return through a new invitation.");
    await lifecycle(() => reactivateEmployee(cmd));
    await emitAuditEvent({ eventName: AUDIT_EVENTS.SCIM_USER_REACTIVATED, workspaceId: p.workspaceId, actorId: p.actorId, entityType: "user", entityId: userId, visibility: "internal" });
  }
  return toScim(await member(p, userId));
}

/** DELETE never removes data: it offboards (access and sessions end; records and audit stay). Idempotent. */
export async function scimDeleteUser(p: ScimPrincipal, userId: string): Promise<void> {
  const cur = await member(p, userId);
  if (cur.offboardedAt) return;
  await lifecycle(() => offboardEmployee({ workspaceId: p.workspaceId, userId, actorId: p.actorId, reason: "scim" }));
  await emitAuditEvent({ eventName: AUDIT_EVENTS.SCIM_USER_DEACTIVATED, workspaceId: p.workspaceId, actorId: p.actorId, entityType: "user", entityId: userId, payload: { offboarded: true }, visibility: "internal" });
}
