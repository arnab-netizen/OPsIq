/**
 * WebAuthn passkeys — the phishing-resistant second factor. The credential is bound to this site's origin by the
 * authenticator, so a look-alike page cannot obtain a usable assertion. User verification is REQUIRED (PIN/biometric),
 * so a passkey proves both possession and the person. Ceremony challenges are single-use and short-lived; the assertion
 * counter is advanced atomically (a replayed or cloned authenticator is refused). Only the public key is stored.
 * Uses @simplewebauthn/server (MIT).
 */
import { createHash, randomUUID } from "node:crypto";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod/v4";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { getConfig } from "@/lib/config";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, ConflictError, UnauthorizedError } from "@/infra/errors";
import { claimLoginAttempt } from "@/services/auth/mfa.service";

export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_PASSKEYS_PER_USER = 10;
export const PASSKEY_INVALID_TEXT = "That passkey could not be verified. Try again or use another method.";
const RP_NAME = "OpsIQ";

export const passkeyNameSchema = z.string().trim().min(1).max(60);
/** The browser response is verified cryptographically; this only bounds shape and size before it reaches the library. */
export const webauthnResponseSchema = z.object({ id: z.string().min(1).max(1024), rawId: z.string().min(1).max(1024), type: z.literal("public-key"), response: z.record(z.string(), z.unknown()), clientExtensionResults: z.record(z.string(), z.unknown()).optional(), authenticatorAttachment: z.string().optional() }).passthrough();

export function passkeyRp(): { rpID: string; origin: string } {
  const u = new URL(getConfig().NEXT_PUBLIC_APP_URL);
  return { rpID: u.hostname, origin: u.origin };
}

async function storeChallenge(userId: string, purpose: "REGISTER" | "LOGIN", challenge: string, bindingHash?: string): Promise<void> {
  await db.passkeyChallenge.create({ data: { id: randomUUID(), userId, purpose, challenge, bindingHash: bindingHash ?? null, expiresAt: new Date(Date.now() + PASSKEY_CHALLENGE_TTL_MS) } });
}

/** The challenge the authenticator actually signed (from clientDataJSON), or null when unreadable. */
function signedChallenge(response: { response: { clientDataJSON?: unknown } }): string | null {
  try {
    const raw = response.response.clientDataJSON;
    if (typeof raw !== "string") return null;
    const c = (JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { challenge?: unknown }).challenge;
    return typeof c === "string" && c.length > 0 ? c : null;
  } catch { return null; }
}

/**
 * Atomically consumes the EXACT live challenge the authenticator signed (single use, unexpired, same user and purpose,
 * and for LOGIN the same MFA login challenge). Concurrent ceremonies (two tabs / two devices) therefore never consume
 * or invalidate each other's challenge; a replayed or foreign challenge consumes nothing.
 */
async function consumeChallenge(tx: Prisma.TransactionClient | typeof db, userId: string, purpose: "REGISTER" | "LOGIN", challenge: string | null, bindingHash?: string): Promise<boolean> {
  if (!challenge) return false;
  const res = await tx.passkeyChallenge.updateMany({ where: { userId, purpose, challenge, usedAt: null, expiresAt: { gt: new Date() }, ...(bindingHash ? { bindingHash } : {}) }, data: { usedAt: new Date() } });
  return res.count === 1;
}

export async function beginRegistration(userId: string, accountLabel: string) {
  const existing = await db.userPasskey.findMany({ where: { userId, revokedAt: null }, select: { credentialId: true, transports: true } });
  if (existing.length >= MAX_PASSKEYS_PER_USER) throw new ConflictError("You have reached the passkey limit. Remove one first.");
  const { rpID } = passkeyRp();
  const options = await generateRegistrationOptions({
    rpName: RP_NAME, rpID, userName: accountLabel, userID: new TextEncoder().encode(userId), attestationType: "none",
    excludeCredentials: existing.map((c: { credentialId: string; transports: string[] }) => ({ id: c.credentialId, transports: c.transports as AuthenticatorTransport[] })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  await storeChallenge(userId, "REGISTER", options.challenge);
  return options;
}

export async function finishRegistration(userId: string, response: unknown, name: string, workspaceId: string | undefined): Promise<{ id: string; name: string }> {
  const parsed = webauthnResponseSchema.parse(response) as unknown as RegistrationResponseJSON;
  const label = passkeyNameSchema.parse(name);
  const challenge = signedChallenge(parsed as never);
  if (!(await consumeChallenge(db, userId, "REGISTER", challenge))) throw new BadRequestError(PASSKEY_INVALID_TEXT);
  const { rpID, origin } = passkeyRp();
  let info;
  try { info = await verifyRegistrationResponse({ response: parsed, expectedChallenge: challenge as string, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }); }
  catch { throw new BadRequestError(PASSKEY_INVALID_TEXT); }
  if (!info.verified || !info.registrationInfo) throw new BadRequestError(PASSKEY_INVALID_TEXT);
  const { credential, credentialDeviceType, credentialBackedUp } = info.registrationInfo;
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    if ((await tx.userPasskey.count({ where: { userId, revokedAt: null } })) >= MAX_PASSKEYS_PER_USER) throw new ConflictError("You have reached the passkey limit. Remove one first.");
    if (await tx.userPasskey.findUnique({ where: { credentialId: credential.id }, select: { id: true } })) throw new ConflictError("That passkey is already registered.");
    const row = await tx.userPasskey.create({ data: { id: randomUUID(), userId, credentialId: credential.id, publicKey: Buffer.from(credential.publicKey), counter: credential.counter, transports: (credential.transports ?? []) as string[], deviceType: credentialDeviceType, backedUp: credentialBackedUp, name: label } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_PASSKEY_REGISTERED, workspaceId, actorId: userId, entityType: "user_passkey", entityId: row.id, visibility: "internal" }, tx as never);
    return { id: row.id, name: row.name };
  });
}

export async function listPasskeys(userId: string) {
  const rows = await db.userPasskey.findMany({ where: { userId, revokedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, createdAt: true, lastUsedAt: true, backedUp: true } });
  return rows as Array<{ id: string; name: string; createdAt: Date; lastUsedAt: Date | null; backedUp: boolean }>;
}

/** Retires a credential (never deletes the row). Idempotent; another user's id behaves like an unknown one. */
export async function revokePasskey(userId: string, passkeyId: string, workspaceId: string | undefined): Promise<{ revoked: boolean }> {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const res = await tx.userPasskey.updateMany({ where: { id: passkeyId, userId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (res.count === 0) return { revoked: false };
    await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_PASSKEY_REVOKED, workspaceId, actorId: userId, entityType: "user_passkey", entityId: passkeyId, visibility: "internal" }, tx as never);
    return { revoked: true };
  });
}

/** Second step of sign-in, part 1: assertion options for a live login challenge. Does not count an attempt. */
export async function beginLoginAssertion(loginChallenge: string) {
  const tokenHash = createHash("sha256").update(loginChallenge).digest("hex");
  const ch = await db.mfaLoginChallenge.findFirst({ where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } }, select: { userId: true, attempts: true } });
  if (!ch) throw new UnauthorizedError("Sign in again.");
  const creds = await db.userPasskey.findMany({ where: { userId: ch.userId, revokedAt: null }, select: { credentialId: true, transports: true } });
  if (creds.length === 0) throw new UnauthorizedError("Sign in again.");
  const { rpID } = passkeyRp();
  const options = await generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: creds.map((c: { credentialId: string; transports: string[] }) => ({ id: c.credentialId, transports: c.transports as AuthenticatorTransport[] })) });
  await storeChallenge(ch.userId, "LOGIN", options.challenge, tokenHash);
  return options;
}

/**
 * Second step of sign-in, part 2. The attempt is counted first (shared cap with the other methods); the ceremony
 * challenge, the login challenge and the credential counter are all consumed atomically on success. Returns the user id;
 * the caller issues the session through the canonical lifecycle with `mfaVerified: true`.
 */
export async function completeLoginWithPasskey(loginChallenge: string, response: unknown, workspaceId: (userId: string) => Promise<string | undefined>): Promise<{ userId: string }> {
  const parsed = webauthnResponseSchema.parse(response) as unknown as AuthenticationResponseJSON;
  const { userId, tokenHash } = await claimLoginAttempt(loginChallenge);
  const ws = await workspaceId(userId);
  const fail = async (): Promise<never> => {
    await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_PASSKEY_VERIFICATION_FAILED, workspaceId: ws, actorId: userId, entityType: "user", entityId: userId, visibility: "internal" }).catch(() => undefined);
    throw new BadRequestError(PASSKEY_INVALID_TEXT);
  };
  const expected = signedChallenge(parsed as never);
  if (!(await consumeChallenge(db, userId, "LOGIN", expected, tokenHash)) || !expected) return fail();
  const cred = await db.userPasskey.findFirst({ where: { credentialId: parsed.id, userId, revokedAt: null } });
  if (!cred) return fail();
  const { rpID, origin } = passkeyRp();
  let verified: { verified: boolean; authenticationInfo: { newCounter: number } };
  try {
    verified = await verifyAuthenticationResponse({ response: parsed, expectedChallenge: expected, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true, credential: { id: cred.credentialId, publicKey: new Uint8Array(cred.publicKey), counter: cred.counter, transports: cred.transports as AuthenticatorTransport[] } });
  } catch { return fail(); }
  if (!verified.verified) return fail();
  const newCounter = verified.authenticationInfo.newCounter;
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    // Counter must move forward (clone/replay detection); authenticators that never count stay at 0 and are accepted once per challenge.
    const advanced = await tx.userPasskey.updateMany({ where: { id: cred.id, revokedAt: null, OR: [{ counter: { lt: newCounter } }, ...(newCounter === 0 ? [{ counter: 0 }] : [])] }, data: { counter: newCounter, lastUsedAt: new Date() } });
    if (advanced.count !== 1) throw new BadRequestError(PASSKEY_INVALID_TEXT);
    const used = await tx.mfaLoginChallenge.updateMany({ where: { tokenHash, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw new UnauthorizedError("Sign in again.");
    await emitAuditEvent({ eventName: AUDIT_EVENTS.USER_PASSKEY_VERIFIED, workspaceId: ws, actorId: userId, entityType: "user_passkey", entityId: cred.id, visibility: "internal" }, tx as never);
    return { userId };
  });
}
