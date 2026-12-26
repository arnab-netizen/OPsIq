/**
 * A-08: a write that names a business of ANOTHER workspace must be refused and must persist nothing, for every
 * business-scoped owner create path. (Real sessions, policy, enforcement, handlers and PostgreSQL.)
 * A positive control per path proves the same request is accepted for the caller's own business.
 *
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/foreign-business-write.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});

import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, type Fixture } from "./two-workspace-fixture";

interface Path {
  name: string; module: string; path: string;
  body: (businessId: string, marker: string) => unknown;
  count: (marker: string) => Promise<number>;
}
const PATHS: Path[] = [
  { name: "stock item", module: "@/app/api/owner/inventory/stock-items/route", path: "/api/owner/inventory/stock-items",
    body: (b, m) => ({ businessId: b, sku: m, name: m }), count: (m) => db.stockItem.count({ where: { name: m } }) },
  { name: "purchase order", module: "@/app/api/owner/procurement/purchase-orders/route", path: "/api/owner/procurement/purchase-orders",
    body: (b, m) => ({ businessId: b, poNumber: m, lineItems: [{ description: m, qty: 1, unitPrice: 10 }], totalAmount: 10 }), count: (m) => db.purchaseOrder.count({ where: { poNumber: m } }) },
  { name: "marketing campaign", module: "@/app/api/owner/marketing/campaigns/route", path: "/api/owner/marketing/campaigns",
    body: (b, m) => ({ businessId: b, name: m, channel: "email", budget: 100 }), count: (m) => db.marketingCampaign.count({ where: { name: m } }) },
  { name: "vendor", module: "@/app/api/owner/vendor/route", path: "/api/owner/vendor",
    body: (b, m) => ({ businessId: b, name: m }), count: (m) => db.vendorRecord.count({ where: { name: m } }) },
];

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] A-08 foreign-business writes", () => {
  let f: Fixture;
  beforeAll(async () => { f = await buildFixture(); });
  afterAll(async () => {
    await db.stockItem.deleteMany({ where: { workspaceId: { in: [f.w1, f.w2] } } }).catch(() => undefined);
    await db.purchaseOrder.deleteMany({ where: { workspaceId: { in: [f.w1, f.w2] } } }).catch(() => undefined);
    await db.marketingCampaign.deleteMany({ where: { workspaceId: { in: [f.w1, f.w2] } } }).catch(() => undefined);
    await db.vendorRecord.deleteMany({ where: { workspaceId: { in: [f.w1, f.w2] } } }).catch(() => undefined);
    await f?.cleanup();
  });

  for (const p of PATHS) {
    it(`${p.name}: positive control, own business accepted`, async () => {
      const m = `own-${p.name}-${f.tag}`.replace(/\s/g, "-");
      const r = await callRoute(p.module, "POST", f.owner1, { path: p.path, body: p.body(f.bizA, m) });
      expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
      expect(await p.count(m)).toBe(1);
    });
    it(`${p.name}: a business of another workspace is refused and nothing is persisted`, async () => {
      const m = `foreign-${p.name}-${f.tag}`.replace(/\s/g, "-");
      const r = await callRoute(p.module, "POST", f.owner1, { path: p.path, body: p.body(f.bizC, m) });
      expect({ refused: r.status >= 400, persisted: await p.count(m) }).toEqual({ refused: true, persisted: 0 });
    });
    it(`${p.name}: a business id that exists nowhere is refused and nothing is persisted`, async () => {
      const m = `ghost-${p.name}-${f.tag}`.replace(/\s/g, "-");
      const r = await callRoute(p.module, "POST", f.owner1, { path: p.path, body: p.body("00000000-0000-4000-8000-000000000001", m) });
      expect({ refused: r.status >= 400, persisted: await p.count(m) }).toEqual({ refused: true, persisted: 0 });
    });
  }

  describe("references to other records must also belong to the caller's workspace", () => {
    it("stock item with a vendorId of another workspace is refused and nothing is persisted", async () => {
      const vid = (await db.vendorRecord.create({ data: { id: crypto.randomUUID(), workspaceId: f.w2, businessId: f.bizC, name: `W2-vendor-${f.tag}`, bankVerified: false, relatedParty: false, createdBy: f.owner2.userId, updatedAt: new Date() } as never })).id;
      const m = `ref-vendor-${f.tag}`;
      const r = await callRoute(PATHS[0].module, "POST", f.owner1, { path: PATHS[0].path, body: { businessId: f.bizA, sku: m, name: m, vendorId: vid } });
      expect({ refused: r.status >= 400, persisted: await db.stockItem.count({ where: { name: m } }) }).toEqual({ refused: true, persisted: 0 });
    });
    it("purchase order with a line for a stock item of another workspace is refused and nothing is persisted", async () => {
      const sid = crypto.randomUUID();
      await db.stockItem.create({ data: { id: sid, workspaceId: f.w2, businessId: f.bizC, sku: "W2-S", name: `W2-stock-${f.tag}` } });
      const m = `ref-stock-${f.tag}`;
      const r = await callRoute(PATHS[1].module, "POST", f.owner1, { path: PATHS[1].path, body: { businessId: f.bizA, poNumber: m, lineItems: [{ stockItemId: sid, qty: 1 }] } });
      expect({ refused: r.status >= 400, persisted: await db.purchaseOrder.count({ where: { poNumber: m } }) }).toEqual({ refused: true, persisted: 0 });
    });
    it("positive control: own vendor and own stock item references are accepted", async () => {
      const vid = (await db.vendorRecord.create({ data: { id: crypto.randomUUID(), workspaceId: f.w1, businessId: f.bizA, name: `W1-vendor-${f.tag}`, bankVerified: false, relatedParty: false, createdBy: f.owner1.userId, updatedAt: new Date() } as never })).id;
      const m = `own-ref-${f.tag}`;
      const r = await callRoute(PATHS[0].module, "POST", f.owner1, { path: PATHS[0].path, body: { businessId: f.bizA, sku: m, name: m, vendorId: vid } });
      expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
    });
  });
});
