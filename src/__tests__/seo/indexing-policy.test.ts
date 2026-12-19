/**
 * Indexing policy (rendered header configuration, not source text): private and utility routes carry
 * X-Robots-Tag noindex; public acquisition pages never do; non-production deployments are noindex as a whole.
 * Header rules use Next's path-to-regexp source syntax, so each source is converted to a RegExp the way Next does.
 */
import { pathToRegexp } from "next/dist/compiled/path-to-regexp";

type Rule = { source: string; headers: { key: string; value: string }[] };

async function loadRules(vercelEnv: string | undefined): Promise<Rule[]> {
  vi.resetModules();
  if (vercelEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = vercelEnv;
  const mod = await import("../../../next.config");
  return (await mod.default.headers!()) as Rule[];
}

function robotsFor(rules: Rule[], path: string): string[] {
  return rules
    .filter((r) => r.source !== "/(.*)" || r.headers.some((h) => h.key === "X-Robots-Tag"))
    .filter((r) => r.headers.some((h) => h.key === "X-Robots-Tag"))
    .filter((r) => (pathToRegexp(r.source) as unknown as RegExp).test(path))
    .flatMap((r) => r.headers.filter((h) => h.key === "X-Robots-Tag").map((h) => h.value));
}

const PUBLIC = ["/", "/about", "/beta", "/pricing", "/privacy", "/terms", "/refund-policy", "/resources", "/resources/profitable-but-short-on-cash", "/tools", "/agency", "/demo", "/firsttry-evidence", "/value", "/signup"];
const PRIVATE = ["/api/auth/signup", "/api/internal/cron/scheduler", "/dashboard", "/dashboard/x", "/admin/users", "/clients/1", "/owner/home", "/my-day", "/settings/security", "/onboarding", "/pay", "/login", "/forgot-password", "/reset-password", "/verify-email", "/resend-verification", "/accept-invite"];

describe("indexing policy — production", () => {
  afterEach(() => { delete process.env.VERCEL_ENV; });

  it("marks private, API and account-utility routes noindex", async () => {
    const rules = await loadRules("production");
    for (const p of PRIVATE) expect(robotsFor(rules, p), p).toContain("noindex, nofollow");
  });

  it("never marks a public acquisition page noindex in production", async () => {
    const rules = await loadRules("production");
    for (const p of PUBLIC) expect(robotsFor(rules, p), p).toEqual([]);
  });

  it("every public page the sitemap lists stays indexable (no private pattern overlaps a sitemap URL)", async () => {
    const rules = await loadRules("production");
    const { buildSitemap } = await import("@/services/public-site/sitemap");
    for (const entry of buildSitemap([])) {
      const path = new URL(entry.url).pathname;
      expect(robotsFor(rules, path), path).toEqual([]);
    }
  });
});

describe("indexing policy — non-production deployments", () => {
  afterEach(() => { delete process.env.VERCEL_ENV; });

  it("marks every path noindex on a Vercel preview deployment", async () => {
    const rules = await loadRules("preview");
    for (const p of [...PUBLIC, ...PRIVATE]) expect(robotsFor(rules, p), p).toContain("noindex, nofollow");
  });
});

describe("signup and login metadata", () => {
  it("signup has a distinct, admission-neutral title and canonical; login has its own title", async () => {
    const signup = (await import("@/app/signup/layout")).metadata;
    const login = (await import("@/app/login/layout")).metadata;
    expect(String(signup.title)).toMatch(/Create an OpsIQ account/);
    expect(signup.alternates?.canonical).toBe("https://opsiq.solutions/signup");
    expect(String(signup.description)).not.toMatch(/invite-only|invitation|open to everyone|sign up now|guarantee/i);
    expect(String(login.title)).toBe("Sign in | OpsIQ");
  });
});
