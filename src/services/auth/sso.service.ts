/**
 * Per-workspace OIDC single sign-on (authorization-code flow + PKCE, confidential client).
 *
 * Scope is deliberately narrow: SSO signs in an EXISTING, active member of the workspace whose verified IdP email matches
 * their OpsIQ account. It never creates accounts, never changes roles/memberships and never replaces the invitation flow.
 * Disabled until an owner/admin enables it. State, nonce and PKCE are single-use; the ID token is verified (signature via
 * the issuer's JWKS, iss, aud, exp, nonce, email_verified) with `jose`. The session is issued WITHOUT an MFA assurance
 * claim (the IdP's authentication strength is not asserted). Every refusal returns one generic failure to the caller.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, NotFoundError, UnauthorizedError } from "@/infra/errors";
import { assertCanInviteMembers } from "@/services/auth/workspace-invite-policy";
import { encryptSecret, decryptSecret } from "@/services/auth/mfa.service";

export const SSO_STATE_TTL_MS = 10 * 60_000;
export const SSO_FAILED_TEXT = "Single sign-on could not be completed. Try again or sign in another way.";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const b64u = (b: Buffer) => b.toString("base64url");

export const ssoConfigSchema = z.object({
  issuer: z.string().trim().url().max(300),
  clientId: z.string().trim().min(1).max(300),
  clientSecret: z.string().min(1).max(1000),
  enabled: z.boolean().default(true),
});

interface Discovery { authorization_endpoint: string; token_endpoint: string; jwks_uri: string; issuer: string }
export interface SsoDeps { fetch: typeof fetch; keys: (jwksUri: string) => JWTVerifyGetKey; now: () => Date }
const defaultDeps = (): SsoDeps => ({ fetch, keys: (u) => createRemoteJWKSet(new URL(u)), now: () => new Date() });

/** https only (http is accepted solely for loopback issuers, so a local IdP can be tested). */
function assertIssuerUrl(issuer: string): void {
  const u = new URL(issuer);
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback && process.env.NODE_ENV !== "production")) throw new BadRequestError("The identity provider address must use https.");
}

async function discover(issuer: string, f: typeof fetch): Promise<Discovery> {
  const res = await f(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`, { headers: { accept: "application/json" } });
  if (!res.ok) throw new BadRequestError("The identity provider could not be reached.");
  const d = (await res.json()) as Partial<Discovery>;
  if (!d.authorization_endpoint || !d.token_endpoint || !d.jwks_uri || (d.issuer !== issuer.replace(/\/$/, "") && d.issuer !== issuer)) throw new BadRequestError("The identity provider returned an invalid configuration.");
  return d as Discovery;
}

async function requireManager(tx: Prisma.TransactionClient | typeof db, workspaceId: string, actorId: string): Promise<void> {
  assertCanInviteMembers(await tx.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, select: { role: true, isActive: true } }));
}

export async function saveSsoConfig(workspaceId: string, actorId: string, input: unknown, deps: Pick<SsoDeps, "fetch"> = { fetch }) {
  const c = ssoConfigSchema.parse(input);
  assertIssuerUrl(c.issuer);
  await requireManager(db, workspaceId, actorId);
  await discover(c.issuer, deps.fetch); // refuse a config that cannot work
  const enc = encryptSecret(c.clientSecret);
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await requireManager(tx, workspaceId, actorId);
    const row = await tx.workspaceSsoConfig.upsert({
      where: { workspaceId },
      create: { id: randomUUID(), workspaceId, issuer: c.issuer, clientId: c.clientId, clientSecretEnc: enc, enabled: c.enabled, createdById: actorId },
      update: { issuer: c.issuer, clientId: c.clientId, clientSecretEnc: enc, enabled: c.enabled },
    });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.SSO_CONFIG_CHANGED, workspaceId, actorId, entityType: "workspace_sso_config", entityId: row.id, payload: { enabled: row.enabled, issuer: row.issuer }, visibility: "internal" }, tx as never);
    return { issuer: row.issuer, clientId: row.clientId, enabled: row.enabled };
  });
}

export async function getSsoConfig(workspaceId: string, actorId: string) {
  await requireManager(db, workspaceId, actorId);
  const row = await db.workspaceSsoConfig.findUnique({ where: { workspaceId }, select: { issuer: true, clientId: true, enabled: true } });
  return (row ?? null) as { issuer: string; clientId: string; enabled: boolean } | null;
}

/** Step 1: returns the IdP authorization URL (PKCE S256, state, nonce). Unknown workspace / disabled SSO are indistinguishable. */
export async function beginSso(workspaceSlug: string, redirectUri: string, injected?: Partial<SsoDeps>): Promise<string> {
  const deps = { ...defaultDeps(), ...injected };
  const ws = await db.workspace.findUnique({ where: { slug: workspaceSlug }, select: { id: true } });
  const cfg = ws ? await db.workspaceSsoConfig.findUnique({ where: { workspaceId: ws.id } }) : null;
  if (!ws || !cfg?.enabled) throw new NotFoundError("Single sign-on", workspaceSlug);
  const d = await discover(cfg.issuer, deps.fetch);
  const state = b64u(randomBytes(32)), nonce = b64u(randomBytes(24)), verifier = b64u(randomBytes(48));
  await db.ssoLoginState.create({ data: { id: randomUUID(), workspaceId: ws.id, stateHash: sha(state), nonce, codeVerifierEnc: encryptSecret(verifier), expiresAt: new Date(deps.now().getTime() + SSO_STATE_TTL_MS) } });
  const u = new URL(d.authorization_endpoint);
  u.search = new URLSearchParams({ response_type: "code", client_id: cfg.clientId, redirect_uri: redirectUri, scope: "openid email", state, nonce, code_challenge: b64u(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256" }).toString();
  return u.toString();
}

/** Step 2: verifies the callback and returns the member to sign in. Any problem -> one generic UnauthorizedError (audited). */
export async function completeSso(state: string, code: string, redirectUri: string, injected?: Partial<SsoDeps>): Promise<{ userId: string; workspaceId: string }> {
  const deps = { ...defaultDeps(), ...injected };
  const fail = async (workspaceId: string | undefined, why: string): Promise<never> => {
    await emitAuditEvent({ eventName: AUDIT_EVENTS.SSO_LOGIN_FAILED, workspaceId, actorId: undefined, entityType: "workspace", entityId: workspaceId ?? "unknown", payload: { reason: why }, visibility: "internal" }).catch(() => undefined);
    throw new UnauthorizedError(SSO_FAILED_TEXT);
  };
  if (!state || !code) return fail(undefined, "missing_parameters");
  const row = await db.ssoLoginState.findUnique({ where: { stateHash: sha(state) } });
  if (!row) return fail(undefined, "unknown_state");
  const claimed = await db.ssoLoginState.updateMany({ where: { id: row.id, usedAt: null, expiresAt: { gt: deps.now() } }, data: { usedAt: deps.now() } });
  if (claimed.count !== 1) return fail(row.workspaceId, "state_used_or_expired");
  const cfg = await db.workspaceSsoConfig.findUnique({ where: { workspaceId: row.workspaceId } });
  if (!cfg?.enabled) return fail(row.workspaceId, "sso_disabled");
  let email: string;
  try {
    const d = await discover(cfg.issuer, deps.fetch);
    const tokenRes = await deps.fetch(d.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: cfg.clientId, client_secret: decryptSecret(cfg.clientSecretEnc), code_verifier: decryptSecret(row.codeVerifierEnc) }).toString() });
    if (!tokenRes.ok) return fail(row.workspaceId, "token_exchange_failed");
    const idToken = ((await tokenRes.json()) as { id_token?: unknown }).id_token;
    if (typeof idToken !== "string") return fail(row.workspaceId, "no_id_token");
    const { payload } = await jwtVerify(idToken, deps.keys(d.jwks_uri), { issuer: d.issuer, audience: cfg.clientId, algorithms: ["RS256", "ES256", "PS256"], clockTolerance: 30 });
    if (payload.nonce !== row.nonce) return fail(row.workspaceId, "nonce_mismatch");
    if (payload.email_verified !== true || typeof payload.email !== "string") return fail(row.workspaceId, "email_not_verified");
    email = payload.email.trim().toLowerCase();
  } catch (e) {
    if (e instanceof UnauthorizedError) throw e;
    return fail(row.workspaceId, "verification_failed");
  }
  const user = await db.user.findUnique({ where: { email }, select: { id: true, isActive: true } });
  const m = user?.isActive ? await db.workspaceMembership.findFirst({ where: { workspaceId: row.workspaceId, userId: user.id, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true } }) : null;
  if (!user || !m) return fail(row.workspaceId, "not_an_active_member");
  await emitAuditEvent({ eventName: AUDIT_EVENTS.SSO_LOGIN_SUCCEEDED, workspaceId: row.workspaceId, actorId: user.id, entityType: "user", entityId: user.id, visibility: "internal" });
  return { userId: user.id, workspaceId: row.workspaceId };
}
