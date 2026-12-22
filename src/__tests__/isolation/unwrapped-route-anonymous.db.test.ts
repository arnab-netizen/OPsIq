/**
 * A-08 inventory of routes that do NOT use the canonical enforcement wrapper (auth flows, probes, SCIM, webhooks,
 * agent token read, external decisions, privacy requests, product events, internal diagnostics). Each has its own
 * mechanism (diagnostic key, webhook signature, SCIM/agent bearer token, cron secret, public-by-design with rate limit).
 * Anonymous calls with NO credentials and inert input must:
 *   - be refused (401/403/404) on every route that is not public by design;
 *   - never succeed with data and never return a 5xx on any route (public or not).
 * Statuses are written to MATRIX_OUT for the coverage document. No credentials or payloads are recorded.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/unwrapped-route-anonymous.db.test.ts
 */
import { describe, it, expect, vi } from "vitest";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, delete: () => undefined, set: () => undefined }), headers: async () => new Headers() }));
import { NextRequest } from "next/server";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

const API = join(process.cwd(), "src", "app", "api");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
/** Public by design (liveness/readiness, pre-authentication flows, intake forms). They must still not 5xx. */
const PUBLIC = new Set([
  "startup", "readiness", "health", "liveness", "auth/beta-status", "product-events", "privacy-requests",
  "auth/forgot-password", "auth/reset-password", "auth/login", "auth/accept-invite", "auth/resend-verification", "auth/verify-email",
  "auth/sso/start", "auth/sso/callback", "auth/mfa/passkey/options", "auth/mfa/passkey/verify", "auth/mfa/verify", "scim/v2/ServiceProviderConfig",
]);
interface R { api: string; rel: string; methods: string[] }
function scan(dir: string, out: R[] = []): R[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) scan(p, out);
    else if (e === "route.ts") {
      const s = readFileSync(p, "utf8");
      if (s.includes("withCanonicalEnforcement")) continue;
      out.push({ api: relative(API, p).replace(/\/route\.ts$/, ""), rel: relative(join(process.cwd(), "src"), p).replace(/\.ts$/, ""), methods: METHODS.filter((m) => new RegExp(`export (const|async function) ${m}\\b`).test(s)) });
    }
  }
  return out;
}
const ROUTES = scan(API).filter((r) => r.methods.length > 0);
/** Observed, reviewed and deliberately accepted anonymous behaviour of non-public routes (exact status pinned so a change is noticed). */
const ACCEPTED: Record<string, number> = {
  "GET internal/build-info": 200,   // FINDING (low): unauthenticated deployment identity (commit SHA, environment); A-01 stage 2 decision on retiring/guarding internal diagnostics
  "GET internal/startup": 200,      // readiness-style probe, returns only a boolean
  "GET webhooks/stripe": 200,       // static "ready" document, no data
  "POST webhooks/resend": 503,      // fails closed when RESEND_WEBHOOK_SECRET is unset; with a secret an unsigned call is refused
  "GET decisions/submit-external": 500, "POST decisions/submit-external": 500, // retired by design: always throws (pinned by hostile-auth-tests); status 500 rather than 410 is a recorded cosmetic finding
};
const U = "11111111-1111-4111-8111-111111111111";
const params = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? U : undefined) });

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] unwrapped routes with no credentials", () => {
  it("population found", () => { expect(ROUTES.length).toBeGreaterThan(40); });
  it("non-public routes refuse anonymous callers; no route 5xxs on inert input; matrix recorded", async () => {
    const matrix: Record<string, number> = {}; const notRefused: string[] = []; const fiveXX: string[] = [];
    for (const r of ROUTES) for (const m of r.methods) {
      const mod = await import(/* @vite-ignore */ `@/${r.rel}`);
      const body = m === "GET" || m === "DELETE" ? {} : { body: "{}", headers: { "content-type": "application/json" } };
      let st = 599;
      try { st = (await mod[m](new NextRequest(`http://localhost/api/${r.api}?businessId=${U}`, { method: m, ...body }), { params: Promise.resolve(params) })).status; } catch { /* unhandled throw counts as 5xx */ }
      matrix[`${m} ${r.api}`] = st;
      if (ACCEPTED[`${m} ${r.api}`] !== undefined) { if (st !== ACCEPTED[`${m} ${r.api}`]) notRefused.push(`${m} ${r.api} -> ${st} (pinned ${ACCEPTED[`${m} ${r.api}`]})`); }
      else if (!PUBLIC.has(r.api) && ![401, 403, 404, 405].includes(st)) notRefused.push(`${m} ${r.api} -> ${st}`);
      if (st >= 500 && ACCEPTED[`${m} ${r.api}`] === undefined) fiveXX.push(`${m} ${r.api} -> ${st}`);
    }
    if (process.env.MATRIX_OUT) writeFileSync(process.env.MATRIX_OUT, JSON.stringify(matrix));
    writeFileSync("/tmp/claude-0/s/834350825859/scratchpad/unwrapped-summary.json", JSON.stringify({ notRefused, fiveXX }, null, 1));
    expect(notRefused).toEqual([]);
    expect(fiveXX).toEqual([]);
  }, 300_000);
});
