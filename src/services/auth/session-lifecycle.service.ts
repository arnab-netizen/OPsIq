/**
 * Canonical session lifecycle: ONE issuance path (login, invitation redemption, first-time password setup, and any
 * future MFA/SSO completion), ONE cookie writer, ONE bulk revocation. Validation stays in `getSession()` /
 * `validateSessionTokenInTransaction()` (src/services/auth.ts); self-service listing/revoking is in
 * session-management.service.ts. No other module may insert into `sessions` or set the session cookie.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { getSessionCookieName, getSessionDurationMs } from "@/services/auth";
import { hashSessionToken, newSessionToken } from "./session-token";

/** Enforced cap on concurrently active sessions per user; oldest are revoked on issue. Keeps the self-service list complete. */
export const MAX_ACTIVE_SESSIONS_PER_USER = 20;

type Client = Pick<Prisma.TransactionClient, "session">;

export interface IssuedSession { sessionId: string; token: string; expiresAt: Date }

export async function issueSession(client: Client, input: { userId: string; ipAddress: string | null; userAgent: string | null; mfaVerified?: boolean; mfaMethod?: "totp" | "passkey" }): Promise<IssuedSession> {
  const token = newSessionToken();
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + getSessionDurationMs());
  await client.session.create({ data: { id: sessionId, userId: input.userId, token: hashSessionToken(token), expiresAt, ipAddress: input.ipAddress, userAgent: input.userAgent, mfaVerifiedAt: input.mfaVerified ? new Date() : null, mfaMethod: input.mfaVerified ? (input.mfaMethod ?? "totp") : null } });
  const active = await client.session.findMany({ where: { userId: input.userId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, select: { id: true }, skip: MAX_ACTIVE_SESSIONS_PER_USER });
  if (active.length > 0) {
    await client.session.updateMany({ where: { id: { in: active.map((s: { id: string }) => s.id) }, revokedAt: null }, data: { revokedAt: new Date() } });
  }
  return { sessionId, token, expiresAt };
}

/** Revokes every active session of a user (optionally keeping one). Returns the number revoked. */
export async function revokeUserSessions(client: Client, userId: string, opts: { exceptSessionId?: string } = {}): Promise<number> {
  const res = await client.session.updateMany({ where: { userId, revokedAt: null, ...(opts.exceptSessionId ? { id: { not: opts.exceptSessionId } } : {}) }, data: { revokedAt: new Date() } });
  return res.count;
}

export function writeSessionCookie(cookieStore: { set: (name: string, value: string, opts: Record<string, unknown>) => unknown }, token: string): void {
  cookieStore.set(getSessionCookieName(), token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: getSessionDurationMs() / 1000, path: "/" });
}
