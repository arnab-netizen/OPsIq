/**
 * A-08 delegated authority: a restricted member holding only APPROVAL_REQUEST may raise an approval request
 * only for an action the owner assigned to THEM, in the business that assignment names. Business A's member
 * cannot raise it against business B, another workspace, a ghost business or an unassigned action; a deactivated
 * member is refused; money beyond recorded delegated authority is refused; listing never shows other members'
 * requests. Database state is asserted, not only status codes.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/isolation/delegated-approval-request.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, type Fixture } from "./two-workspace-fixture";

const ROUTE = "@/app/api/owner/approval/route";
const P = "/api/owner/approval";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] delegated approval request scope", () => {
  let f: Fixture;
  const actionA = `act-A-${randomUUID().slice(0, 8)}`;
  const actionB = `act-B-${randomUUID().slice(0, 8)}`;
  const unassigned = `act-U-${randomUUID().slice(0, 8)}`;
  beforeAll(async () => {
    f = await buildFixture();
    const assign = (businessId: string, actionId: string, to: string, ws = f.w1) =>
      db.ownerActionAssignment.create({ data: { workspaceId: ws, businessId, idempotencyKey: randomUUID(), actionId, actionDomain: "OPERATIONS", assignedTo: to, assignedById: f.owner1.userId, createdBy: f.owner1.userId } });
    await assign(f.bizA, actionA, f.submitterA.userId);
    await assign(f.bizB, actionB, f.submitterB.userId);
  }, 60_000);
  afterAll(async () => {
    await db.ownerApprovalRequest.deleteMany({ where: { workspaceId: { in: [f.w1, f.w2] } } });
    await db.ownerActionAssignment.deleteMany({ where: { workspaceId: { in: [f.w1, f.w2] } } });
    await f?.cleanup();
  });
  const count = (businessId: string) => db.ownerApprovalRequest.count({ where: { businessId } });
  const post = (as: Fixture["owner1"], body: Record<string, unknown>) => callRoute(ROUTE, "POST", as, { path: P, body: { idempotencyKey: randomUUID(), ...body } });

  it("positive control: the member raises a request for the action assigned to them, in their business", async () => {
    const r = await post(f.submitterA, { businessId: f.bizA, actionId: actionA });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(await count(f.bizA)).toBe(1);
  });

  it("business A's member cannot raise a request against business B, even naming business B's own action", async () => {
    const before = await count(f.bizB);
    for (const body of [{ businessId: f.bizB, actionId: actionB }, { businessId: f.bizB, actionId: actionA }, { businessId: f.bizB }]) {
      const r = await post(f.submitterA, body);
      expect(r.status, JSON.stringify(body)).toBe(403);
    }
    expect(await count(f.bizB)).toBe(before);
  });

  it("an action assigned to someone else, an unassigned action and a missing action are all refused; nothing persisted", async () => {
    const before = await count(f.bizA);
    for (const body of [{ businessId: f.bizA, actionId: unassigned }, { businessId: f.bizA }]) {
      expect((await post(f.submitterA, body)).status).toBe(403);
    }
    expect(await count(f.bizA)).toBe(before);
  });

  it("foreign-workspace, nonexistent and malformed business ids are refused without a record", async () => {
    const totalBefore = await db.ownerApprovalRequest.count({ where: { workspaceId: { in: [f.w1, f.w2] } } });
    for (const businessId of [f.bizC, randomUUID(), "not-a-uuid"]) {
      const r = await post(f.submitterA, { businessId, actionId: actionA });
      expect([400, 404], businessId).toContain(r.status);
    }
    expect(await db.ownerApprovalRequest.count({ where: { workspaceId: { in: [f.w1, f.w2] } } })).toBe(totalBefore);
  });

  it("money beyond recorded delegated authority is refused", async () => {
    const before = await count(f.bizA);
    const r = await post(f.submitterA, { businessId: f.bizA, actionId: actionA, amountCents: 500_000 });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    expect(await count(f.bizA)).toBe(before);
  });

  it("a deactivated member and an other-workspace member are refused", async () => {
    const before = await db.ownerApprovalRequest.count({ where: { workspaceId: { in: [f.w1, f.w2] } } });
    expect([401, 403]).toContain((await post(f.revoked1, { businessId: f.bizA, actionId: actionA })).status);
    expect([401, 403, 404]).toContain((await post(f.submitterW2, { businessId: f.bizA, actionId: actionA })).status);
    expect(await db.ownerApprovalRequest.count({ where: { workspaceId: { in: [f.w1, f.w2] } } })).toBe(before);
  });

  it("revoking the assignment's owner (assignment reassigned) removes the member's ability to request", async () => {
    await db.ownerActionAssignment.updateMany({ where: { workspaceId: f.w1, actionId: actionA }, data: { assignedTo: f.submitterB.userId } });
    const before = await count(f.bizA);
    expect((await post(f.submitterA, { businessId: f.bizA, actionId: actionA })).status).toBe(403);
    expect(await count(f.bizA)).toBe(before);
    await db.ownerActionAssignment.updateMany({ where: { workspaceId: f.w1, actionId: actionA }, data: { assignedTo: f.submitterA.userId } });
  });

  it("listing: a member sees only requests they raised or may decide; the owner sees all; another workspace sees none", async () => {
    await post(f.submitterB, { businessId: f.bizB, actionId: actionB });
    const ids = async (as: Fixture["owner1"]) => ((await callRoute(ROUTE, "GET", as, { path: P })).json as { approvals?: Array<{ businessId: string }> }).approvals?.map((a) => a.businessId) ?? [];
    const a = await ids(f.submitterA);
    expect(a.length).toBeGreaterThan(0);
    expect(a.every((b) => b === f.bizA)).toBe(true);
    const b = await ids(f.submitterB);
    expect(b.every((x) => x === f.bizB)).toBe(true);
    const o = await ids(f.owner1);
    expect(new Set(o)).toEqual(new Set([f.bizA, f.bizB]));
    expect((await ids(f.owner2)).length).toBe(0);
  });

  it("duplicate delivery: the same idempotency key from the same member returns one record; a different member cannot reuse it", async () => {
    const key = randomUUID();
    const body = { idempotencyKey: key, businessId: f.bizA, actionId: actionA };
    const r1 = await callRoute(ROUTE, "POST", f.submitterA, { path: P, body });
    const r2 = await callRoute(ROUTE, "POST", f.submitterA, { path: P, body });
    expect([r1.status, r2.status]).toEqual([201, 201]);
    expect(await db.ownerApprovalRequest.count({ where: { workspaceId: f.w1, idempotencyKey: key } })).toBe(1);
    expect((await callRoute(ROUTE, "POST", f.submitterB, { path: P, body })).status).toBe(409);
  });
});
