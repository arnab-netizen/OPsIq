/**
 * Measured owner workload from persisted attention events + delegated assignments — real PostgreSQL (throwaway DB only).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/owner-workload-measure.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { measureOwnerWorkload } from "@/services/owner-mode/owner-workload-measure.service";

const ws = randomUUID(); const other = randomUUID(); const user = randomUUID(); const biz = randomUUID();
const NOW = new Date("2026-12-07T12:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * 86400000);
const ev = (workspaceId: string, createdAt: Date, ownerDecisionRequired: boolean, handledByOpsIQ: boolean) =>
  db.ownerAttentionEvent.create({ data: { workspaceId, eventType: "t", severity: "low", disposition: ownerDecisionRequired ? "owner_decision" : "batch", ownerDecisionRequired, handledByOpsIQ, createdAt } });

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] measured owner workload", () => {
  beforeAll(async () => {
    await db.user.create({ data: { id: user, email: `wl-${user}@test.local`, name: "WL", isActive: true, updatedAt: new Date() } });
    for (const id of [ws, other]) await db.workspace.create({ data: { id, name: `WL ${id}`, slug: `wl-${id.slice(0, 8)}` } });
  });
  afterAll(async () => {
    await db.ownerAttentionEvent.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
    await db.ownerApprovalRequest.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
    await db.ownerActionAssignment.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
    await db.workspace.deleteMany({ where: { id: { in: [ws, other] } } });
    await db.user.delete({ where: { id: user } }).catch(() => undefined);
  });

  it("nothing recorded => null share and no change claimed (unknown stays unknown)", async () => {
    const m = await measureOwnerWorkload(ws, NOW);
    expect(m.current.ownerShare).toBeNull();
    expect(m.decisionsRequestedChange).toBeNull();
    expect(m.ownerShareChange).toBeNull();
  });

  it("requested != completed; overlap counted once; share is activity-normalised so a quieter week is not read as a reduction", async () => {
    for (let i = 0; i < 4; i++) await ev(ws, ago(10 + i * 0.1), true, false);  // previous: 4 requested, 0 handled => share 1
    for (let i = 0; i < 2; i++) await ev(ws, ago(2 + i * 0.1), true, false);   // current: 2 requested
    for (let i = 0; i < 6; i++) await ev(ws, ago(1 + i * 0.1), false, true);   // current: 6 handled-only
    await ev(ws, ago(1.5), true, true);                                         // overlap: requested AND handled => requested only
    await ev(other, ago(1), true, false);                                       // other tenant must not leak
    // only ONE of the requests was actually decided by the owner, another is still pending
    await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, requestedBy: user, createdBy: user, status: "APPROVED", decidedById: user, decidedAt: ago(1) } });
    await db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz, requestedBy: user, createdBy: user, status: "PENDING" } });
    await db.ownerActionAssignment.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz, idempotencyKey: randomUUID(), actionId: "a1", actionDomain: "finance", assignedTo: "manager", assignedById: user, createdBy: user, status: "COMPLETED", createdAt: ago(3), updatedAt: ago(1) } });
    const m = await measureOwnerWorkload(ws, NOW);
    expect(m.current).toMatchObject({ decisionsRequested: 3, decisionsCompleted: 1, handledByOpsIQ: 6, overlapping: 1, activityVolume: 9, delegated: 1, delegatedCompleted: 1 });
    expect(m.current.ownerShare).toBeCloseTo(3 / 9);
    expect(m.previous).toMatchObject({ decisionsRequested: 4, activityVolume: 4, ownerShare: 1 });
    expect(m.decisionsRequestedChange).toBe(-1);
    expect(m.ownerShareChange).toBeCloseTo(3 / 9 - 1);
    expect((await measureOwnerWorkload(other, NOW)).current.decisionsRequested).toBe(1);
  });
});
