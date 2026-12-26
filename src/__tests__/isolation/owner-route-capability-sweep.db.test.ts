/**
 * A-08 route classification, enforced: every /api/owner route whose declared capabilities are ONLY the owner
 * bundle (OWNER_VIEW / OWNER_MANAGE / OWNER_ONBOARD) must refuse every genuinely restricted identity (invited
 * approver/submitter members, an owner-granted verifier, a deactivated member, a member of another workspace) for
 * EVERY exported method, before any handler logic runs. The classification is derived from the route source, so a
 * newly added owner route is covered automatically. Real sessions, policy, canonical enforcement and PostgreSQL.
 *
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/owner-route-capability-sweep.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});

import { NextRequest } from "next/server";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, cookieHolder, type Fixture, type Identity } from "./two-workspace-fixture";

const OWNER_BUNDLE = new Set(["OWNER_VIEW", "OWNER_MANAGE", "OWNER_ONBOARD"]);
const API = join(process.cwd(), "src", "app", "api", "owner");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

interface RouteInfo { rel: string; methods: string[]; caps: string[] }
function scan(dir: string, out: RouteInfo[] = []): RouteInfo[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) scan(p, out);
    else if (e === "route.ts") {
      const s = readFileSync(p, "utf8");
      const methods = METHODS.filter((m) => new RegExp(`export (const|async function) ${m}\\b`).test(s));
      out.push({ rel: relative(join(process.cwd(), "src"), p).replace(/\.ts$/, ""), methods: [...methods], caps: [...new Set([...s.matchAll(/CAPABILITIES\.([A-Z_]+)/g)].map((m) => m[1]))] });
    }
  }
  return out;
}
const ROUTES = scan(API);
const OWNER_ONLY = ROUTES.filter((r) => r.caps.length > 0 && r.caps.every((c) => OWNER_BUNDLE.has(c)) && r.methods.length > 0);
const uuid = "11111111-1111-4111-8111-111111111111";
const params = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? uuid : undefined) });

async function status(rel: string, method: string, as: Identity): Promise<number> {
  cookieHolder.token = as.token;
  const mod = await import(/* @vite-ignore */ `@/${rel}`);
  const req = new NextRequest("http://localhost/api/owner/x?businessId=" + uuid, { method, ...(method !== "GET" && method !== "DELETE" ? { body: "{}", headers: { "content-type": "application/json" } } : {}) });
  try { return (await mod[method](req, { params: Promise.resolve(params) })).status; } catch { return 599; }
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] A-08 owner-only routes deny restricted identities (sweep)", () => {
  let f: Fixture;
  beforeAll(async () => { f = await buildFixture(); }, 60_000);
  afterAll(async () => { await f?.cleanup(); });

  it("the scan found the owner-only route population (guards against matching nothing)", () => {
    expect(ROUTES.length).toBeGreaterThan(250);
    expect(OWNER_ONLY.length).toBeGreaterThan(250);
  });

  it("every owner-only route method refuses every restricted identity before running any handler logic", async () => {
    const restricted: Array<[string, Identity]> = [
      ["approverA", f.approverA], ["submitterA", f.submitterA], ["submitterB", f.submitterB], ["verifierA", f.verifierA], ["revoked1", f.revoked1], ["submitterW2", f.submitterW2],
    ];
    const leaks: string[] = [];
    for (const r of OWNER_ONLY) for (const m of r.methods) for (const [name, id] of restricted) {
      const st = await status(r.rel, m, id);
      if (st !== 401 && st !== 403) leaks.push(`${name} ${m} ${r.rel} -> ${st}`);
    }
    expect(leaks).toEqual([]);
  }, 600_000);

  it("positive control: the owner is NOT refused by the capability gate on the same population (sample)", async () => {
    const sample = OWNER_ONLY.filter((r) => r.methods.includes("GET")).slice(0, 15);
    const refused: string[] = [];
    for (const r of sample) { const st = await status(r.rel, "GET", f.owner1); if (st === 401 || st === 403) refused.push(`${r.rel} -> ${st}`); }
    expect(refused).toEqual([]);
  }, 120_000);

  it("negative control: the sweep detects a route that does not refuse an identity (the owner presented as 'restricted')", async () => {
    const leaks: string[] = [];
    for (const r of OWNER_ONLY.filter((x) => x.methods.includes("GET")).slice(0, 10)) {
      const st = await status(r.rel, "GET", f.owner1);
      if (st !== 401 && st !== 403) leaks.push(r.rel);
    }
    expect(leaks.length).toBeGreaterThan(0);
  }, 120_000);
});
