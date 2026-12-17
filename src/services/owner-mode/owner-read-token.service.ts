/**
 * Secure READ-ONLY agent access to the owner's existing governed BI resources (G13, owner decision 2026-12-16).
 * An owner/admin mints a revocable, expiring bearer token scoped to an allowlist of read resources; an agent presents it to
 * GET /api/agent/owner/<resource>. Reuses: the SCIM-token credential pattern (sha256 at rest, shown once, workspace-scoped,
 * revocable, accountable creator who must still be an active owner/admin), the existing audit helper, and the existing
 * services that already produce each resource (no parallel data path, no raw SQL, no write tools, no cross-tenant read:
 * the workspace comes ONLY from the token, never from the request). Every successful read is audited.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, ConflictError, NotFoundError, UnauthorizedError, ForbiddenError } from "@/infra/errors";
import { assertCanInviteMembers } from "@/services/auth/workspace-invite-policy";
import { getOwnerCommandPriorities } from "@/services/owner-mode/owner-command-priorities.service";
import { getAlerts } from "@/services/alerts/alert-service";

export const OWNER_READ_TOKEN_PREFIX = "orp_";
export const MAX_OWNER_READ_TOKENS_PER_WORKSPACE = 5;
export const MAX_OWNER_READ_TOKEN_DAYS = 90;
/** The only resources an agent may read. Adding one is a deliberate code change reviewed here, never data-driven. */
export const AGENT_READ_RESOURCES = ["priorities", "alerts"] as const;
export type AgentReadResource = (typeof AGENT_READ_RESOURCES)[number];
export const createOwnerReadTokenSchema = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(AGENT_READ_RESOURCES)).min(1).max(AGENT_READ_RESOURCES.length),
  expiresInDays: z.number().int().min(1).max(MAX_OWNER_READ_TOKEN_DAYS).default(30),
});

const hashToken = (raw: string) => createHash("sha256").update(raw).digest("hex");

async function requireManager(tx: Prisma.TransactionClient | typeof db, workspaceId: string, actorId: string): Promise<void> {
  assertCanInviteMembers(await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
}

export async function createOwnerReadToken(workspaceId: string, actorId: string, input: unknown, now: Date = new Date()): Promise<{ id: string; name: string; scopes: string[]; expiresAt: Date; token: string }> {
  const { name, scopes, expiresInDays } = createOwnerReadTokenSchema.parse(input);
  const unique = [...new Set(scopes)];
  const raw = OWNER_READ_TOKEN_PREFIX + randomBytes(24).toString("hex");
  const expiresAt = new Date(now.getTime() + expiresInDays * 86_400_000);
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`owner-read-token:${workspaceId}`}, 0))`;
    await requireManager(tx, workspaceId, actorId);
    if ((await tx.ownerReadToken.count({ where: { workspaceId, revokedAt: null, expiresAt: { gt: now } } })) >= MAX_OWNER_READ_TOKENS_PER_WORKSPACE) throw new ConflictError("Too many active agent read tokens. Revoke one first.");
    const row = await tx.ownerReadToken.create({ data: { id: randomUUID(), workspaceId, name, scopes: unique, tokenHash: hashToken(raw), createdById: actorId, expiresAt } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.OWNER_READ_TOKEN_CREATED, workspaceId, actorId, entityType: "owner_read_token", entityId: row.id, payload: { scopes: unique, expiresAt: expiresAt.toISOString() }, visibility: "internal" }, tx as never);
    return { id: row.id, name: row.name, scopes: unique, expiresAt, token: raw };
  });
}

export async function listOwnerReadTokens(workspaceId: string, actorId: string) {
  await requireManager(db, workspaceId, actorId);
  const rows = await db.ownerReadToken.findMany({ where: { workspaceId, revokedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, scopes: true, createdAt: true, expiresAt: true, lastUsedAt: true } });
  return rows as Array<{ id: string; name: string; scopes: string[]; createdAt: Date; expiresAt: Date; lastUsedAt: Date | null }>;
}

export async function revokeOwnerReadToken(workspaceId: string, actorId: string, tokenId: string): Promise<{ revoked: boolean }> {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await requireManager(tx, workspaceId, actorId);
    const res = await tx.ownerReadToken.updateMany({ where: { id: tokenId, workspaceId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (res.count === 0) return { revoked: false };
    await emitAuditEvent({ eventName: AUDIT_EVENTS.OWNER_READ_TOKEN_REVOKED, workspaceId, actorId, entityType: "owner_read_token", entityId: tokenId, visibility: "internal" }, tx as never);
    return { revoked: true };
  });
}

export interface OwnerReadPrincipal { tokenId: string; workspaceId: string; actorId: string; scopes: readonly string[] }

/** Unknown, malformed, revoked, expired and orphaned (creator no longer active owner/admin) tokens are indistinguishable. */
export async function authenticateOwnerReadToken(authorization: string | null, now: Date = new Date()): Promise<OwnerReadPrincipal> {
  const m = /^Bearer (orp_[0-9a-f]{48})$/.exec(authorization ?? "");
  if (!m) throw new UnauthorizedError("Invalid credentials.");
  const row = await db.ownerReadToken.findFirst({ where: { tokenHash: hashToken(m[1]), revokedAt: null, expiresAt: { gt: now } }, select: { id: true, workspaceId: true, createdById: true, scopes: true } });
  if (!row) throw new UnauthorizedError("Invalid credentials.");
  await requireManager(db, row.workspaceId, row.createdById).catch(() => { throw new UnauthorizedError("Invalid credentials."); });
  await db.ownerReadToken.updateMany({ where: { id: row.id }, data: { lastUsedAt: now } });
  return { tokenId: row.id, workspaceId: row.workspaceId, actorId: row.createdById, scopes: row.scopes };
}

const businessIdSchema = z.string().uuid();

/** Read one allowlisted resource for the token's own workspace. Every successful read is audited; nothing is ever written. */
export async function readAgentResource(p: OwnerReadPrincipal, resource: string, query: { businessId?: string | null }, now: Date = new Date()): Promise<unknown> {
  if (!(AGENT_READ_RESOURCES as readonly string[]).includes(resource)) throw new NotFoundError("AgentResource", resource);
  if (!p.scopes.includes(resource)) throw new ForbiddenError("This token is not scoped for that resource.");
  let data: unknown;
  if (resource === "priorities") {
    const parsed = businessIdSchema.safeParse(query.businessId ?? "");
    if (!parsed.success) throw new BadRequestError("businessId (uuid) is required.");
    // The business must belong to the token's workspace (a foreign id is indistinguishable from a missing one).
    const business = await db.ownerBusiness.findFirst({ where: { id: parsed.data, workspaceId: p.workspaceId, isFixtureBusiness: false }, select: { id: true } });
    if (!business) throw new NotFoundError("OwnerBusiness", parsed.data);
    data = await getOwnerCommandPriorities({ db: db as unknown as PrismaClient, workspaceId: p.workspaceId, businessId: business.id, now });
  } else {
    data = { alerts: await getAlerts(p.workspaceId, p.actorId, { unreadOnly: false, limit: 50 }) };
  }
  await emitAuditEvent({ eventName: AUDIT_EVENTS.OWNER_READ_TOKEN_READ, workspaceId: p.workspaceId, actorId: p.actorId, actorType: "system", entityType: "owner_read_token", entityId: p.tokenId, payload: { resource }, visibility: "internal" });
  return data;
}
