/** A08-F09 retirement acceptance: 410, fixed body, no cache, no work, no reactivation by input or method; RETIRED exempts nothing active. */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as route from "@/app/api/decisions/submit-external/route";
import { PUBLIC_ROUTE_EXEMPTIONS } from "@/domain/constants/public-route-exemptions";

const FIXED = { error: "This endpoint has been retired." };
const hostile = [
  new Request("http://x/api/decisions/submit-external", { method: "POST", body: JSON.stringify({ workspaceSlug: "w", decision: "approve", businessId: "b" }), headers: { "content-type": "application/json", authorization: "Bearer x", "x-opsiq-diagnostic-key": "k" } }),
  new Request("http://x/api/decisions/submit-external?workspaceSlug=w&action=activate", { method: "GET" }),
  new Request("http://x/api/decisions/submit-external", { method: "POST", body: "{not json", headers: { "content-type": "application/json" } }),
];

describe("decisions/submit-external retirement", () => {
  it("answers 410 with the identical fixed body whatever the method, input, credentials or malformed payload", async () => {
    for (const req of hostile) {
      const handler = req.method === "GET" ? route.GET : route.POST;
      const r = await (handler as (r: Request) => Promise<Response>)(req);
      expect(r.status).toBe(410);
      expect(await r.json()).toEqual(FIXED);
      expect(r.headers.get("cache-control")).toMatch(/no-store/);
    }
  });
  it("exposes only GET and POST (other methods fall to the framework's 405) and both are the same retired handler", () => {
    expect(Object.keys(route).filter((k) => /^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$/.test(k)).sort()).toEqual(["GET", "POST"]);
    expect(route.GET).toBe(route.POST);
  });
  it("the source reads no request, imports nothing and touches no persistence, notification or job code", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/decisions/submit-external/route.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/\bdb\b|prisma|emit|notify|queue|fetch\(|\.json\(\)|formData|text\(\)|cookies|headers\(/);
  });
  it("the RETIRED exemption category contains only this route and no route in it performs work (none is also an active wrapped route)", () => {
    const retired = (PUBLIC_ROUTE_EXEMPTIONS as Record<string, readonly string[]>).RETIRED;
    expect(retired).toEqual(["/api/decisions/submit-external"]);
    for (const p of retired) {
      const src = readFileSync(join(process.cwd(), "src/app", p, "route.ts"), "utf8");
      expect(src).not.toMatch(/withCanonicalEnforcement|withEnforcement|withRequestContext/);
    }
  });
});
