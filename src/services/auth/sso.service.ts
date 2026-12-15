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
import { createLocalJWKSet, jwtVerify, type JWTVerifyGetKey, type JSONWebKeySet } from "jose";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError, ConflictError, NotFoundError, UnauthorizedError } from "@/infra/errors";
import { safeFetch } from "@/infra/safe-fetch";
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
export interface SsoDeps { fetch: typeof fetch; keys: (jwksUri: string) => Promise<JWTVerifyGetKey>; now: () => Date }
/** All outbound requests (discovery, token, JWKS) go through the SSRF-guarded fetch; the JWKS is fetched with it too, never by the JOSE library itself. */
const defaultDeps = (): SsoDeps => ({ fetch: safeFetch as typeof fetch, keys: async (u) => createLocalJWKSet((await (await safeFetch(u)).json()) as JSONWebKeySet), now: () => new Date() });
const configBindingOf = (issuer: string, clientId: string) => sha(`${issuer}|${clientId}`);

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

export async function saveSsoConfig(workspaceId: string, actorId: string, input: unknown, deps: Pick<SsoDeps, "fetch"> = { fetch: safeFetch as typeof fetch }) {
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
    await tx.ssoLoginState.deleteMany({ where: { workspaceId, usedAt: null } }); // any config change invalidates in-flight sign-ins
    await emitAuditEvent({ eventName: AUDIT_EVENTS.SSO_CONFIG_CHANGED, workspaceId, actorId, entityType: "workspace_sso_config", entityId: row.id, payload: { enabled: row.enabled, issuer: row.issuer }, visibility: "internal" }, tx as never);
    return { issuer: row.issuer, clientId: row.clientId, enabled: row.enabled };
  });
}

export async function getSsoConfig(workspaceId: string, actorId: string) {
  await requireManager(db, workspaceId, actorId);
  const row = await db.workspaceSsoConfig.findUnique({ where: { workspaceId }, select: { issuer: true, clientId: true, enabled: true } });
  return (row ?? null) as { issuer: string; clientId: string; enabled: boolean } | null;
}

/**
 * Step 1: returns the IdP authorization URL (PKCE S256, state, nonce) and a random browser-binding token that the route
 * stores in an httpOnly cookie. `linkUserId` (set only by the authenticated link route) turns the transaction into an
 * identity-link for that signed-in member. Unknown workspace / disabled SSO are indistinguishable.
 */
export async function beginSso(workspaceSlug: string, redirectUri: string, opts: { linkUserId?: string } = {}, injected?: Partial<SsoDeps>): Promise<{ url: string; browserToken: string }> {
  const deps = { ...defaultDeps(), ...injected };
  const ws = await db.workspace.findUnique({ where: { slug: workspaceSlug }, select: { id: true } });
  const cfg = ws ? await db.workspaceSsoConfig.findUnique({ where: { workspaceId: ws.id } }) : null;
  if (!ws || !cfg?.enabled) throw new NotFoundError("Single sign-on", workspaceSlug);
  if (opts.linkUserId && !(await db.workspaceMembership.findFirst({ where: { workspaceId: ws.id, userId: opts.linkUserId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true } }))) throw new NotFoundError("Single sign-on", workspaceSlug);
  const d = await discover(cfg.issuer, deps.fetch);
  const state = b64u(randomBytes(32)), nonce = b64u(randomBytes(24)), verifier = b64u(randomBytes(48)), browserToken = b64u(randomBytes(32));
  await db.ssoLoginState.create({ data: { id: randomUUID(), workspaceId: ws.id, stateHash: sha(state), nonce, codeVerifierEnc: encryptSecret(verifier), browserBindingHash: sha(browserToken), configBinding: configBindingOf(cfg.issuer, cfg.clientId), linkUserId: opts.linkUserId ?? null, expiresAt: new Date(deps.now().getTime() + SSO_STATE_TTL_MS) } });
  const u = new URL(d.authorization_endpoint);
  u.search = new URLSearchParams({ response_type: "code", client_id: cfg.clientId, redirect_uri: redirectUri, scope: "openid email", state, nonce, code_challenge: b64u(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256" }).toString();
  return { url: u.toString(), browserToken };
}

export interface SsoResult { userId: string; workspaceId: string; mode: "login" | "linked" }

/**
 * Step 2. Login mode signs in ONLY a member who earlier bound this exact (issuer, subject) themselves; email is never an
 * identity key. Link mode (started by a signed-in member) binds the IdP subject to that member after the IdP asserts the
 * same verified email, and issues no session. Any problem -> one generic UnauthorizedError (audited).
 */
export async function completeSso(state: string, code: string, redirectUri: string, browserToken: string, issParam: string | null, injected?: Partial<SsoDeps>): Promise<SsoResult> {
  const deps = { ...defaultDeps(), ...injected };
  const fail = async (workspaceId: string | undefined, why: string): Promise<never> => {
    await emitAuditEvent({ eventName: AUDIT_EVENTS.SSO_LOGIN_FAILED, workspaceId, actorId: undefined, entityType: "workspace", entityId: workspaceId ?? "unknown", payload: { reason: why }, visibility: "internal" }).catch(() => undefined);
    throw new UnauthorizedError(SSO_FAILED_TEXT);
  };
  if (!state || !code || !browserToken) return fail(undefined, "missing_parameters");
  const row = await db.ssoLoginState.findUnique({ where: { stateHash: sha(state) } });
  if (!row) return fail(undefined, "unknown_state");
  const claimed = await db.ssoLoginState.updateMany({ where: { id: row.id, usedAt: null, expiresAt: { gt: deps.now() }, browserBindingHash: sha(browserToken) }, data: { usedAt: deps.now() } });
  if (claimed.count !== 1) return fail(row.workspaceId, "state_used_expired_or_wrong_browser");
  const cfg = await db.workspaceSsoConfig.findUnique({ where: { workspaceId: row.workspaceId } });
  if (!cfg?.enabled) return fail(row.workspaceId, "sso_disabled");
  if (row.configBinding !== configBindingOf(cfg.issuer, cfg.clientId)) return fail(row.workspaceId, "configuration_changed");
  if (issParam !== null && issParam !== cfg.issuer && issParam !== cfg.issuer.replace(/\/$/, "")) return fail(row.workspaceId, "issuer_mix_up"); // RFC 9207
  let subject: string; let email: string;
  try {
    const d = await discover(cfg.issuer, deps.fetch);
    // Outbound OIDC code exchange (server-to-provider, RFC 6749 §4.1.3) -- not an operator mutation, so no UI mutation hook applies.
    const tokenRequest: RequestInit = {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: cfg.clientId, client_secret: decryptSecret(cfg.clientSecretEnc), code_verifier: decryptSecret(row.codeVerifierEnc) }).toString(),
    };
    const tokenRes = await deps.fetch(d.token_endpoint, tokenRequest);
    if (!tokenRes.ok) return fail(row.workspaceId, "token_exchange_failed");
    const idToken = ((await tokenRes.json()) as { id_token?: unknown }).id_token;
    if (typeof idToken !== "string") return fail(row.workspaceId, "no_id_token");
    const { payload } = await jwtVerify(idToken, await deps.keys(d.jwks_uri), { issuer: d.issuer, audience: cfg.clientId, algorithms: ["RS256", "ES256", "PS256"], clockTolerance: 30, requiredClaims: ["iss", "aud", "exp", "iat", "sub", "nonce"] });
    if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== cfg.clientId) return fail(row.workspaceId, "azp_mismatch");
    if (payload.nonce !== row.nonce) return fail(row.workspaceId, "nonce_mismatch");
    if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 255) return fail(row.workspaceId, "bad_subject");
    subject = payload.sub;
    email = typeof payload.email === "string" && payload.email_verified === true ? payload.email.trim().toLowerCase() : "";
  } catch (e) {
    if (e instanceof UnauthorizedError) throw e;
    return fail(row.workspaceId, "verification_failed");
  }
  const activeMember = (userId: string) => db.workspaceMembership.findFirst({ where: { workspaceId: row.workspaceId, userId, isActive: true, suspendedAt: null, offboardedAt: null, user: { isActive: true } }, select: { id: true } });
  if (row.linkUserId) {
    const user = await db.user.findUnique({ where: { id: row.linkUserId }, select: { id: true, email: true } });
    if (!user || !email || user.email.toLowerCase() !== email || !(await activeMember(user.id))) return fail(row.workspaceId, "link_refused");
    try {
      await db.$transaction(async (tx: Prisma.TransactionClient) => {
        await tx.userSsoIdentity.deleteMany({ where: { workspaceId: row.workspaceId, userId: user.id, issuer: cfg.issuer } }); // re-linking replaces this member's binding at this issuer
        await tx.userSsoIdentity.create({ data: { id: randomUUID(), workspaceId: row.workspaceId, userId: user.id, issuer: cfg.issuer, subject } });
        await emitAuditEvent({ eventName: AUDIT_EVENTS.SSO_IDENTITY_LINKED, workspaceId: row.workspaceId, actorId: user.id, entityType: "user", entityId: user.id, visibility: "internal" }, tx as never);
      });
    } catch (e) {
      if (e instanceof ConflictError) throw e;
      return fail(row.workspaceId, "subject_already_bound");
    }
    return { userId: user.id, workspaceId: row.workspaceId, mode: "linked" };
  }
  const ident = await db.userSsoIdentity.findUnique({ where: { workspaceId_issuer_subject: { workspaceId: row.workspaceId, issuer: cfg.issuer, subject } }, select: { id: true, userId: true } });
  if (!ident || !(await activeMember(ident.userId))) return fail(row.workspaceId, "identity_not_bound_or_not_active");
  await db.userSsoIdentity.update({ where: { id: ident.id }, data: { lastLoginAt: deps.now() } });
  await emitAuditEvent({ eventName: AUDIT_EVENTS.SSO_LOGIN_SUCCEEDED, workspaceId: row.workspaceId, actorId: ident.userId, entityType: "user", entityId: ident.userId, visibility: "internal" });
  return { userId: ident.userId, workspaceId: row.workspaceId, mode: "login" };
}
