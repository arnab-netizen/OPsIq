import { describe, it, expect } from "vitest";
import * as OTPAuth from "otpauth";
// @ts-expect-error plain ESM probe helper without type declarations
import { base32Decode, totpCode, signInOwner } from "../../../scripts/stage7-probes/lib/owner-session.mjs";

const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // RFC 6238 test key "12345678901234567890"
const CHALLENGE = "a".repeat(64);

type Handler = (url: string, init: { body?: string }) => Response;
function fakeFetch(handler: Handler) {
  return (async (url: string, init: { body?: string }) => handler(url, init)) as unknown as typeof fetch;
}
function cookieResponse(body: unknown, status = 200, cookie = "opsiq_session=TOKEN123; Path=/; HttpOnly; Secure; SameSite=Lax"): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "set-cookie": cookie } });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Stage 7 probe helper: RFC 6238 TOTP", () => {
  it("matches the RFC 6238 SHA-1 vector (T=59 -> 287082) and the repo's otpauth implementation", () => {
    expect(base32Decode(SECRET).toString("ascii")).toBe("12345678901234567890");
    expect(totpCode(SECRET, 59_000)).toBe("287082");
    expect(totpCode(SECRET, 1_111_111_109_000)).toBe("081804");
    const t = new OTPAuth.TOTP({ algorithm: "SHA1", digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(SECRET) });
    for (const ms of [0, 1_700_000_000_000, 1_797_737_532_567]) expect(totpCode(SECRET, ms)).toBe(t.generate({ timestamp: ms }));
  });
  it("rejects a malformed secret instead of guessing", () => {
    expect(() => base32Decode("not base32!!")).toThrow();
    expect(() => base32Decode("")).toThrow();
  });
});

describe("Stage 7 probe helper: second-factor aware owner sign-in", () => {
  it("account without a second factor: session straight from login", async () => {
    const r = await signInOwner("http://x", "o@example.test", "pw", { fetchImpl: fakeFetch(() => cookieResponse({ user: { email: "o@example.test" } })) });
    expect(r.outcome).toBe("SESSION");
    expect(r.mfa.required).toBe(false);
    expect(r.token).toBe("TOKEN123");
  });

  it("account with a second factor: redeems the challenge with the computed code and returns a verified session", async () => {
    const calls: Array<{ url: string; body: Record<string, string> }> = [];
    const f = fakeFetch((url, init) => {
      calls.push({ url, body: JSON.parse(init.body ?? "{}") });
      if (url.endsWith("/api/auth/login")) return json({ mfaRequired: true, challenge: CHALLENGE, methods: { totp: true, passkey: false } });
      return cookieResponse({ success: true });
    });
    const r = await signInOwner("http://x", "o@example.test", "pw", { totpSecret: SECRET, fetchImpl: f, nowMs: () => 59_000 });
    expect(r.outcome).toBe("SESSION");
    expect(r.mfa).toMatchObject({ required: true, redeemed: true });
    expect(calls[1].url).toBe("http://x/api/auth/mfa/verify");
    expect(calls[1].body).toEqual({ challenge: CHALLENGE, code: "287082" });
  });

  it("second factor required but no secret configured: fail closed, no session, no verify call", async () => {
    let verifyCalls = 0;
    const f = fakeFetch((url) => {
      if (url.endsWith("/mfa/verify")) { verifyCalls += 1; return cookieResponse({ success: true }); }
      return json({ mfaRequired: true, challenge: CHALLENGE, methods: { totp: true } });
    });
    const r = await signInOwner("http://x", "o@example.test", "pw", { fetchImpl: f });
    expect(r.outcome).toBe("MFA_SECRET_MISSING");
    expect(r.token).toBeNull();
    expect(verifyCalls).toBe(0);
  });

  it("wrong factor is rejected and yields no session (the helper never retries or guesses)", async () => {
    let verifyCalls = 0;
    const f = fakeFetch((url) => {
      if (url.endsWith("/mfa/verify")) { verifyCalls += 1; return json({ error: "That code is not valid." }, 400); }
      return json({ mfaRequired: true, challenge: CHALLENGE, methods: { totp: true } });
    });
    const r = await signInOwner("http://x", "o@example.test", "pw", { totpSecret: SECRET, fetchImpl: f });
    expect(r.outcome).toBe("MFA_REJECTED");
    expect(r.token).toBeNull();
    expect(verifyCalls).toBe(1);
  });

  it("a session cookie issued BEFORE the factor is a defect, never accepted as a pass", async () => {
    const f = fakeFetch(() => cookieResponse({ mfaRequired: true, challenge: CHALLENGE, methods: { totp: true } }));
    const r = await signInOwner("http://x", "o@example.test", "pw", { totpSecret: SECRET, fetchImpl: f });
    expect(r.outcome).toBe("MFA_NO_SESSION");
    expect(r.token).toBeNull();
  });

  it("invalid credentials and invalid secret fail closed", async () => {
    expect((await signInOwner("http://x", "o@example.test", "bad", { fetchImpl: fakeFetch(() => json({ error: "Invalid email or password" }, 401)) })).outcome).toBe("LOGIN_FAILED");
    const f = fakeFetch(() => json({ mfaRequired: true, challenge: CHALLENGE, methods: { totp: true } }));
    expect((await signInOwner("http://x", "o@example.test", "pw", { totpSecret: "!!", fetchImpl: f })).outcome).toBe("MFA_SECRET_INVALID");
  });

  it("the result never carries the secret, the code or the challenge", async () => {
    const f = fakeFetch((url) => (url.endsWith("/api/auth/login") ? json({ mfaRequired: true, challenge: CHALLENGE, methods: { totp: true } }) : cookieResponse({ success: true })));
    const r = await signInOwner("http://x", "o@example.test", "pw", { totpSecret: SECRET, fetchImpl: f, nowMs: () => 59_000 });
    const dump = JSON.stringify({ ...r, token: undefined, setCookies: undefined });
    expect(dump).not.toContain(SECRET);
    expect(dump).not.toContain("287082");
    expect(dump).not.toContain(CHALLENGE);
  });
});

describe("Stage 7 capture workflows: second-factor input contract and parity", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("node:fs") as typeof import("node:fs");
  const read = (f: string) => fs.readFileSync(`.github/workflows/${f}`, "utf8");
  const files = ["stage7-capture.yml", "stage7-capture-control-plane.yml"];
  const MAPPING = "PROBE_OWNER_TOTP_SECRET: ${{ secrets.PRODUCTION_ACCEPTANCE_TOTP_SECRET }}";

  it("both workflows supply the optional second-factor secret identically, to every step that receives the owner password", () => {
    for (const f of files) {
      const text = read(f);
      const pw = text.split("PROBE_OWNER_PASSWORD:").length - 1;
      const totp = text.split(MAPPING).length - 1;
      expect(pw).toBeGreaterThan(0);
      expect(totp).toBe(pw);
    }
  });

  it("the second factor is optional: it is never a declared required input (an account without MFA keeps its contract)", () => {
    for (const f of files) {
      for (const line of read(f).split("\n").filter((l) => l.includes("required_inputs="))) expect(line).not.toContain("TOTP");
    }
  });

  it("the secret is never interpolated into a run body or echoed", () => {
    for (const f of files) {
      const text = read(f);
      expect(text).not.toMatch(/run:[^\n]*\$\{\{\s*secrets\.PRODUCTION_ACCEPTANCE_TOTP_SECRET/);
      expect(text).not.toMatch(/echo[^\n]*(PROBE_OWNER_TOTP_SECRET|PRODUCTION_ACCEPTANCE_TOTP_SECRET)/);
    }
  });

  it("the probes read the secret only from the environment and never log it", () => {
    for (const f of ["s7-i4-auth-check.mjs", "s7-i5-boundary-check.mjs", "s7-i10-audit-check-lane-c.mjs", "lib/owner-session.mjs"]) {
      const text = fs.readFileSync(`scripts/stage7-probes/${f}`, "utf8");
      expect(text).not.toMatch(/console\.(log|error|warn)\([^)]*(TOTP|totpSecret|OWNER_TOTP_SECRET)/);
    }
  });
});
