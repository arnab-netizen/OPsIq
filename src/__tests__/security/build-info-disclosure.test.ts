/**
 * A08-F08: /api/internal/build-info is the release-provenance probe consumed by the production acceptance workflows,
 * the paywall release tool and the runtime-proof scripts (they compare `commit` and `environment`). Until the owner decides
 * whether provenance moves behind the diagnostic key (which would require a production diagnostic credential that A-01
 * forbids) or to the hosting provider's deployment API, the response is pinned to an allowlist so that nothing beyond
 * provenance can ever be added to an anonymous response.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/internal/build-info/route";

afterEach(() => vi.unstubAllEnvs());

describe("internal/build-info disclosure allowlist", () => {
  it("exposes only commit, environment, timestamp and routeVersion, whatever the environment holds", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "a".repeat(40));
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgres://secret");
    vi.stubEnv("OPSIQ_DIAGNOSTIC_KEY", "k-secret");
    vi.stubEnv("VERCEL_GIT_COMMIT_MESSAGE", "private message");
    vi.stubEnv("VERCEL_GIT_REPO_OWNER", "owner");
    vi.stubEnv("VERCEL_URL", "x.vercel.app");
    const r = await GET(new NextRequest("http://localhost/api/internal/build-info"));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(Object.keys(body).sort()).toEqual(["commit", "environment", "routeVersion", "timestamp"]);
    const text = JSON.stringify(body);
    for (const leak of ["secret", "private message", "x.vercel.app", "owner"]) expect(text).not.toContain(leak);
  });
  it("answers 'unknown' rather than failing when no build metadata exists", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", ""); vi.stubEnv("VERCEL_ENV", "");
    const body = await (await GET(new NextRequest("http://localhost/api/internal/build-info"))).json();
    expect(typeof body.commit).toBe("string");
  });
});
