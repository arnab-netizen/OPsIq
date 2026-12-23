/**
 * A08-F08 (owner decision 2026-12-23: KEEP anonymous provenance; policy-resolved, implementation/acceptance tracked separately).
 * The endpoint may disclose ONLY the exact commit SHA and a normalised environment classification. Missing or invalid
 * provenance must fail release gates (503), never fabricate an identity. No caching. No side effects. No leakage.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as route from "@/app/api/internal/build-info/route";
import { PUBLIC_ROUTE_EXEMPTIONS, EXEMPTION_REASONS } from "@/domain/constants/public-route-exemptions";

const SHA = "0123456789abcdef0123456789abcdef01234567";
afterEach(() => vi.unstubAllEnvs());
const call = () => route.GET();

describe("internal/build-info — exact schema and identity", () => {
  it("returns exactly {commit, environment}, with the exact deployed SHA", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", SHA); vi.stubEnv("VERCEL_ENV", "production");
    const r = await call();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ commit: SHA, environment: "production" });
  });
  it.each(["production", "preview", "development"])("accepts the normalised environment %s", async (e) => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", SHA); vi.stubEnv("VERCEL_ENV", e);
    expect((await (await call()).json()).environment).toBe(e);
  });
  it("normalises case/whitespace of provenance but never invents a value", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", ` ${SHA.toUpperCase()} `); vi.stubEnv("VERCEL_ENV", " Production ");
    expect(await (await call()).json()).toEqual({ commit: SHA, environment: "production" });
  });
});

describe("internal/build-info — missing or invalid provenance fails closed", () => {
  const cases: Array<[string, string, string]> = [
    ["no commit", "", "production"], ["no environment", SHA, ""],
    ["short sha", "abc1234", "production"], ["non-hex sha", "z".repeat(40), "production"],
    ["unrecognised environment", SHA, "staging-secret-env"], ["sha with trailing text", SHA + " extra", "production"],
  ];
  it.each(cases)("%s → 503, fixed body, no fabricated identity", async (_n, sha, env) => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", sha); vi.stubEnv("VERCEL_ENV", env);
    const r = await call();
    expect(r.status).toBe(503);
    const text = await r.text();
    expect(JSON.parse(text)).toEqual({ error: "provenance_unavailable" });
    expect(text).not.toMatch(/unknown|commit|staging-secret-env/);
  });
});

describe("internal/build-info — non-disclosure, caching, side effects", () => {
  it("never serialises environment, configuration, repository, branch, database or dependency data", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", SHA); vi.stubEnv("VERCEL_ENV", "production");
    const planted: Record<string, string> = {
      DATABASE_URL: "postgres://u:dbpass-leak@db.internal/x", OPSIQ_DIAGNOSTIC_KEY: "diag-leak", VERCEL_GIT_COMMIT_REF: "branch-leak",
      VERCEL_GIT_REPO_SLUG: "repo-leak", VERCEL_GIT_REPO_OWNER: "owner-leak", VERCEL_GIT_COMMIT_MESSAGE: "message-leak",
      VERCEL_URL: "host-leak.vercel.app", VERCEL_REGION: "region-leak", AUTH_SECRET: "auth-leak", npm_package_version: "9.9.9-leak",
    };
    for (const [k, v] of Object.entries(planted)) vi.stubEnv(k, v);
    const r = await call();
    const text = await r.text();
    for (const leak of Object.values(planted)) expect(text).not.toContain(leak);
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["commit", "environment"]);
    for (const [k, v] of r.headers) expect(`${k}:${v}`).not.toMatch(/leak|vercel\.app/);
  });
  it("is never cached, on success or failure, so a release transition cannot serve a stale identity", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", SHA); vi.stubEnv("VERCEL_ENV", "production");
    expect((await call()).headers.get("cache-control")).toMatch(/no-store/);
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    expect((await call()).headers.get("cache-control")).toMatch(/no-store/);
    expect((route as { dynamic?: string }).dynamic).toBe("force-dynamic");
  });
  it("reflects a changed identity on the next request (no module-level memoisation)", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", SHA);
    expect((await (await call()).json()).commit).toBe(SHA);
    const next = "f".repeat(40);
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", next);
    expect((await (await call()).json()).commit).toBe(next);
  });
  it("is read-only: exports GET only, reads no request data and touches no database or other module", () => {
    expect(Object.keys(route).filter((k) => ["POST", "PUT", "PATCH", "DELETE"].includes(k))).toEqual([]);
    const src = readFileSync(join(process.cwd(), "src/app/api/internal/build-info/route.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/\b(req|request)\b|searchParams|headers\(|cookies\(|db\.|prisma|fetch\(/);
  });
});

describe("internal/build-info — registered disclosure boundary and consumer compatibility", () => {
  it("remains in the public-exemption registry with a rationale naming the narrow boundary", () => {
    expect(Object.values(PUBLIC_ROUTE_EXEMPTIONS).flat()).toContain("/api/internal/build-info");
    const reason = EXEMPTION_REASONS["/api/internal/build-info" as keyof typeof EXEMPTION_REASONS];
    expect(reason).toMatch(/commit SHA/);
    expect(reason).toMatch(/environment/);
  });
  it("every in-repo consumer reads only commit/environment (nothing depends on a removed field)", () => {
    const files = [
      ".github/workflows/production-owner-acceptance.yml", "scripts/release/lib/paywall-release.mjs",
      "scripts/stage7-probes/s7-i1-health-probe.mjs", "scripts/smoke-production-dashboard.ts",
    ];
    for (const f of files) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      expect(src, f).not.toMatch(/build-?info[\s\S]{0,400}(routeVersion|\.timestamp)/);
      expect(src, f).not.toMatch(/buildInfo\.(routeVersion|timestamp)/);
    }
  });
  it("release gates reject a 503/absent identity: the exact-SHA comparison cannot be satisfied by a missing commit", () => {
    const wf = readFileSync(join(process.cwd(), ".github/workflows/production-owner-acceptance.yml"), "utf8");
    expect(wf).toContain('"$DEPLOYED_SHA" != "$CHECKED_OUT_SHA"');
    expect(wf).toContain('"$DEPLOYED_ENV" != "production"');
  });
});
