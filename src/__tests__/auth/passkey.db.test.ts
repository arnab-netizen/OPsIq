// @vitest-environment node
/**
 * Passkeys (WebAuthn) — real routes, real services, real Postgres, a software authenticator that produces genuine
 * ES256 attestations/assertions. Proves: registration verifies and stores only the public key; password alone never yields
 * a session once a passkey exists; an assertion for the right origin completes sign-in with an MFA-assured session;
 * replay, wrong origin, a regressed counter, a revoked credential, another user's credential and the shared attempt cap are refused.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { randomUUID, randomBytes, createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { NextRequest } from "next/server";
import * as bcrypt from "bcryptjs";
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { ROLES } from "@/domain/constants/roles";

const jar = vi.hoisted(() => ({ token: undefined as string | undefined, set: [] as string[] }));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({
    get: (n: string) => (n === "opsiq_session" && jar.token ? { value: jar.token } : undefined),
    set: (n: string, v: string) => { if (n === "opsiq_session") jar.set.push(v); },
    delete: vi.fn(),
  }),
}));

const PW = "a-long-enough-pw";
const ORIGIN = "http://localhost:3000"; const RP = "localhost";
const ctx = { params: Promise.resolve({}) };
const post = (url: string, body: unknown) => new NextRequest(`https://example.com${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest();
const b64 = (b: Buffer | Uint8Array) => isoBase64URL.fromBuffer(new Uint8Array(b));

/** A minimal software authenticator (ES256, user-verifying). */
class SoftKey {
  id = randomBytes(32); counter = 0; private priv: KeyObject; private jwk: { x: string; y: string };
  constructor() { const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }); this.priv = privateKey; this.jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string }; }
  private cose() { return Buffer.from(isoCBOR.encode(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(this.jwk.x, "base64url")], [-3, Buffer.from(this.jwk.y, "base64url")]]))); }
  private authData(flags: number, withCred: boolean) {
    const c = Buffer.alloc(4); c.writeUInt32BE(this.counter);
    const head = Buffer.concat([sha(RP), Buffer.from([flags]), c]);
    if (!withCred) return head;
    const len = Buffer.alloc(2); len.writeUInt16BE(this.id.length);
    return Buffer.concat([head, Buffer.alloc(16), len, this.id, this.cose()]);
  }
  register(challenge: string, origin = ORIGIN) {
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }));
    const attestationObject = Buffer.from(isoCBOR.encode(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", this.authData(0x45, true)]])));
    return { id: b64(this.id), rawId: b64(this.id), type: "public-key", response: { clientDataJSON: b64(clientDataJSON), attestationObject: b64(attestationObject), transports: ["internal"] }, clientExtensionResults: {} };
  }
  assert(challenge: string, { origin = ORIGIN, counter }: { origin?: string; counter?: number } = {}) {
    this.counter = counter ?? this.counter + 1;
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
    const authenticatorData = this.authData(0x05, false);
    const signature = sign("sha256", Buffer.concat([authenticatorData, sha(clientDataJSON)]), this.priv);
    return { id: b64(this.id), rawId: b64(this.id), type: "public-key", response: { authenticatorData: b64(authenticatorData), clientDataJSON: b64(clientDataJSON), signature: b64(signature) }, clientExtensionResults: {} };
  }
}

let U = ""; let EMAIL = ""; let WS = ""; let OTHER = "";
const login = async () => (await import("@/app/api/auth/login/route")).POST(post("/api/auth/login", { email: EMAIL, password: PW }));
const regOptions = async () => (await import("@/app/api/auth/passkeys/register/options/route")).POST(post("/api/auth/passkeys/register/options", {}), ctx);
const regVerify = async (body: unknown) => (await import("@/app/api/auth/passkeys/register/verify/route")).POST(post("/api/auth/passkeys/register/verify", body), ctx);
const options = async (challenge: string) => (await import("@/app/api/auth/mfa/passkey/options/route")).POST(post("/api/auth/mfa/passkey/options", { challenge }));
const verify = async (body: unknown) => (await import("@/app/api/auth/mfa/passkey/verify/route")).POST(post("/api/auth/mfa/passkey/verify", body));
const mkUser = async (id: string, email: string) => db.user.create({ data: { id, email, name: "P", isActive: true, hashedPassword: await bcrypt.hash(PW, 4), updatedAt: new Date() } });

/** password step -> login challenge, then assertion options for it */
async function startSignIn() {
  const l = await (await login()).json() as { mfaRequired?: boolean; challenge: string; methods: { totp: boolean; passkey: boolean } };
  const o = await (await options(l.challenge)).json() as { challenge: string };
  return { login: l, assertChallenge: o.challenge };
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] passkeys (WebAuthn)", () => {
  const key = new SoftKey();
  beforeAll(async () => {
    U = randomUUID(); OTHER = randomUUID(); WS = randomUUID(); EMAIL = `pk-${U}@test.local`;
    await db.rateLimitBucket.deleteMany({});
    await mkUser(U, EMAIL); await mkUser(OTHER, `pk-${OTHER}@test.local`);
    await db.workspace.create({ data: { id: WS, name: "PK WS", slug: `pk-${WS.slice(0, 8)}` } });
    await db.workspaceMembership.create({ data: { userId: U, workspaceId: WS, role: "owner", isActive: true } });
    await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: U, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: WS, isActive: true } });
  });
  beforeEach(async () => { await db.rateLimitBucket.deleteMany({}); });
  afterAll(async () => { await db.session.deleteMany({ where: { userId: U } }); await db.rateLimitBucket.deleteMany({}); });

  it("without a passkey, password login still issues a normal session", async () => {
    expect((await login()).status).toBe(200);
    expect(jar.set).toHaveLength(1);
    jar.token = jar.set[0]; jar.set.length = 0;
  });

  it("registration verifies the attestation, stores only the public key, and rejects a wrong origin, a replayed challenge and a duplicate", async () => {
    const o = await (await regOptions()).json() as { challenge: string; authenticatorSelection: { userVerification: string } };
    expect(o.authenticatorSelection.userVerification).toBe("required");
    expect((await regVerify({ name: "Laptop", response: key.register(o.challenge, "https://evil.example") })).status).toBe(400); // consumes the challenge
    expect((await regVerify({ name: "Laptop", response: key.register(o.challenge) })).status).toBe(400); // replay of a consumed challenge
    const o2 = await (await regOptions()).json() as { challenge: string };
    const ok = await regVerify({ name: "Laptop", response: key.register(o2.challenge) });
    expect(ok.status).toBe(201);
    const row = await db.userPasskey.findFirstOrThrow({ where: { userId: U } });
    expect(row.credentialId).toBe(b64(key.id));
    expect(row.name).toBe("Laptop");
    expect(row.publicKey.length).toBeGreaterThan(20);
    const o3 = await (await regOptions()).json() as { challenge: string; excludeCredentials: Array<{ id: string }> };
    expect(o3.excludeCredentials.map((c) => c.id)).toContain(b64(key.id));
    expect((await regVerify({ name: "Again", response: key.register(o3.challenge) })).status).toBe(409);
    const list = await (await (await import("@/app/api/auth/passkeys/route")).GET(post("/api/auth/passkeys", {}), ctx)).json() as { passkeys: Array<Record<string, unknown>> };
    expect(list.passkeys).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("publicKey");
    expect(await db.auditEvent.count({ where: { actorId: U, eventName: "user.passkey_registered" } })).toBe(1);
  });

  it("password alone yields a challenge, not a session; a valid assertion completes sign-in with an MFA-assured session; the assertion cannot be replayed", async () => {
    const before = await db.session.count({ where: { userId: U } });
    const s = await startSignIn();
    expect(s.login).toMatchObject({ mfaRequired: true, methods: { passkey: true, totp: false } });
    expect(jar.set).toHaveLength(0);
    expect(await db.session.count({ where: { userId: U } })).toBe(before);
    const assertion = key.assert(s.assertChallenge);
    const ok = await verify({ challenge: s.login.challenge, response: assertion });
    expect(ok.status).toBe(200);
    expect(jar.set).toHaveLength(1);
    const session = await db.session.findFirstOrThrow({ where: { userId: U }, orderBy: { createdAt: "desc" } });
    expect(session.mfaVerifiedAt).not.toBeNull();
    jar.set.length = 0;
    expect((await verify({ challenge: s.login.challenge, response: assertion })).status).toBe(401); // login challenge consumed
    expect(jar.set).toHaveLength(0);
    expect((await db.userPasskey.findFirstOrThrow({ where: { userId: U, credentialId: b64(key.id) } })).counter).toBe(1);
  });

  it("refuses a wrong-origin assertion, a regressed counter, and another user's credential; failed attempts share the challenge cap", async () => {
    let s = await startSignIn();
    expect((await verify({ challenge: s.login.challenge, response: key.assert(s.assertChallenge, { origin: "https://evil.example", counter: 5 }) })).status).toBe(400);
    s = await startSignIn();
    expect((await verify({ challenge: s.login.challenge, response: key.assert(s.assertChallenge, { counter: 1 }) })).status).toBe(400); // not greater than stored counter
    const stranger = new SoftKey();
    const s2 = await startSignIn();
    expect((await verify({ challenge: s2.login.challenge, response: stranger.assert(s2.assertChallenge) })).status).toBe(400);
    // five failed attempts exhaust one login challenge, even for a later valid assertion
    const s3 = await startSignIn();
    for (let i = 0; i < 5; i++) await verify({ challenge: s3.login.challenge, response: key.assert(s3.assertChallenge, { origin: "https://evil.example", counter: 50 + i }) });
    expect((await verify({ challenge: s3.login.challenge, response: key.assert(s3.assertChallenge, { counter: 99 }) })).status).toBe(401);
    expect(jar.set).toHaveLength(0);
    expect(await db.auditEvent.count({ where: { actorId: U, eventName: "user.passkey_verification_failed" } })).toBeGreaterThanOrEqual(3);
  });

  it("simultaneous ceremonies are bound to their own challenge: two sign-ins and two registration tabs never clobber each other, and a ceremony cannot be completed under another sign-in", async () => {
    const stored = async () => (await db.userPasskey.findFirstOrThrow({ where: { userId: U, credentialId: b64(key.id), revokedAt: null } })).counter;
    const a = await startSignIn(); const b = await startSignIn();                // two browsers, same account
    const base = await stored();
    // B's signed assertion presented under A's login challenge must not complete A (binding), and must not burn B's ceremony.
    expect((await verify({ challenge: a.login.challenge, response: key.assert(b.assertChallenge, { counter: base + 1 }) })).status).toBe(400);
    expect(jar.set).toHaveLength(0);
    const okA = await verify({ challenge: a.login.challenge, response: key.assert(a.assertChallenge, { counter: base + 2 }) });
    expect(okA.status).toBe(200); jar.set.length = 0;
    const okB = await verify({ challenge: b.login.challenge, response: key.assert(b.assertChallenge, { counter: base + 3 }) });
    expect(okB.status).toBe(200); jar.set.length = 0;
    expect(await stored()).toBe(base + 3);
    // Two registration tabs: each tab's own challenge works regardless of order (not "newest wins").
    await db.userPasskey.updateMany({ where: { userId: U, revokedAt: null }, data: { revokedAt: new Date() } }); // make room: single active key rule is unrelated
    const t1 = await (await regOptions()).json() as { challenge: string }; const t2 = await (await regOptions()).json() as { challenge: string };
    const k1 = new SoftKey(), k2 = new SoftKey();
    expect((await regVerify({ name: "Tab1", response: k1.register(t1.challenge) })).status).toBe(201);
    expect((await regVerify({ name: "Tab2", response: k2.register(t2.challenge) })).status).toBe(201);
    expect((await regVerify({ name: "Replay", response: new SoftKey().register(t1.challenge) })).status).toBe(400);
    // Restore a single usable key under the shared fixture for the remaining test.
    await db.userPasskey.updateMany({ where: { userId: U, name: { in: ["Tab1", "Tab2"] } }, data: { revokedAt: new Date() } });
    await db.userPasskey.updateMany({ where: { userId: U, name: "Laptop" }, data: { revokedAt: null, counter: base + 3 } });
  });

  it("a revoked passkey no longer gates or completes sign-in; revoke is idempotent, audited and cannot touch another user's key", async () => {
    const row = await db.userPasskey.findFirstOrThrow({ where: { userId: U, credentialId: b64(key.id) } });
    const del = (await import("@/app/api/auth/passkeys/[passkeyId]/route")).DELETE;
    const call = () => del(new NextRequest(`https://example.com/api/auth/passkeys/${row.id}`, { method: "DELETE" }), { params: Promise.resolve({ passkeyId: row.id }) });
    const s = await startSignIn();
    expect((await call()).status).toBe(200);
    expect(await (await call()).json()).toEqual({ revoked: false });
    expect((await verify({ challenge: s.login.challenge, response: key.assert(s.assertChallenge, { counter: 200 }) })).status).toBe(400);
    expect((await db.userPasskey.findFirstOrThrow({ where: { id: row.id } })).revokedAt).not.toBeNull();
    expect(await db.auditEvent.count({ where: { actorId: U, eventName: "user.passkey_revoked" } })).toBe(1);
    const l = await login();
    expect(l.status).toBe(200);
    expect(await l.json()).not.toHaveProperty("mfaRequired");
    const others = await db.userPasskey.create({ data: { id: randomUUID(), userId: OTHER, credentialId: b64(randomBytes(16)), publicKey: Buffer.from([1]), name: "x" } });
    const hit = await del(new NextRequest(`https://example.com/api/auth/passkeys/${others.id}`, { method: "DELETE" }), { params: Promise.resolve({ passkeyId: others.id }) });
    expect(await hit.json()).toEqual({ revoked: false });
    expect((await db.userPasskey.findUniqueOrThrow({ where: { id: others.id } })).revokedAt).toBeNull();
  });
});
