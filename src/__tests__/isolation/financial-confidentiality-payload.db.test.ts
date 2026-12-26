/**
 * R8 field-level financial confidentiality, proven on ACTUAL response payloads (not on the capability gate and not on the browser).
 * Distinctive sentinel figures are written into a business's financial snapshot; then every GET route of the application is called as
 * genuinely restricted identities that DO hold a valid business assignment (manager, worker, reviewer) plus a site-scoped submitter,
 * and no payload may contain any sentinel. Positive control: the owner's finance dashboard does return them (so the scan can see them).
 * Scope of the sentinels: revenue, payroll, cash on hand (bank balance), total debt, payables, rent, profit-relevant cost fields on
 * OwnerFinancialSnapshot. Budgets, supplier terms and strategic plans are NOT seeded here (see the coverage document: open).
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/financial-confidentiality-payload.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, cookieHolder, addMember, callRoute, type Fixture, type Identity } from "./two-workspace-fixture";

const SENTINELS = { revenue: 917263.41, payroll: 827364.52, cashOnHand: 736455.63, totalDebtOutstanding: 645546.74, payables: 554637.85, rent: 463728.96, costOfGoods: 372819.07 };
const NEEDLES = Object.values(SENTINELS).map(String);
const API = join(process.cwd(), "src", "app", "api");
const SKIP = /(cron|webhook|logout|stream|sse|events\/stream|qbo\/callback|oauth|health|metrics)/i;
function scan(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) scan(p, out);
    else if (e === "route.ts" && /export (const|async function) GET\b/.test(readFileSync(p, "utf8"))) out.push(relative(join(process.cwd(), "src"), p).replace(/\.ts$/, ""));
  }
  return out;
}
const ROUTES = scan(API).filter((r) => !SKIP.test(r));

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] R8 financial confidentiality — payload sweep", () => {
  let f: Fixture; let restricted: Identity[];
  async function get(rel: string, as: Identity, id: string): Promise<{ status: number; text: string }> {
    cookieHolder.token = as.token;
    try {
      const mod = await import(/* @vite-ignore */ `@/${rel}`);
      const params = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? id : undefined) });
      const req = new NextRequest(`http://localhost/${rel.replace(/^app\//, "")}?businessId=${id}&workspaceId=${f.w1}`, { method: "GET" });
      const res = await Promise.race([mod.GET(req, { params: Promise.resolve(params) }), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000))]) as Response;
      return { status: res.status, text: await res.text() };
    } catch { return { status: 599, text: "" }; }
  }

  beforeAll(async () => {
    f = await buildFixture();
    await db.ownerFinancialSnapshot.create({ data: { id: randomUUID(), workspaceId: f.w1, businessId: f.bizA, periodStart: new Date("2026-01-01"), periodEnd: new Date("2026-01-31"), currency: "USD", ...SENTINELS, dataConfidenceScore: 0.9, missingCriticalData: [], updatedAt: new Date() } as never });
    const m = await addMember(f, "r8m", { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: [f.locA], maxAmountCents: 100_000 });
    const w = await addMember(f, "r8w", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: m.userId, maxAmountCents: 100_000 });
    const rev = await addMember(f, "r8rev", { workspaceId: f.w1, role: "submitter", grant: "gep:proof_review_low_risk", maxAmountCents: 100_000 });
    for (const u of [m, w, rev]) await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: u.userId, businessId: f.bizA } as never });
    restricted = [m, w, rev, f.submitterA, f.approverA, f.verifierA];
  }, 90_000);
  afterAll(async () => { await f?.cleanup(); });

  it("scans a real route population (guards against matching nothing)", () => { expect(ROUTES.length).toBeGreaterThan(300); });

  it("positive control: the OWNER's finance dashboard payload carries the sentinels, so the scan can detect them", async () => {
    const r = await callRoute("@/app/api/owner/finance/dashboard/route", "GET", f.owner1, { path: `/api/owner/finance/dashboard?businessId=${f.bizA}` });
    expect(r.status).toBe(200);
    expect(NEEDLES.some((n) => JSON.stringify(r.json).includes(n))).toBe(true);
  });

  it("no GET route returns any financial sentinel to an assigned-but-restricted identity (payload scan, every route x every identity)", async () => {
    const leaks: string[] = []; let reached = 0;
    for (const as of restricted) {
      for (const rel of ROUTES) {
        const r = await get(rel, as, f.bizA);
        if (r.status === 200) reached += 1;
        const hit = NEEDLES.find((n) => r.text.includes(n));
        if (hit) leaks.push(`${as.email} ${rel} (${r.status}) contains ${hit}`);
      }
    }
    expect(leaks).toEqual([]);
    expect(reached).toBeGreaterThan(0); // the sweep did reach real, successful payloads (not only refusals)
  }, 600_000);
});
