/** The synthetic demonstration is isolated: default-off, noindex, no I/O, no persistence, not discoverable. */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent } from "@testing-library/react";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import FinancialPerformancePreviewPage, { metadata } from "@/app/preview/financial-performance/page";

const ROOT = process.cwd();
const FORBIDDEN = /@\/lib\/db|@\/services\/(?!public-site\/)|prisma|getSession|getPolicyContext|withCanonicalEnforcement|paddle|stripe|\bfetch\(|XMLHttpRequest|localStorage|sessionStorage|document\.cookie|\$transaction|sendBeacon|process\.env\.(?!OPSIQ_SYNTHETIC_DEMO)/i;

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? sources(join(dir, d.name)) : [join(dir, d.name)],
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("isolation", () => {
  it("contains no database, auth, billing, network or storage code", () => {
    const files = [...sources("src/app/preview/financial-performance"), ...sources("src/domain/financial-performance-demo")];
    expect(files.length).toBeGreaterThan(8);
    for (const f of files) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src.match(FORBIDDEN)?.[0] ?? null, f).toBeNull();
    }
  });

  it("has no API route and is absent from the sitemap and public analytics allowlist", () => {
    expect(existsSync(join(ROOT, "src/app/api/preview"))).toBe(false);
    for (const f of ["src/services/public-site/sitemap.ts", "src/lib/analytics/public-page-analytics.ts"]) {
      expect(readFileSync(join(ROOT, f), "utf8")).not.toContain("financial-performance");
    }
  });

  it("is noindex", () => {
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
  });
});

describe("flag", () => {
  it("returns not-found unless the flag is exactly 1", () => {
    vi.stubEnv("OPSIQ_SYNTHETIC_DEMO", "");
    expect(() => FinancialPerformancePreviewPage()).toThrow();
    vi.stubEnv("OPSIQ_SYNTHETIC_DEMO", "true");
    expect(() => FinancialPerformancePreviewPage()).toThrow();
  });

  it("renders the labelled demonstration when enabled, with no network call", () => {
    vi.stubEnv("OPSIQ_SYNTHETIC_DEMO", "1");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    render(FinancialPerformancePreviewPage());
    expect(screen.getByRole("note").textContent).toMatch(/SYNTHETIC DEMONSTRATION/);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByText(/not a guarantee/i)).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("lets the owner approve a recommendation and records the audit entry", () => {
    vi.stubEnv("OPSIQ_SYNTHETIC_DEMO", "1");
    render(FinancialPerformancePreviewPage());
    fireEvent.click(screen.getAllByRole("button", { name: /owner: approved/i })[0]);
    expect(screen.getByText(/Owner approved the recommendation/)).toBeTruthy();
  });
});
