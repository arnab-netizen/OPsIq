/**
 * A-08 side finding: a handler that returns a platform Response (errorToResponse / Response.json) must have its status
 * and body delivered. Baseline: the canonical wrapper serialised the Response object as data, so every such error
 * reached the client as `200 {}` and a refused or failed mutation looked like a success.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/raw-response-status.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, type Fixture } from "./two-workspace-fixture";

const U = "11111111-1111-4111-8111-111111111111";
describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] raw Response from a wrapped handler keeps its status", () => {
  let f: Fixture;
  beforeAll(async () => { f = await buildFixture(); }, 60_000);
  afterAll(async () => { await f?.cleanup(); });

  it("a validation failure is a 4xx with an error body, not 200 {}", async () => {
    const r = await callRoute("@/app/api/evidence-bundles/[bundleId]/route", "PUT", f.submitterA, { path: "/x", params: { bundleId: U }, body: {} });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    expect(JSON.stringify(r.json)).not.toBe("{}");
  });
  it("a missing bundle on a valid body is a 404-class refusal, not a success", async () => {
    const r = await callRoute("@/app/api/evidence-bundles/[bundleId]/items/route", "DELETE", f.submitterA, { path: "/x", params: { bundleId: U }, body: { bundleId: U, evidenceId: U } });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });
  it("a handler success that returns Response.json keeps its payload", async () => {
    const r = await callRoute("@/app/api/proof/submit/route", "POST", f.submitterA, { path: "/x", body: {} });
    expect(r.json).toMatchObject({ ok: false });
  });
});
