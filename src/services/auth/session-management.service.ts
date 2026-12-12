/**
 * Self-service session management: a signed-in user can see and end their own sessions (e.g. a lost laptop).
 * Strictly own-user scope; the raw session token is never selected or returned.
 */
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";

export interface SessionView {
  id: string;
  createdAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
}

export async function listOwnActiveSessions(userId: string, currentSessionId: string): Promise<SessionView[]> {
  const rows = await db.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, createdAt: true, expiresAt: true, ipAddress: true, userAgent: true },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((r: (typeof rows)[number]) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    ipAddress: r.ipAddress,
    userAgent: r.userAgent,
    current: r.id === currentSessionId,
  }));
}

/**
 * Ends one of the caller's own sessions. Idempotent; a session id that is not the caller's behaves exactly like
 * an unknown one (revoked: false), so ids of other users' sessions cannot be probed. Ending the current session
 * is allowed (equivalent to sign-out from this device).
 */
export async function revokeOwnSession(userId: string, sessionId: string, workspaceId: string): Promise<{ revoked: boolean }> {
  // Revocation and its audit event commit together or not at all: if the audit write fails the request fails and the
  // session stays valid (the caller retries; the operation is idempotent). Never "revoked but unaudited".
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const res = await tx.session.updateMany({ where: { id: sessionId, userId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (res.count > 0) {
      await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_SESSION_REVOKED, workspaceId, actorId: userId, entityType: "session", entityId: sessionId, payload: { scope: "self" }, visibility: "internal" }, tx as never);
    }
    return { revoked: res.count > 0 };
  });
}
