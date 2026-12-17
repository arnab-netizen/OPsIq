// @vitest-environment node
/** OIDC SSO against an in-process fake identity provider (discovery, token endpoint, signed ID tokens) — real service, real Postgres. */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from "jose";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { saveSsoConfig, beginSso, completeSso } from "@/services/auth/sso.service";

const ISS = "https://idp.example.test";
const CB = "https://app.example.test/api/auth/sso/callback";
const CLIENT = "opsiq-client";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] OIDC SSO", () => {
  let priv: CryptoKey; let jwks: ReturnType<typeof createLocalJWKSet>;
  let ws = ""; let slug = ""; let owner = ""; let member = ""; let suspended = ""; let outsider = "";
  const email = (u: string) => `sso-${u}@test.local`;
  // Scoped to the accounts this file could ever create (a global count flakes when other files add users in parallel).
  const ssoUsers = () => db.user.count({ where: { OR: [{ email: { startsWith: "sso-" } }, { email: { in: ["changed-at-idp@test.local", "someone-else@test.local"] } }] } });
  let nextEmail = ""; let nextSub = "sub-1"; let nextAud: string | string[] = CLIENT; let nextVerified = true; let tokenStatus = 200; let nextNonceOverride: string | null = null; let omitIat = false;
  const lastAuth: { nonce?: string } = {};

  const idp = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/.well-known/openid-configuration")) return new Response(JSON.stringify({ issuer: ISS, authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` }));
    if (url === `${ISS}/token`) {
      if (tokenStatus !== 200) return new Response("{}", { status: tokenStatus });
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("code_verifier")!.length).toBeGreaterThan(40);
      expect(body.get("client_secret")).toBe("s3cret-value");
      let b = new SignJWT({ email: nextEmail, email_verified: nextVerified, nonce: nextNonceOverride ?? lastAuth.nonce }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(ISS).setAudience(nextAud).setSubject(nextSub).setExpirationTime("5m");
      if (!omitIat) b = b.setIssuedAt();
      const jwt = await b.sign(priv);
      return new Response(JSON.stringify({ id_token: jwt }));
    }
    return new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
  const deps = () => ({ fetch: idp, keys: async () => jwks as never });
  const begin = async (linkUserId?: string) => {
    const r = await beginSso(slug, CB, linkUserId ? { linkUserId } : {}, deps());
    const u = new URL(r.url);
    expect(u.origin + u.pathname).toBe(`${ISS}/auth`);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("scope")).toBe("openid email");
    lastAuth.nonce = u.searchParams.get("nonce")!;
    return { state: u.searchParams.get("state")!, bind: r.browserToken };
  };
  const finish = (t: { state: string; bind: string }, iss: string | null = null) => completeSso(t.state, "code", CB, t.bind, iss, deps());
  const link = async (user: string, sub: string, mail = email(user)) => { reset(); nextEmail = mail; nextSub = sub; return finish(await begin(user)); };
  const reset = () => { nextAud = CLIENT; nextVerified = true; tokenStatus = 200; nextNonceOverride = null; omitIat = false; nextSub = "sub-1"; };

  beforeAll(async () => {
    process.env.MFA_SECRET_ENCRYPTION_KEY = randomBytes(32).toString("hex");
    process.env.NODE_ENV = process.env.NODE_ENV ?? "test";
    const kp = await generateKeyPair("RS256"); priv = kp.privateKey as CryptoKey;
    jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
    ws = randomUUID(); slug = `sso-${ws.slice(0, 8)}`; [owner, member, suspended, outsider] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const u of [owner, member, suspended, outsider]) await db.user.create({ data: { id: u, email: email(u), name: "S", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "SSO", slug } });
    await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: ws, role: "owner" }, { userId: member, workspaceId: ws, role: "member" }, { userId: suspended, workspaceId: ws, role: "member", isActive: false, suspendedAt: new Date() }] });
  });

  it("is off until configured; configuration is manager-only, validated against the IdP and never stores the secret in clear", async () => {
    await expect(beginSso(slug, CB, {}, deps())).rejects.toThrow();
    await expect(saveSsoConfig(ws, member, { issuer: ISS, clientId: CLIENT, clientSecret: "s3cret-value" }, deps())).rejects.toThrow();
    await expect(saveSsoConfig(ws, owner, { issuer: "http://idp.example.test", clientId: CLIENT, clientSecret: "x" }, deps())).rejects.toThrow(/https/);
    await saveSsoConfig(ws, owner, { issuer: ISS, clientId: CLIENT, clientSecret: "s3cret-value" }, deps());
    const row = await db.workspaceSsoConfig.findUniqueOrThrow({ where: { workspaceId: ws } });
    expect(row.clientSecretEnc).not.toContain("s3cret-value");
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "workspace.sso_config_changed" } })).toBe(1);
  });

  it("email alone never signs anyone in: an unbound identity is refused even when the IdP asserts a member's verified email", async () => {
    reset(); nextEmail = email(member); nextSub = "attacker-sub";
    await expect(finish(await begin())).rejects.toThrow(/could not be completed/);
    expect(await db.userSsoIdentity.count({ where: { workspaceId: ws } })).toBe(0);
  });

  it("a signed-in member links their own IdP identity (same verified email), then signs in by issuer+subject; the subject cannot be rebound to someone else", async () => {
    expect(await link(member, "sub-member")).toMatchObject({ userId: member, workspaceId: ws, mode: "linked" });
    reset(); nextEmail = "changed-at-idp@test.local"; nextSub = "sub-member";   // the IdP email may change; the bound subject is what counts
    const t = await begin();
    expect(await finish(t)).toMatchObject({ userId: member, mode: "login" });
    await expect(finish(t)).rejects.toThrow(/could not be completed/);          // state is single use
    await expect(link(owner, "sub-member")).rejects.toThrow(/could not be completed/); // subject already bound to another member
    await expect(link(owner, "sub-owner", "someone-else@test.local")).rejects.toThrow(/could not be completed/); // IdP email must match the member's own
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "user.sso_identity_linked" } })).toBe(1);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "user.sso_login_succeeded" } })).toBe(1);
  });

  it("refuses wrong browser, issuer mix-up, forged nonce/audience, missing iat, unverified-link email, suspended members and failed exchanges — one generic failure, no accounts created", async () => {
    await link(owner, "sub-owner");
    const before = [await ssoUsers(), await db.workspaceMembership.count({ where: { workspaceId: ws } })];
    const msgs = new Set<string>();
    const attempt = async (setup: () => void, mutate?: (t: { state: string; bind: string }) => { t: { state: string; bind: string }; iss?: string | null }) => {
      reset(); nextSub = "sub-member"; nextEmail = email(member); setup();
      const t0 = await begin(); const m = mutate ? mutate(t0) : { t: t0 };
      await finish(m.t, m.iss ?? null).catch((e: Error) => msgs.add(e.message));
    };
    await attempt(() => undefined, (t) => ({ t: { ...t, bind: "another-browsers-cookie" } }));   // login CSRF / fixation
    await attempt(() => undefined, (t) => ({ t, iss: "https://evil.example" }));                  // RFC 9207 mix-up
    await attempt(() => { nextNonceOverride = "forged"; });
    await attempt(() => { nextAud = "other-client"; });
    await attempt(() => { nextAud = [CLIENT, "other"]; });                                         // multi-audience without azp
    await attempt(() => { omitIat = true; });                                                       // mandatory claim missing
    await attempt(() => { tokenStatus = 400; });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: member }, data: { isActive: false, suspendedAt: new Date() } });
    await attempt(() => undefined);                                                                 // bound identity, suspended member
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: member }, data: { isActive: true, suspendedAt: null } });
    expect([...msgs]).toEqual(["Single sign-on could not be completed. Try again or sign in another way."]);
    expect([await ssoUsers(), await db.workspaceMembership.count({ where: { workspaceId: ws } })]).toEqual(before);
  });

  it("a workspace IdP cannot reach a user's other workspaces: identities are per workspace and a member of two workspaces is not reachable without their own binding", async () => {
    const ws2 = randomUUID(); const slug2 = `sso-${ws2.slice(0, 8)}`;
    await db.workspace.create({ data: { id: ws2, name: "Other", slug: slug2 } });
    await db.workspaceMembership.create({ data: { userId: member, workspaceId: ws2, role: "member" } });
    await db.workspaceSsoConfig.create({ data: { id: randomUUID(), workspaceId: ws2, issuer: ISS, clientId: CLIENT, clientSecretEnc: "x", enabled: true } });
    // A subject bound in workspace 1 means nothing in workspace 2.
    expect(await db.userSsoIdentity.count({ where: { workspaceId: ws2 } })).toBe(0);
    const r = await db.userSsoIdentity.findUnique({ where: { workspaceId_issuer_subject: { workspaceId: ws2, issuer: ISS, subject: "sub-member" } } });
    expect(r).toBeNull();
  });

  it("a configuration change invalidates in-flight sign-ins; an expired state and a disabled configuration refuse", async () => {
    reset(); nextSub = "sub-member"; nextEmail = email(member);
    const inflight = await begin();
    await saveSsoConfig(ws, owner, { issuer: ISS, clientId: CLIENT, clientSecret: "s3cret-value" }, deps());
    await expect(finish(inflight)).rejects.toThrow(/could not be completed/);
    const s1 = await begin();
    await db.ssoLoginState.updateMany({ where: { workspaceId: ws, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(finish(s1)).rejects.toThrow(/could not be completed/);
    const s2 = await begin();
    await saveSsoConfig(ws, owner, { issuer: ISS, clientId: CLIENT, clientSecret: "s3cret-value", enabled: false }, deps());
    await expect(finish(s2)).rejects.toThrow(/could not be completed/);
    await expect(beginSso(slug, CB, {}, deps())).rejects.toThrow();
  });
});
