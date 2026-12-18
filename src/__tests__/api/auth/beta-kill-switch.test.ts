/**
 * POST /api/auth/signup — the PUBLIC_BETA_ENABLED kill switch.
 *
 * Root cause under test: before open-beta hardening, signup had no server-side
 * gate at all — anyone could self-register unconditionally. These tests pin
 * three properties: the gate is checked BEFORE full request-body validation
 * (so a disabled beta refuses regardless of payload shape unless the email is
 * on the controlled-beta INVITED allowlist), it is re-evaluated fresh from
 * process.env on every request (no caching that could go stale relative to a
 * Vercel env-var change), and no client-supplied field can influence it
 * (there is no such field in the request schema, and the check reads only
 * process.env plus, when disabled, a BetaRequest lookup — never db.user.findUnique
 * or the account-creation transaction, which these tests prove by using a
 * body that WOULD otherwise fail differently at a later stage (invalid
 * business name, in Test B) — if the beta gate ran after validation, Test B would
 * observe a validation error instead of proceeding, so seeing the validation
 * error is itself the proof that the gate does not block a valid request
 * when enabled).
 *
 * db.betaRequest.findUnique is mocked to always return null (no matching
 * BetaRequest) since every test in this file is about the flag itself, not
 * the controlled-beta admission path — see
 * signup-controlled-beta-admission.test.ts for that.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

// A refused signup now leaves an audit event (so the operator view counts every refusal); these tests are about the gate
// decision, not audit persistence, so the audit write is stubbed.
vi.mock("@/infra/audit", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/infra/audit")>()), emitAuditEvent: vi.fn().mockResolvedValue(undefined) }));
import { db } from "@/lib/db";
import { getPublicAdmissionMode } from "@/services/beta/public-presentation.service";

// GET /api/auth/beta-status now reads the mode through the bounded public read (getPublicAdmissionMode, which uses a
// dedicated pg pool and a raw statement timeout) instead of the shared Prisma client. This file mocks the Prisma client
// only, so the bounded read is stubbed here to the SAME legacy mapping the real one applies when no settings row exists
// (legacyEffectiveSettings, driven by PUBLIC_BETA_ENABLED); the bounded read itself is covered by
// root-route-admission-pool-starvation-hostile.db.test.ts and beta-status-route-bounded.test.ts.
vi.mock("@/services/beta/public-presentation.service", async () => {
  const platform = await import("@/services/beta/platform-settings.service");
  return { getPublicAdmissionMode: vi.fn(async () => platform.legacyEffectiveSettings().admissionMode) };
});

vi.mock("@/lib/db", () => ({
  db: {
    betaRequest: { findUnique: vi.fn().mockResolvedValue(null) },
    user: { findUnique: vi.fn() },
    // Administration V1: the pre-filter gate reads effective platform
    // settings first. No row -> legacy fallback (byte-identical to
    // pre-Administration-V1 PUBLIC_BETA_ENABLED-derived behavior) — see
    // platform-settings.service.ts.
    platformSetting: { findUnique: vi.fn().mockResolvedValue(null) },
  },
  withStatementTimeout: vi.fn(),
  getDbInstance: vi.fn().mockResolvedValue({}),
}));

function signupRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const VALID_BODY = {
  email: "kill-switch-test@example.com",
  workspaceName: "Kill Switch Co",
};

describe("POST /api/auth/signup — PUBLIC_BETA_ENABLED kill switch", () => {
  const originalFlag = process.env.PUBLIC_BETA_ENABLED;

  afterEach(() => {
    // vitest.setup.ts defaults this to "true" for the whole suite; restore
    // that default (or whatever ambient value preceded this file) so tests
    // in other files are never left seeing a flipped flag.
    if (originalFlag === undefined) delete process.env.PUBLIC_BETA_ENABLED;
    else process.env.PUBLIC_BETA_ENABLED = originalFlag;
  });

  it("BETA_DISABLED_SIGNUP_REFUSED: refuses with 403 when PUBLIC_BETA_ENABLED is not \"true\", even with an otherwise-perfect body", async () => {
    process.env.PUBLIC_BETA_ENABLED = "false";
    const { POST } = await import("@/app/api/auth/signup/route");
    const res = await POST(signupRequest(VALID_BODY) as never);
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.reason).toBe("beta_disabled");
  });

  it("BETA_DISABLED_SIGNUP_REFUSED: also refuses when the flag is entirely unset (fail-closed default)", async () => {
    delete process.env.PUBLIC_BETA_ENABLED;
    const { POST } = await import("@/app/api/auth/signup/route");
    const res = await POST(signupRequest(VALID_BODY) as never);
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.reason).toBe("beta_disabled");
  });

  it("BETA_DISABLED_SIGNUP_REFUSED: refuses for any near-true string other than the exact literal \"true\"", async () => {
    for (const value of ["True", "TRUE", "1", "yes", " true", "true "]) {
      process.env.PUBLIC_BETA_ENABLED = value;
      const { POST } = await import("@/app/api/auth/signup/route");
      const res = await POST(signupRequest(VALID_BODY) as never);
      expect(res.status, `value=${JSON.stringify(value)}`).toBe(403);
    }
  });

  it("BETA_ENABLED_SIGNUP_ALLOWED_TO_CONTINUE: with the flag \"true\", execution proceeds past the gate into validation rather than stopping at beta_disabled", async () => {
    process.env.PUBLIC_BETA_ENABLED = "true";
    const { POST } = await import("@/app/api/auth/signup/route");
    // A body with an empty business name is invalid — but proving it fails at
    // VALIDATION (not at the beta gate) is exactly what shows the gate let it
    // through. If the gate ran after validation this test would be unable to
    // tell the two failure modes apart; because the gate runs first, seeing a
    // validation-stage failure (400, not the gate's own 403/beta_disabled) IS
    // the proof.
    //
    // The route returns a governed Response.json for a ZodError rather than
    // throwing it (df1be6b: a raw throw from this bare, unwrapped handler
    // previously escaped to Next.js's default handler as an unparseable
    // generic 500, silently discarding the safe validation message) -- so
    // this asserts the resolved Response, not a rejection.
    const invalidBody = { email: VALID_BODY.email, workspaceName: "" };
    const res = await POST(signupRequest(invalidBody) as never);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    // A real, specific validation message -- proof this is the validation
    // stage failing, not a generic/accidental 500 masking some other error.
    expect(typeof json.error).toBe("string");
    expect(json.error.length).toBeGreaterThan(0);
    expect(json.error).not.toMatch(/prisma|stack|internal server error/i);
  });

  it("CLIENT_CANNOT_OVERRIDE_BETA_FLAG: a client-supplied flag-shaped field in the body has no effect while the server flag is false", async () => {
    process.env.PUBLIC_BETA_ENABLED = "false";
    const { POST } = await import("@/app/api/auth/signup/route");
    for (const spoof of [
      { PUBLIC_BETA_ENABLED: true },
      { publicBetaEnabled: true },
      { betaEnabled: true },
      { enabled: true },
    ]) {
      const res = await POST(signupRequest({ ...VALID_BODY, ...spoof }) as never);
      expect(res.status, JSON.stringify(spoof)).toBe(403);
      const json = await res.json();
      expect(json.reason, JSON.stringify(spoof)).toBe("beta_disabled");
    }
  });

  it("CLIENT_CANNOT_OVERRIDE_BETA_FLAG: GET /api/auth/beta-status is display-only and cannot itself open registration", async () => {
    process.env.PUBLIC_BETA_ENABLED = "false";
    const { GET } = await import("@/app/api/auth/beta-status/route");
    const statusRes = await GET();
    const statusJson = await statusRes.json();
    // Administration V1 correction: PUBLIC_BETA_ENABLED=false's legacy
    // mapping is INVITE_ONLY (not "closed") — the signup FORM must be
    // attempt-able (canAttemptSignupForm(INVITE_ONLY) === true) so an
    // invited visitor can actually submit it; the real per-email admission
    // decision is still made server-side, which is exactly what the rest of
    // this test proves.
    expect(statusJson.enabled).toBe(true);
    expect(statusJson.admissionMode).toBe("INVITE_ONLY");

    // Even if a compromised/modified client believed beta were enabled (or
    // simply lied about it), the signup route re-checks admission itself
    // (mode + real per-email invited status) and refuses this uninvited
    // email regardless of what beta-status returned.
    const { POST } = await import("@/app/api/auth/signup/route");
    const res = await POST(signupRequest(VALID_BODY) as never);
    expect(res.status).toBe(403);
  });

  it("CLOSED admission mode: GET /api/auth/beta-status correctly reports enabled=false (the form-hiding case)", async () => {
    vi.mocked(getPublicAdmissionMode).mockResolvedValueOnce("CLOSED");
    const { GET } = await import("@/app/api/auth/beta-status/route");
    const statusJson = await (await GET()).json();
    expect(statusJson.enabled).toBe(false);
    expect(statusJson.admissionMode).toBe("CLOSED");
  });
});
