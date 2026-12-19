/**
 * Registration security negative controls for the corrected signup DISPLAY behaviour.
 *
 * Property: the display state (open, invite, waitlist, closed, unresolved) never authorizes anything. POST /api/auth/signup
 * re-reads the governed admission mode on every request and decides with canAdmitSignup; nothing the client sends
 * (including a forged "admissionMode"/"enabled") or any earlier display answer can change that decision.
 * DB-free: the settings row and the BetaRequest lookup are mocked; refusals short-circuit before account creation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/infra/audit", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/infra/audit")>()), emitAuditEvent: vi.fn().mockResolvedValue(undefined) }));

const mocks = vi.hoisted(() => ({ betaRequest: vi.fn(), setting: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    betaRequest: { findUnique: mocks.betaRequest },
    user: { findUnique: vi.fn() },
    platformSetting: { findUnique: mocks.setting },
    workspace: { count: vi.fn().mockResolvedValue(0) },
  },
  withStatementTimeout: vi.fn(),
  getDbInstance: vi.fn().mockResolvedValue({}),
}));

import { canAdmitSignup, canAttemptSignupForm } from "@/domain/beta/admission";
import { presentationForAdmissionMode } from "@/domain/beta/public-presentation";

const row = (admissionMode: string) => ({ admissionMode, capacityLimit: 50, version: 1 });
const FORGED = { email: "invitee@example.com", workspaceName: "Invitee Co", admissionMode: "OPEN_BETA", enabled: true, betaEnabled: true, kind: "OPEN_BETA" };
const post = (body: unknown) =>
  new Request("http://localhost/api/auth/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => { vi.clearAllMocks(); mocks.betaRequest.mockResolvedValue({ status: "INVITED", invitedAt: new Date() }); });

describe("server-authoritative refusal, whatever the client claims", () => {
  it.each(["CLOSED", "WAITLIST"])("%s refuses even an INVITED email carrying forged open-state fields", async (mode) => {
    mocks.setting.mockResolvedValue(row(mode));
    const { POST } = await import("@/app/api/auth/signup/route");
    const res = await POST(post(FORGED) as never);
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("beta_disabled");
  });
  it("INVITE_ONLY refuses an email with no invitation, forged fields ignored", async () => {
    mocks.setting.mockResolvedValue(row("INVITE_ONLY"));
    mocks.betaRequest.mockResolvedValue(null);
    const { POST } = await import("@/app/api/auth/signup/route");
    const res = await POST(post(FORGED) as never);
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("beta_disabled");
  });
  it("INVITE_ONLY refuses an email whose request is only REQUESTED", async () => {
    mocks.setting.mockResolvedValue(row("INVITE_ONLY"));
    mocks.betaRequest.mockResolvedValue({ status: "REQUESTED" });
    const { POST } = await import("@/app/api/auth/signup/route");
    expect((await POST(post(FORGED) as never)).status).toBe(403);
  });
  it("INVITE_ONLY admits an INVITED email past the gate (reaches validation: 400, not 403)", async () => {
    mocks.setting.mockResolvedValue(row("INVITE_ONLY"));
    const { POST } = await import("@/app/api/auth/signup/route");
    const res = await POST(post({ email: FORGED.email, workspaceName: "" }) as never);
    expect(res.status).toBe(400);
  });
});

describe("admission-mode transitions and stale display answers", () => {
  it("every request re-reads the mode: OPEN_BETA then CLOSED then OPEN_BETA is decided per request, never cached", async () => {
    const { POST } = await import("@/app/api/auth/signup/route");
    const invalid = { email: FORGED.email, workspaceName: "" }; // admitted => 400 at validation, refused => 403
    const seen: number[] = [];
    for (const mode of ["OPEN_BETA", "CLOSED", "OPEN_BETA", "WAITLIST"]) {
      mocks.setting.mockResolvedValue(row(mode));
      seen.push((await POST(post(invalid) as never)).status);
    }
    expect(seen).toEqual([400, 403, 400, 403]);
  });
  it("an unreadable settings row fails closed rather than opening registration", async () => {
    mocks.setting.mockResolvedValue(row("not-a-mode"));
    const { POST } = await import("@/app/api/auth/signup/route");
    const res = await POST(post({ email: FORGED.email, workspaceName: "" }) as never);
    expect(res.status).not.toBe(200);
    expect(res.status).not.toBe(400); // 400 would mean the gate admitted it
  });
  it("a settings read failure fails closed", async () => {
    mocks.setting.mockRejectedValue(new Error("db down"));
    const { POST } = await import("@/app/api/auth/signup/route");
    const res = await POST(post({ email: FORGED.email, workspaceName: "" }) as never);
    expect([200, 400]).not.toContain(res.status);
  });
});

describe("pure decision matrix (capacity, invitation, waitlist, closed)", () => {
  it("canAdmitSignup is the same for every display state: only mode + invitation + capacity matter", () => {
    const expected: Record<string, (i: boolean, c: boolean) => boolean> = {
      CLOSED: () => false,
      WAITLIST: () => false,
      INVITE_ONLY: (i, c) => i && c,
      OPEN_BETA: (_i, c) => c,
    };
    for (const mode of Object.keys(expected)) for (const i of [true, false]) for (const c of [true, false]) {
      expect(canAdmitSignup(mode as never, i, c), `${mode} invited=${i} capacity=${c}`).toBe(expected[mode](i, c));
    }
  });
  it("the signup form is attemptable only where an email could be admitted", () => {
    expect(canAttemptSignupForm("CLOSED")).toBe(false);
    expect(canAttemptSignupForm("WAITLIST")).toBe(false);
    expect(canAttemptSignupForm("INVITE_ONLY")).toBe(true);
    expect(canAttemptSignupForm("OPEN_BETA")).toBe(true);
  });
});

describe("display state has no authority", () => {
  it("no display state other than OPEN_BETA offers a direct signup link, and UNRESOLVED opens nothing", () => {
    for (const v of ["OPEN_BETA", "INVITE_ONLY", "WAITLIST", "CLOSED", null, undefined, "x", 1]) {
      const p = presentationForAdmissionMode(v as never);
      expect(p.openRegistration).toBe(v === "OPEN_BETA");
      if (v !== "OPEN_BETA") expect(p.primaryCtaHref).toBe("/beta");
    }
  });
  it("the signup page never sends a display-derived field to the server and the server route does not read one", () => {
    const page = readFileSync(join(process.cwd(), "src/app/signup/page.tsx"), "utf8");
    const route = readFileSync(join(process.cwd(), "src/app/api/auth/signup/route.ts"), "utf8");
    const bodyStart = page.indexOf("JSON.stringify(");
    expect(bodyStart).toBeGreaterThan(-1);
    const sent = page.slice(bodyStart, bodyStart + 400);
    expect(sent).not.toMatch(/admissionMode|betaEnabled|accessUnknown|enabled/);
    expect(route).not.toMatch(/body\??\.admissionMode|data\.admissionMode|\.enabled\b/);
  });
});
