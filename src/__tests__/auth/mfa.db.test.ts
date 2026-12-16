/**
 * TOTP MFA — real login/verify/enrol routes, real services, real Postgres. Cookie jar stubbed only.
 * Proves: password alone yields no session; enrolment needs proof of possession; replay refused; attempt cap; recovery codes
 * single-use; disable needs a code; secret encrypted at rest; fail-closed without key; assurance recorded on the session.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import * as OTPAuth from "otpauth";
import * as bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { ROLES } from "@/domain/constants/roles";

process.env.MFA_SECRET_ENCRYPTION_KEY = randomBytes(32).toString("hex");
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
const ctx = { params: Promise.resolve({}) };
let U = ""; let EMAIL = ""; let WS = "";
const post = (url: string, body: unknown) => new NextRequest(`https://example.com${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const login = async () => (await import("@/app/api/auth/login/route")).POST(post("/api/auth/login", { email: EMAIL, password: PW }));
const verify = async (body: unknown) => (await import("@/app/api/auth/mfa/verify/route")).POST(post("/api/auth/mfa/verify", body));
const enroll = async () => (await import("@/app/api/auth/mfa/enroll/route")).POST(post("/api/auth/mfa/enroll", {}), ctx);
const confirm = async (code: string) => (await import("@/app/api/auth/mfa/confirm/route")).POST(post("/api/auth/mfa/confirm", { code }), ctx);
const disable = async (b: unknown) => (await import("@/app/api/auth/mfa/disable/route")).POST(post("/api/auth/mfa/disable", b), ctx);
const codeAt = (secret: string, offsetSteps: number) => new OTPAuth.TOTP({ algorithm: "SHA1", digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + offsetSteps * 30_000 });

let secret = ""; let recovery: string[] = [];

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] TOTP MFA", () => {
  beforeAll(async () => {
    U = randomUUID(); WS = randomUUID(); EMAIL = `mfa-${U}@test.local`;
    await db.rateLimitBucket.deleteMany({});
    await db.user.create({ data: { id: U, email: EMAIL, name: "M", isActive: true, hashedPassword: await bcrypt.hash(PW, 4), updatedAt: new Date() } });
    await db.workspace.create({ data: { id: WS, name: "MFA WS", slug: `mfa-${WS.slice(0, 8)}` } });
    await db.workspaceMembership.create({ data: { userId: U, workspaceId: WS, role: "owner", isActive: true } });
    await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: U, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: WS, isActive: true } });
  });
  // Each test makes several logins from one address; per-IP buckets are infrastructure, not the behaviour under test.
  beforeEach(async () => { await db.rateLimitBucket.deleteMany({}); });
  afterAll(async () => { await db.session.deleteMany({ where: { userId: U } }); await db.rateLimitBucket.deleteMany({}); });

  it("without MFA enrolled, password login still issues a normal (non-MFA) session", async () => {
    const r = await login();
    expect(r.status).toBe(200);
    expect(jar.set).toHaveLength(1);
    const s = await db.session.findFirstOrThrow({ where: { userId: U }, orderBy: { createdAt: "desc" } });
    expect(s.mfaVerifiedAt).toBeNull();
    jar.token = jar.set[0]; jar.set.length = 0;
  });

  it("enrolment: secret encrypted at rest, a wrong first code does not activate, the right one does and returns recovery codes once", async () => {
    const e = await enroll();
    expect(e.status).toBe(200);
    secret = (await e.json() as { secret: string }).secret;
    const f = await db.userMfaFactor.findUniqueOrThrow({ where: { userId: U } });
    expect(f.secretCipher).not.toContain(secret);
    expect(f.status).toBe("PENDING");
    expect((await db.mfaLoginChallenge.count({ where: { userId: U } }))).toBe(0);
    expect((await confirm("000000")).status).toBe(400);
    expect((await db.userMfaFactor.findUniqueOrThrow({ where: { userId: U } })).status).toBe("PENDING");
    const ok = await confirm(codeAt(secret, 0));
    expect(ok.status).toBe(200);
    recovery = (await ok.json() as { recoveryCodes: string[] }).recoveryCodes;
    expect(recovery).toHaveLength(10);
    expect((await db.userMfaFactor.findUniqueOrThrow({ where: { userId: U } })).status).toBe("ACTIVE");
    expect(await db.userRecoveryCode.findFirst({ where: { userId: U, codeHash: recovery[0] } })).toBeNull(); // hashed at rest
    expect((await enroll()).status).not.toBe(200); // cannot silently re-enrol over an active factor
  });

  it("password alone no longer yields a session: only a challenge", async () => {
    const before = await db.session.count({ where: { userId: U } });
    const r = await login();
    const body = await r.json() as { mfaRequired?: boolean; challenge?: string };
    expect(body.mfaRequired).toBe(true);
    expect(body.challenge).toMatch(/^[0-9a-f]{64}$/);
    expect(jar.set).toHaveLength(0);
    expect(await db.session.count({ where: { userId: U } })).toBe(before);
    expect((await db.mfaLoginChallenge.findFirstOrThrow({ where: { userId: U } })).tokenHash).not.toBe(body.challenge);
  });

  it("a valid code completes sign-in with assurance recorded; the same code cannot be replayed; the challenge is single-use", async () => {
    const ch = (await (await login()).json() as { challenge: string }).challenge;
    const code = codeAt(secret, 1); // next step: the enrolment code already consumed the current one
    const ok = await verify({ challenge: ch, code });
    expect(ok.status).toBe(200);
    expect(jar.set).toHaveLength(1); jar.set.length = 0;
    const s = await db.session.findFirstOrThrow({ where: { userId: U }, orderBy: { createdAt: "desc" } });
    expect(s.mfaVerifiedAt).not.toBeNull();
    expect(s.token).toMatch(/^h1:/);
    const ch2 = (await (await login()).json() as { challenge: string }).challenge;
    expect((await verify({ challenge: ch2, code })).status).toBe(400); // replay
    expect((await verify({ challenge: ch, code: codeAt(secret, 1) })).status).toBe(401); // consumed challenge
    expect(jar.set).toHaveLength(0);
  });

  it("caps attempts per challenge: after 5 wrong guesses even a correct code is refused", async () => {
    const ch = (await (await login()).json() as { challenge: string }).challenge;
    for (let i = 0; i < 5; i++) expect((await verify({ challenge: ch, code: "123456" })).status).toBe(400);
    expect((await verify({ challenge: ch, code: codeAt(secret, 1) })).status).toBe(401);
    expect(jar.set).toHaveLength(0);
  });

  it("concurrent identical codes: exactly one wins", async () => {
    // Earlier tests consumed the newest valid step; rewind the replay marker so this test can issue a fresh code.
    await db.userMfaFactor.update({ where: { userId: U }, data: { lastUsedStep: null } });
    const chs = await Promise.all([1, 2, 3].map(async () => (await (await login()).json() as { challenge: string }).challenge));
    const code = codeAt(secret, -1);
    const rs = await Promise.all(chs.map((challenge) => verify({ challenge, code })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    jar.set.length = 0;
  });

  it("recovery codes work once, then not again; an expired challenge is refused", async () => {
    const ch = (await (await login()).json() as { challenge: string }).challenge;
    expect((await verify({ challenge: ch, recoveryCode: recovery[0] })).status).toBe(200);
    expect(jar.set).toHaveLength(1); jar.set.length = 0;
    const ch2 = (await (await login()).json() as { challenge: string }).challenge;
    expect((await verify({ challenge: ch2, recoveryCode: recovery[0] })).status).toBe(400);
    const ch3 = (await (await login()).json() as { challenge: string }).challenge;
    await db.mfaLoginChallenge.updateMany({ where: { userId: U, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await verify({ challenge: ch3, recoveryCode: recovery[1] })).status).toBe(401);
  });

  it("disabling needs a valid code; afterwards password login issues a session again", async () => {
    expect((await disable({ code: "111111" })).status).toBe(400);
    expect((await db.userMfaFactor.count({ where: { userId: U } }))).toBe(1);
    expect((await disable({ recoveryCode: recovery[2] })).status).toBe(200);
    expect(await db.userMfaFactor.count({ where: { userId: U } })).toBe(0);
    expect(await db.userRecoveryCode.count({ where: { userId: U } })).toBe(0);
    jar.set.length = 0;
    expect((await login()).status).toBe(200);
    expect(jar.set).toHaveLength(1);
  });

  it("fails closed when the encryption key is absent", async () => {
    const saved = process.env.MFA_SECRET_ENCRYPTION_KEY; delete process.env.MFA_SECRET_ENCRYPTION_KEY;
    const { beginEnrollment, MfaUnavailableError } = await import("@/services/auth/mfa.service");
    await expect(beginEnrollment(U, "x")).rejects.toBeInstanceOf(MfaUnavailableError);
    process.env.MFA_SECRET_ENCRYPTION_KEY = saved;
  });

  it("an audit outage on a refused verification never issues a session or token (fail closed, never a silent pass)", async () => {
    const ch = (await (await login()).json() as { challenge: string }).challenge;
    const fn = `mfa_audit_fail_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_name = 'user.mfa_verification_failed' AND NEW.entity_id = '${U}' THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    try {
      jar.set.length = 0;
      let status = 0;
      try { status = (await verify({ challenge: ch, code: "000000" })).status; } catch { status = 500; }
      expect(status).toBeGreaterThanOrEqual(400); // refused (the audit failure surfaces rather than being swallowed)
      expect(jar.set).toHaveLength(0); // no session cookie was issued
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER ${fn} ON audit_events`);
      await db.$executeRawUnsafe(`DROP FUNCTION ${fn}()`);
    }
  });
});
