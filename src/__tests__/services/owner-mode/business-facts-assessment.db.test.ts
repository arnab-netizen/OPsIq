/**
 * Business-facts assessment over persisted, owner-confirmed intakes (non-Finance) — real PostgreSQL (throwaway DB only).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/services/owner-mode/business-facts-assessment.db.test.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildCsvIntake } from "@/domain/owner-intake/engine";
import { INTAKE_FIELD_SPECS } from "@/domain/owner-intake/field-specs";
import { assessBusinessFacts } from "@/services/owner-mode/business-facts-assessment.service";

const ws = randomUUID(); const otherWs = randomUUID(); const user = randomUUID();
let biz: string;
const csv = (revenue: number) => `periodStart,periodEnd,currency,leads,qualifiedLeads,orders,revenue\n2026-04-01,2026-04-30,INR,100,40,20,${revenue}`;
async function addIntake(domain: string, revenue: number, over: Record<string, unknown> = {}, workspaceId = ws, businessId = biz) {
  const r = buildCsvIntake("csv_upload", csv(revenue), (INTAKE_FIELD_SPECS as any)[domain], { now: new Date("2026-05-01T00:00:00Z") });
  return db.ownerDataIntake.create({ data: { id: randomUUID(), workspaceId, businessId, source: r.source, targetDomain: domain, rowCount: r.rowCount, validationStatus: r.validationStatus, normalizationStatus: r.normalizationStatus, mappedFields: r.mappedFields, unmappedColumns: r.unmappedColumns, records: r.records as any, errorReport: r.errorReport as any, ownerConfirmed: true, confirmedAt: new Date(), confirmedBy: user, ...over } as any });
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] business-facts assessment", () => {
  beforeAll(async () => {
    await db.user.create({ data: { id: user, email: `bf-${user}@test.local`, name: "BF", isActive: true, updatedAt: new Date() } });
    for (const id of [ws, otherWs]) await db.clientAccount.create({ data: { id, name: `BF ${id}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    biz = (await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "BF Co", businessType: "retail", createdBy: user } })).id;
  });
  afterAll(async () => {
    await db.ownerDataIntake.deleteMany({ where: { workspaceId: { in: [ws, otherWs] } } });
    await db.ownerBusiness.deleteMany({ where: { workspaceId: ws } });
  });

  it("no confirmed non-Finance intake → INSUFFICIENT_DATA, blocking final recommendations (unknown stays unknown)", async () => {
    await addIntake("sales", 500000, { ownerConfirmed: false });
    await addIntake("finance", 500000);
    const a = await assessBusinessFacts(ws, biz);
    expect(a.intakesUsed).toBe(0);
    expect(a.permission).toBe("INSUFFICIENT_DATA");
    expect(a.blocksFinalRecommendation).toBe(true);
  });

  it("one confirmed sales intake is used; a conflicting second source for the same period is detected and blocks high confidence", async () => {
    await addIntake("sales", 500000);
    const one = await assessBusinessFacts(ws, biz);
    expect(one.intakesUsed).toBe(1);
    expect(one.hasBlockingContradiction).toBe(false);
    await addIntake("sales", 900000);
    const two = await assessBusinessFacts(ws, biz);
    expect(two.intakesUsed).toBe(2);
    expect(two.contradictions.length).toBeGreaterThan(0);
    expect(two.hasBlockingContradiction).toBe(true);
    expect(two.blocksHighConfidence || two.blocksFinalRecommendation).toBe(true);
  });

  it("is tenant isolated: another workspace's business is not found and its intakes never contribute", async () => {
    await expect(assessBusinessFacts(otherWs, biz)).rejects.toThrow(/not found/i);
    await addIntake("sales", 1, {}, otherWs, biz);
    expect((await assessBusinessFacts(ws, biz)).intakesUsed).toBe(2);
  });
});
