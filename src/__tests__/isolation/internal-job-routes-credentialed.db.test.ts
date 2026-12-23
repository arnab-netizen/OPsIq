/**
 * A-08 credentialed checks for the shared-secret job routes (cron scheduler and the reassessment scan): every wrong credential shape is refused,
 * an unset or weak secret fails closed, and only the exact secret reaches the work (positive control). Anonymous behaviour is in
 * unwrapped-route-anonymous.db.test.ts. Secrets here are throwaway test values; nothing is read from the environment of a real deployment.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/internal-job-routes-credentialed.db.test.ts
 */
import { describe, it, expect, afterEach, vi } from "vitest";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

const GOOD = "cron-secret-for-tests-0123456789";
const req = (method: string, auth?: string) => new Request("http://localhost/api/internal/x", { method, headers: auth === undefined ? {} : { authorization: auth } });
// (A header value with leading whitespace is trimmed by the Headers API itself, so it is not a distinct credential shape.)
const WRONG = [
  undefined, "", "Bearer ", "Bearer", `Bearer ${GOOD}x`, `Bearer ${GOOD.slice(0, -1)}`, `Bearer ${"x".repeat(GOOD.length)}`, `bearer ${GOOD}`, `Basic ${GOOD}`, GOOD, `Bearer  ${GOOD}`,
];

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] shared-secret job routes — credentialed behaviour", () => {
  const saved = { c: process.env.CRON_SECRET, s: process.env.SCHEDULER_INTERNAL_TOKEN };
  afterEach(() => { process.env.CRON_SECRET = saved.c; process.env.SCHEDULER_INTERNAL_TOKEN = saved.s; if (saved.c === undefined) delete process.env.CRON_SECRET; if (saved.s === undefined) delete process.env.SCHEDULER_INTERNAL_TOKEN; });

  it("cron scheduler: unset secret fails closed (even with a matching-looking header); every wrong credential shape is 401; the exact secret is accepted", async () => {
    const { GET } = await import("@/app/api/internal/cron/scheduler/route");
    delete process.env.CRON_SECRET;
    expect((await GET(req("GET", `Bearer ${GOOD}`))).status).toBe(401);
    expect((await GET(req("GET", "Bearer "))).status).toBe(401);
    process.env.CRON_SECRET = GOOD;
    for (const h of WRONG) expect((await GET(req("GET", h))).status, String(h)).toBe(401);
    const ok = await GET(req("GET", `Bearer ${GOOD}`));
    expect(ok.status).toBe(200); // positive control: the work ran
  }, 120_000);

  it("reassessment scan: unset, short (<16) and wrong tokens are 401 (disabled by default); the exact strong token is accepted", async () => {
    const { POST } = await import("@/app/api/internal/reassessment-scan/route");
    delete process.env.SCHEDULER_INTERNAL_TOKEN;
    expect((await POST(req("POST", `Bearer ${GOOD}`))).status).toBe(401);
    process.env.SCHEDULER_INTERNAL_TOKEN = "short-secret";
    expect((await POST(req("POST", "Bearer short-secret"))).status).toBe(401);
    process.env.SCHEDULER_INTERNAL_TOKEN = GOOD;
    for (const h of WRONG) expect((await POST(req("POST", h))).status, String(h)).toBe(401);
    const ok = await POST(req("POST", `Bearer ${GOOD}`));
    expect(ok.status).toBe(200);
  });

  it("the cron secret and the scan token are separate credentials: one never opens the other's route", async () => {
    const cron = await import("@/app/api/internal/cron/scheduler/route");
    const scan = await import("@/app/api/internal/reassessment-scan/route");
    process.env.CRON_SECRET = GOOD;
    process.env.SCHEDULER_INTERNAL_TOKEN = `${GOOD}-different`;
    expect((await scan.POST(req("POST", `Bearer ${GOOD}`))).status).toBe(401);
    expect((await cron.GET(req("GET", `Bearer ${GOOD}-different`))).status).toBe(401);
  }, 120_000);
});
