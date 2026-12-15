/**
 * TOTP second factor, recovery codes and the login challenge. Built on `otpauth` (MIT, RFC 4226/6238); nothing here
 * implements the OTP algorithm itself. A password alone never yields a session for an account with an ACTIVE factor:
 * login returns a single-use challenge and the session is issued only by `completeLoginChallenge`.
 *
 * Controls: secret AES-256-GCM at rest (fail-closed without MFA_SECRET_ENCRYPTION_KEY); codes are single-use (lastUsedStep
 * claimed atomically, so a replayed or concurrent identical code fails); recovery codes sha256 at rest and single-use;
 * challenge attempts are counted BEFORE verification (atomic) and capped; every outcome is audited.
 * NOT phishing-resistant: WebAuthn/passkeys remain a separate required slice (see restrictions register).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import * as OTPAuth from "otpauth";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, ConflictError, UnauthorizedError } from "@/infra/errors";

export const MFA_KEY_ENV = "MFA_SECRET_ENCRYPTION_KEY";
export const MFA_CHALLENGE_TTL_MS = 5 * 60_000;
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
export const RECOVERY_CODE_COUNT = 10;
const ISSUER = "OpsIQ";
const PERIOD = 30;
export const MFA_UNAVAILABLE_TEXT = "Two-step verification is not available right now.";
export class MfaUnavailableError extends Error { constructor() { super(MFA_UNAVAILABLE_TEXT); this.name = "MfaUnavailableError"; } }
export const MFA_INVALID_TEXT = "That code is not valid. Check the code and try again.";

function key(): Buffer {
  const raw = process.env[MFA_KEY_ENV];
  const k = raw ? Buffer.from(raw, /^[0-9a-fA-F]{64}$/.test(raw) ? "hex" : "base64") : null;
  if (!k || k.length !== 32) throw new MfaUnavailableError();
  return k;
}
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(".");
}
export function decryptSecret(blob: string): string {
  const [v, iv, tag, ct] = blob.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new MfaUnavailableError();
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const normalizeRecovery = (s: string) => s.trim().toLowerCase().replace(/[\s-]/g, "");

function totpFor(secretBase32: string, label: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({ issuer: ISSUER, label, algorithm: "SHA1", digits: 6, period: PERIOD, secret: OTPAuth.Secret.fromBase32(secretBase32) });
}

/** Validates a code (±1 step) and atomically claims its step so it can never be accepted twice. */
async function claimTotp(tx: Prisma.TransactionClient, userId: string, secretBase32: string, code: string): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  const delta = totpFor(secretBase32, "x").validate({ token: code, window: 1 });
  if (delta === null) return false;
  const step = Math.floor(Date.now() / 1000 / PERIOD) + delta;
  const res = await tx.userMfaFactor.updateMany({ where: { userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] }, data: { lastUsedStep: step } });
  return res.count === 1;
}

async function claimRecovery(tx: Prisma.TransactionClient, userId: string, code: string): Promise<boolean> {
  const res = await tx.userRecoveryCode.updateMany({ where: { userId, codeHash: sha(normalizeRecovery(code)), usedAt: null }, data: { usedAt: new Date() } });
  return res.count === 1;
}

/** Which second factors this account has: an authenticator app (TOTP) and/or at least one non-revoked passkey. */
export async function mfaMethods(userId: string, client: Pick<Prisma.TransactionClient, "userMfaFactor" | "userPasskey"> = db): Promise<{ totp: boolean; passkey: boolean }> {
  const [totp, passkey] = await Promise.all([client.userMfaFactor.count({ where: { userId, status: "ACTIVE" } }), client.userPasskey.count({ where: { userId, revokedAt: null } })]);
  return { totp: totp > 0, passkey: passkey > 0 };
}

export async function hasActiveMfa(userId: string, client: Pick<Prisma.TransactionClient, "userMfaFactor" | "userPasskey"> = db): Promise<boolean> {
  const m = await mfaMethods(userId, client);
  return m.totp || m.passkey;
}

export async function beginEnrollment(userId: string, accountLabel: string): Promise<{ secret: string; otpauthUri: string }> {
  key(); // fail closed before touching any row
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  await db.$transaction(async (tx: Prisma.TransactionClient) => {
    const existing = await tx.userMfaFactor.findUnique({ where: { userId }, select: { status: true } });
    if (existing?.status === "ACTIVE") throw new ConflictError("Two-step verification is already on. Turn it off first to enrol a new device.");
    await tx.userMfaFactor.upsert({ where: { userId }, create: { id: randomUUID(), userId, secretCipher: encryptSecret(secret), status: "PENDING" }, update: { secretCipher: encryptSecret(secret), status: "PENDING", lastUsedStep: null } });
  });
  return { secret, otpauthUri: totpFor(secret, accountLabel).toString() };
}

/** Proves possession with a first valid code, activates the factor and returns the recovery codes ONCE. */
export async function confirmEnrollment(userId: string, code: string, workspaceId: string | undefined): Promise<{ recoveryCodes: string[] }> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => randomBytes(5).toString("hex"));
  await db.$transaction(async (tx: Prisma.TransactionClient) => {
    const f = await tx.userMfaFactor.findUnique({ where: { userId } });
    if (!f || f.status !== "PENDING") throw new BadRequestError(MFA_INVALID_TEXT);
    if (!(await claimTotp(tx, userId, decryptSecret(f.secretCipher), code))) throw new BadRequestError(MFA_INVALID_TEXT);
    await tx.userMfaFactor.update({ where: { userId }, data: { status: "ACTIVE", confirmedAt: new Date() } });
    await tx.userRecoveryCode.deleteMany({ where: { userId } });
    await tx.userRecoveryCode.createMany({ data: codes.map((c) => ({ id: randomUUID(), userId, codeHash: sha(c) })) });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_MFA_ENROLLED, workspaceId, actorId: userId, entityType: "user", entityId: userId, visibility: "internal" }, tx as never);
  });
  return { recoveryCodes: codes };
}

/** Turning the factor off requires a current code (or recovery code): a stolen session alone cannot remove it. */
export async function disableMfa(userId: string, input: { code?: string; recoveryCode?: string }, workspaceId: string | undefined): Promise<void> {
  await db.$transaction(async (tx: Prisma.TransactionClient) => {
    const f = await tx.userMfaFactor.findUnique({ where: { userId } });
    if (!f || f.status !== "ACTIVE") throw new BadRequestError(MFA_INVALID_TEXT);
    const ok = input.code ? await claimTotp(tx, userId, decryptSecret(f.secretCipher), input.code) : input.recoveryCode ? await claimRecovery(tx, userId, input.recoveryCode) : false;
    if (!ok) throw new BadRequestError(MFA_INVALID_TEXT);
    await tx.userRecoveryCode.deleteMany({ where: { userId } });
    await tx.userMfaFactor.delete({ where: { userId } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_MFA_DISABLED, workspaceId, actorId: userId, entityType: "user", entityId: userId, visibility: "internal" }, tx as never);
  });
}

export async function createLoginChallenge(userId: string, ctx: { ipAddress: string | null; userAgent: string | null }): Promise<string> {
  const raw = randomBytes(32).toString("hex");
  await db.mfaLoginChallenge.create({ data: { id: randomUUID(), userId, tokenHash: sha(raw), expiresAt: new Date(Date.now() + MFA_CHALLENGE_TTL_MS), ipAddress: ctx.ipAddress, userAgent: ctx.userAgent } });
  return raw;
}

/**
 * Redeems a login challenge with a TOTP or recovery code. The attempt is counted atomically BEFORE the code is checked
 * (so parallel guesses share the cap); success consumes the challenge in the same transaction. Returns the user id; the
 * caller issues the session through the canonical lifecycle with `mfaVerified: true`.
 */
/** Counts one attempt against a live login challenge (shared cap for every second-factor method) and returns its user. */
export async function claimLoginAttempt(challenge: string): Promise<{ userId: string; tokenHash: string }> {
  const tokenHash = sha(challenge);
  const now = new Date();
  const claimed = await db.$queryRaw<Array<{ user_id: string }>>`
    UPDATE mfa_login_challenges SET attempts = attempts + 1
    WHERE token_hash = ${tokenHash} AND used_at IS NULL AND expires_at > ${now} AND attempts < ${MFA_CHALLENGE_MAX_ATTEMPTS}
    RETURNING user_id`;
  if (claimed.length !== 1) throw new UnauthorizedError("Sign in again.");
  return { userId: claimed[0].user_id, tokenHash };
}

export async function completeLoginChallenge(challenge: string, input: { code?: string; recoveryCode?: string }, workspaceId: (userId: string) => Promise<string | undefined>): Promise<{ userId: string; usedRecoveryCode: boolean }> {
  const { userId, tokenHash } = await claimLoginAttempt(challenge);
  const ws = await workspaceId(userId);
  try {
    return await db.$transaction(async (tx: Prisma.TransactionClient) => {
      const f = await tx.userMfaFactor.findUnique({ where: { userId } });
      if (!f || f.status !== "ACTIVE") throw new UnauthorizedError("Sign in again.");
      const viaCode = Boolean(input.code);
      const ok = input.code ? await claimTotp(tx, userId, decryptSecret(f.secretCipher), input.code) : input.recoveryCode ? await claimRecovery(tx, userId, input.recoveryCode) : false;
      if (!ok) throw new BadRequestError(MFA_INVALID_TEXT);
      const used = await tx.mfaLoginChallenge.updateMany({ where: { tokenHash, usedAt: null }, data: { usedAt: new Date() } });
      if (used.count !== 1) throw new UnauthorizedError("Sign in again.");
      await emitAuditEvent({ eventName: viaCode ? AUDIT_EVENTS.USER_MFA_VERIFIED : AUDIT_EVENTS.USER_MFA_RECOVERY_CODE_USED, workspaceId: ws, actorId: userId, entityType: "user", entityId: userId, visibility: "internal" }, tx as never);
      return { userId, usedRecoveryCode: !viaCode };
    });
  } catch (e) {
    if (e instanceof BadRequestError) await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_MFA_VERIFICATION_FAILED, workspaceId: ws, actorId: userId, entityType: "user", entityId: userId, visibility: "internal" }).catch(() => undefined);
    throw e;
  }
}

/**
 * Owner-controlled recovery: a workspace owner removes a non-owner member's second factor (TOTP + passkeys + recovery
 * codes) when the member has lost every device, and revokes that member's sessions so they must sign in again and
 * re-enrol. Fails closed: only an active workspace owner, never for self or another owner (an owner recovers with their
 * own recovery code), target must be an active member. Idempotent (nothing to remove still revokes sessions and audits).
 */
export async function resetMemberMfaFactor(workspaceId: string, ownerId: string, targetUserId: string): Promise<{ factorRemoved: boolean; passkeysRevoked: number; sessionsRevoked: number }> {
  if (ownerId === targetUserId) throw new BadRequestError("Use your own recovery code to reset your own second factor");
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const [actor, target] = await Promise.all([
      tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: ownerId } }, select: { role: true, isActive: true, suspendedAt: true, offboardedAt: true } }),
      tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: targetUserId } }, select: { role: true, isActive: true, suspendedAt: true, offboardedAt: true } }),
    ]);
    if (!actor || !actor.isActive || actor.suspendedAt || actor.offboardedAt || actor.role !== "owner") throw new UnauthorizedError("Only the workspace owner can reset a member's second factor");
    if (!target || !target.isActive) throw new BadRequestError("Member not found");
    if (target.role === "owner") throw new BadRequestError("An owner's second factor cannot be reset by another account");
    const factor = await tx.userMfaFactor.deleteMany({ where: { userId: targetUserId } });
    await tx.userRecoveryCode.deleteMany({ where: { userId: targetUserId } });
    const passkeys = await tx.userPasskey.updateMany({ where: { userId: targetUserId, revokedAt: null }, data: { revokedAt: new Date() } });
    const sessions = await tx.session.updateMany({ where: { userId: targetUserId, revokedAt: null }, data: { revokedAt: new Date() } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_MFA_RESET_BY_OWNER, workspaceId, actorId: ownerId, entityType: "user", entityId: targetUserId, visibility: "internal", payload: { factorRemoved: factor.count > 0, passkeysRevoked: passkeys.count, sessionsRevoked: sessions.count } } as never, tx as never);
    return { factorRemoved: factor.count > 0, passkeysRevoked: passkeys.count, sessionsRevoked: sessions.count };
  });
}
