/**
 * A-08 / wrapper audit: GET /api/export is a data export. Its handler returns a platform Response with a CSV/JSON body and
 * download/cache headers. Baseline: the canonical wrapper serialised that Response object, so the file arrived as `200 {}`
 * with none of the handler's headers. Also proves the export never contains another workspace's records.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/workspace-export.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, addMember, cookieHolder, type Fixture, type Identity } from "./two-workspace-fixture";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] workspace export keeps its file, headers and scope", () => {
  let f: Fixture; let viewer1: Identity; let viewer2: Identity;
  const item = (workspaceId: string, problem: string) => db.operatorItem.create({ data: { id: randomUUID(), workspaceId, problem, action: "act", impactExpected: 1, impactLow: 0, impactHigh: 2, confidence: 0.5, priorityScore: 1, updatedAt: new Date() } as never });
  beforeAll(async () => { f = await buildFixture(); await item(f.w1, "W1-secret-problem"); await item(f.w2, "W2-secret-problem");
    // The existing `client_team_member` role carries action:view (the export capability); the owner bundle does not.
    viewer1 = await addMember(f, "viewer1", { workspaceId: f.w1, role: "submitter", grant: "client_team_member" });
    viewer2 = await addMember(f, "viewer2", { workspaceId: f.w2, role: "submitter", grant: "client_team_member" });
  }, 60_000);
  afterAll(async () => { await db.operatorItem.deleteMany({ where: { workspaceId: { in: [f.w1, f.w2] } } }); await f?.cleanup(); });
  const get = async (as: Identity | null, format: string) => {
    cookieHolder.token = as?.token;
    const mod = await import("@/app/api/export/route");
    return mod.GET(new NextRequest(`http://localhost/api/export?format=${format}`), { params: Promise.resolve({}) });
  };

  it("a client team member gets a real CSV attachment with the handler's download and no-cache headers, containing only their workspace", async () => {
    const res = await get(viewer1, "csv");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const text = await res.text();
    expect(text).toContain("W1-secret-problem");
    expect(text).not.toContain("W2-secret-problem");
  });
  it("JSON format likewise; the other workspace's client team member sees only theirs", async () => {
    const a = await (await get(viewer1, "json")).text();
    const b = await (await get(viewer2, "json")).text();
    expect(a).toContain("W1-secret-problem"); expect(a).not.toContain("W2-secret-problem");
    expect(b).toContain("W2-secret-problem"); expect(b).not.toContain("W1-secret-problem");
  });
  it("an invalid format is a 4xx; anonymous and deactivated callers are refused; wrapper trace headers are still added", async () => {
    expect((await get(viewer1, "xml")).status).toBeGreaterThanOrEqual(400);
    expect([401, 403]).toContain((await get(f.owner1, "csv")).status); // characterised: the owner bundle has no action:view, so the owner cannot use this export route
    expect([401, 403]).toContain((await get(null, "csv")).status);
    expect([401, 403]).toContain((await get(f.revoked1, "csv")).status);
    expect((await get(viewer1, "csv")).headers.get("x-correlation-id")).toBeTruthy();
  });
});
