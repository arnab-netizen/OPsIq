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
  let nextEmail = ""; let nextAud = CLIENT; let nextVerified = true; let tokenStatus = 200; let nextNonceOverride: string | null = null;
  const lastAuth: { nonce?: string } = {};

  const idp = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/.well-known/openid-configuration")) return new Response(JSON.stringify({ issuer: ISS, authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` }));
    if (url === `${ISS}/token`) {
      if (tokenStatus !== 200) return new Response("{}", { status: tokenStatus });
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("code_verifier")!.length).toBeGreaterThan(40);
      expect(body.get("client_secret")).toBe("s3cret-value");
      const jwt = await new SignJWT({ email: nextEmail, email_verified: nextVerified, nonce: nextNonceOverride ?? lastAuth.nonce }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(ISS).setAudience(nextAud).setSubject("sub-1").setIssuedAt().setExpirationTime("5m").sign(priv);
      return new Response(JSON.stringify({ id_token: jwt }));
    }
    return new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
  const deps = () => ({ fetch: idp, keys: () => jwks as never });
  const login = async () => {
    const u = new URL(await beginSso(slug, CB, deps()));
    expect(u.origin + u.pathname).toBe(`${ISS}/auth`);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("scope")).toBe("openid email");
    lastAuth.nonce = u.searchParams.get("nonce")!;
    return u.searchParams.get("state")!;
  };
  const reset = () => { nextAud = CLIENT; nextVerified = true; tokenStatus = 200; nextNonceOverride = null; };

  beforeAll(async () => {
    process.env.MFA_SECRET_ENCRYPTION_KEY = randomBytes(32).toString("hex");
    const kp = await generateKeyPair("RS256"); priv = kp.privateKey as CryptoKey;
    jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
    ws = randomUUID(); slug = `sso-${ws.slice(0, 8)}`; [owner, member, suspended, outsider] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const u of [owner, member, suspended, outsider]) await db.user.create({ data: { id: u, email: email(u), name: "S", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "SSO", slug } });
    await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: ws, role: "owner" }, { userId: member, workspaceId: ws, role: "member" }, { userId: suspended, workspaceId: ws, role: "member", isActive: false, suspendedAt: new Date() }] });
  });

  it("is off until configured; configuration is manager-only, validated against the IdP and never stores the secret in clear", async () => {
    await expect(beginSso(slug, CB, deps())).rejects.toThrow();
    await expect(saveSsoConfig(ws, member, { issuer: ISS, clientId: CLIENT, clientSecret: "s3cret-value" }, deps())).rejects.toThrow();
    await expect(saveSsoConfig(ws, owner, { issuer: "http://idp.example.test", clientId: CLIENT, clientSecret: "x" }, deps())).rejects.toThrow(/https/);
    await saveSsoConfig(ws, owner, { issuer: ISS, clientId: CLIENT, clientSecret: "s3cret-value" }, deps());
    const row = await db.workspaceSsoConfig.findUniqueOrThrow({ where: { workspaceId: ws } });
    expect(row.clientSecretEnc).not.toContain("s3cret-value");
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "workspace.sso_config_changed" } })).toBe(1);
  });

  it("signs in an existing active member whose verified IdP email matches; state is single-use", async () => {
    reset(); nextEmail = email(member);
    const state = await login();
    expect(await completeSso(state, "code-1", CB, deps())).toEqual({ userId: member, workspaceId: ws });
    await expect(completeSso(state, "code-1", CB, deps())).rejects.toThrow(/could not be completed/);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "user.sso_login_succeeded" } })).toBe(1);
  });

  it("refuses everything else with one generic failure and never creates accounts or memberships", async () => {
    const before = [await db.user.count(), await db.workspaceMembership.count({ where: { workspaceId: ws } })];
    const msgs = new Set<string>();
    const attempt = async (setup: () => void) => { reset(); setup(); const s = await login(); await completeSso(s, "c", CB, deps()).catch((e: Error) => msgs.add(e.message)); };
    await attempt(() => { nextEmail = email(outsider); });                       // real user, not a member of this workspace
    await attempt(() => { nextEmail = "stranger@nowhere.test"; });               // no OpsIQ account (no JIT creation)
    await attempt(() => { nextEmail = email(suspended); });                      // suspended member
    await attempt(() => { nextEmail = email(member); nextVerified = false; });   // IdP email not verified
    await attempt(() => { nextEmail = email(member); nextAud = "other-client"; });// wrong audience
    await attempt(() => { nextEmail = email(member); nextNonceOverride = "forged"; }); // nonce mismatch
    await attempt(() => { nextEmail = email(member); tokenStatus = 400; });      // token exchange refused
    expect([...msgs]).toEqual(["Single sign-on could not be completed. Try again or sign in another way."]);
    expect([await db.user.count(), await db.workspaceMembership.count({ where: { workspaceId: ws } })]).toEqual(before);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "user.sso_login_failed" } })).toBeGreaterThanOrEqual(8);
  });

  it("an expired state and a disabled configuration both refuse", async () => {
    reset(); nextEmail = email(member);
    const s1 = await login();
    await db.ssoLoginState.updateMany({ where: { workspaceId: ws, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(completeSso(s1, "c", CB, deps())).rejects.toThrow(/could not be completed/);
    const s2 = await login();
    await saveSsoConfig(ws, owner, { issuer: ISS, clientId: CLIENT, clientSecret: "s3cret-value", enabled: false }, deps());
    await expect(completeSso(s2, "c", CB, deps())).rejects.toThrow(/could not be completed/);
    await expect(beginSso(slug, CB, deps())).rejects.toThrow();
  });
});
