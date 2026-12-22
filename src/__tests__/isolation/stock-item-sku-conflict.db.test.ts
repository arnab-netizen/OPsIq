/**
 * A-08 side finding: a duplicate SKU in the same business must be a 409 conflict (not a 500) that discloses no
 * database detail; the same SKU in a different business stays legitimate (uniqueness is per workspace+business+sku).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/stock-item-sku-conflict.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, type Fixture } from "./two-workspace-fixture";

const LIST = "@/app/api/owner/inventory/stock-items/route";
const ONE = "@/app/api/owner/inventory/stock-items/[stockItemId]/route";
const P = "/api/owner/inventory/stock-items";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] stock item SKU uniqueness", () => {
  let f: Fixture;
  beforeAll(async () => { f = await buildFixture(); }, 60_000);
  afterAll(async () => { await db.stockItem.deleteMany({ where: { workspaceId: { in: [f.w1, f.w2] } } }); await f?.cleanup(); });
  const create = (biz: string, sku: string, as = f.owner1) => callRoute(LIST, "POST", as, { path: P, body: { businessId: biz, sku, name: `n-${sku}` } });

  it("a duplicate SKU in the same business is a 409 with no database detail, and the first record is untouched", async () => {
    expect((await create(f.bizA, "DUP-1")).status).toBe(201);
    const r = await create(f.bizA, "DUP-1");
    expect(r.status).toBe(409);
    const text = JSON.stringify(r.json).toLowerCase();
    for (const leak of ["prisma", "unique constraint", "stock_items", "p2002", "workspace_id", "select ", "insert "]) expect(text).not.toContain(leak);
    expect(await db.stockItem.count({ where: { workspaceId: f.w1, businessId: f.bizA, sku: "DUP-1" } })).toBe(1);
  });

  it("the same SKU in a different business, or in another workspace, remains legitimate", async () => {
    expect((await create(f.bizB, "DUP-1")).status).toBe(201);
    expect((await create(f.bizC, "DUP-1", f.owner2)).status).toBe(201);
  });

  it("concurrent duplicate submissions produce exactly one record: one 201 and the rest 409", async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => create(f.bizA, "RACE-1")));
    const codes = results.map((r) => r.status).sort();
    expect(codes).toEqual([201, 409, 409, 409]);
    expect(await db.stockItem.count({ where: { workspaceId: f.w1, businessId: f.bizA, sku: "RACE-1" } })).toBe(1);
  });

  it("renaming a SKU onto an existing one in the same business is a 409 and changes nothing", async () => {
    const a = (await create(f.bizA, "REN-A")).json as { id: string };
    await create(f.bizA, "REN-B");
    const r = await callRoute(ONE, "PATCH", f.owner1, { path: "/x", params: { stockItemId: a.id }, body: { sku: "REN-B" } });
    expect(r.status).toBe(409);
    expect((await db.stockItem.findUniqueOrThrow({ where: { id: a.id } })).sku).toBe("REN-A");
  });
});
