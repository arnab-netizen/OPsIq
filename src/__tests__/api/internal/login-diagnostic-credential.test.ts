import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("@/lib/security/diagnostic-key", () => ({ verifyDiagnosticKeyFromRequest: vi.fn(), isNonProductionEnvironment: vi.fn(() => true) }));
vi.mock("@/lib/db", () => ({ db: { user: { findFirst: vi.fn(), findUnique: vi.fn() } } }));

describe("login-diagnostic route holds no credential in source", () => {
  beforeEach(() => { vi.resetModules(); delete process.env.DIAGNOSTIC_DEMO_EMAIL; delete process.env.DIAGNOSTIC_DEMO_PASSWORD; });

  it("the source contains no literal account identity or password", () => {
    const src = readFileSync("src/app/api/internal/login-diagnostic/route.ts", "utf8");
    expect(src).not.toMatch(/const DEMO_(EMAIL|PASSWORD) = "/);
    expect(src).not.toMatch(/@demo\.local/);
  });

  it("without the diagnostic key it is a 404; with the key but no configured account it is a 409 and touches nothing", async () => {
    const { verifyDiagnosticKeyFromRequest } = await import("@/lib/security/diagnostic-key");
    const { db } = await import("@/lib/db");
    const { GET } = await import("@/app/api/internal/login-diagnostic/route");
    (verifyDiagnosticKeyFromRequest as ReturnType<typeof vi.fn>).mockReturnValue(false);
    expect((await GET({} as never)).status).toBe(404);
    (verifyDiagnosticKeyFromRequest as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const res = await GET({} as never);
    expect(res.status).toBe(409);
    expect((db as unknown as { user: { findFirst: ReturnType<typeof vi.fn> } }).user.findFirst).not.toHaveBeenCalled();
  });

  it("on a production deployment it is a 404 before the key is even checked and touches nothing", async () => {
    const mod = await import("@/lib/security/diagnostic-key");
    const { db } = await import("@/lib/db");
    const { GET } = await import("@/app/api/internal/login-diagnostic/route");
    (mod.isNonProductionEnvironment as ReturnType<typeof vi.fn>).mockReturnValue(false);
    (mod.verifyDiagnosticKeyFromRequest as ReturnType<typeof vi.fn>).mockReturnValue(true);
    process.env.DIAGNOSTIC_DEMO_EMAIL = "probe@example.invalid";
    process.env.DIAGNOSTIC_DEMO_PASSWORD = "configured-for-test";
    expect((await GET({} as never)).status).toBe(404);
    expect(mod.verifyDiagnosticKeyFromRequest).not.toHaveBeenCalled();
    expect((db as unknown as { user: { findUnique: ReturnType<typeof vi.fn> } }).user.findUnique).not.toHaveBeenCalled();
  });
});
