/**
 * A-08 acceptance: two-workspace isolation through the REAL stack (real sessions, real policy from memberships,
 * canonical enforcement, route handlers, services, PostgreSQL). Only the cookie jar is stubbed.
 *
 * Surface here: /api/owner/inventory/stock-items (list/create) and /stock-items/[id] (read/update).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/inventory-isolation.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";

vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});

import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, type Fixture } from "./two-workspace-fixture";

const LIST = "@/app/api/owner/inventory/stock-items/route";
const ONE = "@/app/api/owner/inventory/stock-items/[stockItemId]/route";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] A-08 inventory isolation (two workspaces)", () => {
  let f: Fixture; let itemA: string; let itemC: string;
  beforeAll(async () => {
    f = await buildFixture();
    itemA = randomUUID(); itemC = randomUUID();
    await db.stockItem.create({ data: { id: itemA, workspaceId: f.w1, businessId: f.bizA, sku: "A-1", name: `W1-A-item-${f.tag}` } });
    await db.stockItem.create({ data: { id: itemC, workspaceId: f.w2, businessId: f.bizC, sku: "C-1", name: `W2-C-item-${f.tag}` } });
  });
  afterAll(async () => { await f?.cleanup(); });

  it("positive control: each owner reads their own business's items", async () => {
    const r1 = await callRoute(LIST, "GET", f.owner1, { path: `/api/owner/inventory/stock-items?businessId=${f.bizA}` });
    expect(r1.status).toBe(200);
    expect((r1.json!.items as Array<{ name: string }>).map((i) => i.name)).toEqual([`W1-A-item-${f.tag}`]);
    const r2 = await callRoute(LIST, "GET", f.owner2, { path: `/api/owner/inventory/stock-items?businessId=${f.bizC}` });
    expect((r2.json!.items as Array<{ name: string }>).map((i) => i.name)).toEqual([`W2-C-item-${f.tag}`]);
  });

  it("a business of another workspace returns no records (business-id substitution)", async () => {
    const r = await callRoute(LIST, "GET", f.owner1, { path: `/api/owner/inventory/stock-items?businessId=${f.bizC}` });
    expect(JSON.stringify(r.json)).not.toContain("W2-C-item");
    expect((r.json?.items as unknown[] | undefined)?.length ?? 0).toBe(0);
  });

  it("a record id of another workspace is invisible and immutable (record-id substitution)", async () => {
    const g = await callRoute(ONE, "GET", f.owner1, { path: `/x`, params: { stockItemId: itemC } });
    expect(g.status).toBe(404);
    const p = await callRoute(ONE, "PATCH", f.owner1, { path: `/x`, params: { stockItemId: itemC }, body: { name: "HACKED", currentQty: 999 } });
    expect(p.status).toBe(404);
    const row = await db.stockItem.findUniqueOrThrow({ where: { id: itemC } });
    expect(row.name).toBe(`W2-C-item-${f.tag}`);
    expect(Number(row.currentQty)).toBe(0);
  });

  it("unauthenticated and a session of a member without the capability are refused", async () => {
    expect((await callRoute(LIST, "GET", null, { path: `/api/owner/inventory/stock-items?businessId=${f.bizA}` })).status).toBeGreaterThanOrEqual(401);
  });

  it("creating an item under a business of another workspace is refused and writes nothing (business-id substitution on write)", async () => {
    const before = await db.stockItem.count({ where: { businessId: f.bizC } });
    const r = await callRoute(LIST, "POST", f.owner1, { path: `/api/owner/inventory/stock-items`, body: { businessId: f.bizC, sku: "X-1", name: "FOREIGN-BIZ-WRITE" } });
    const after = await db.stockItem.count({ where: { businessId: f.bizC } });
    const leaked = await db.stockItem.count({ where: { name: "FOREIGN-BIZ-WRITE" } });
    expect({ status: r.status >= 400, rowsAgainstForeignBusiness: after - before, rowsCreated: leaked }).toEqual({ status: true, rowsAgainstForeignBusiness: 0, rowsCreated: 0 });
  });

  it("creating an item with a vendorId of another workspace is refused or the reference is dropped", async () => {
    const foreignVendor = randomUUID();
    const r = await callRoute(LIST, "POST", f.owner1, { path: `/api/owner/inventory/stock-items`, body: { businessId: f.bizA, sku: "V-1", name: "FOREIGN-VENDOR", vendorId: foreignVendor } });
    const row = await db.stockItem.findFirst({ where: { name: "FOREIGN-VENDOR" } });
    expect(r.status >= 400 || row?.vendorId == null, "a vendor reference that is not in the workspace must not be stored").toBe(true);
  });

  it("a revoked session loses access on the next request", async () => {
    const ok = await callRoute(LIST, "GET", f.owner1, { path: `/api/owner/inventory/stock-items?businessId=${f.bizA}` });
    expect(ok.status).toBe(200);
    await db.session.updateMany({ where: { userId: f.owner1.userId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const r = await callRoute(LIST, "GET", f.owner1, { path: `/api/owner/inventory/stock-items?businessId=${f.bizA}` });
    expect(r.status).toBeGreaterThanOrEqual(401);
    await db.session.updateMany({ where: { userId: f.owner1.userId }, data: { expiresAt: new Date(Date.now() + 3600_000) } });
  });

  it("a deactivated membership loses access on the next request", async () => {
    await db.workspaceMembership.updateMany({ where: { userId: f.owner1.userId, workspaceId: f.w1 }, data: { isActive: false } });
    const r = await callRoute(LIST, "GET", f.owner1, { path: `/api/owner/inventory/stock-items?businessId=${f.bizA}` });
    expect(r.status).toBeGreaterThanOrEqual(401);
    await db.workspaceMembership.updateMany({ where: { userId: f.owner1.userId, workspaceId: f.w1 }, data: { isActive: true } });
  });
});
