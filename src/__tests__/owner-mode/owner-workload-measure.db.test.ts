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
    await db.ownerActionAssignment.deleteMany({ where: { workspaceId: { in: [ws, other] } } });
    await db.workspace.deleteMany({ where: { id: { in: [ws, other] } } });
    await db.user.delete({ where: { id: user } }).catch(() => undefined);
  });

  it("nothing recorded => null share and no change claimed (unknown stays unknown)", async () => {
    const m = await measureOwnerWorkload(ws, NOW);
    expect(m.current.ownerShare).toBeNull();
    expect(m.ownerDecisionsChange).toBeNull();
  });

  it("counts owner decisions vs handled vs delegated per window, reports the change, and is workspace-isolated", async () => {
    for (let i = 0; i < 5; i++) await ev(ws, ago(10 + i * 0.1), true, false); // previous window: 5 owner decisions
    for (let i = 0; i < 2; i++) await ev(ws, ago(2 + i * 0.1), true, false);  // current: 2 owner decisions
    for (let i = 0; i < 6; i++) await ev(ws, ago(1 + i * 0.1), false, true);  // current: 6 handled by OpsIQ
    await ev(other, ago(1), true, false);                                     // other tenant: must not leak
    await db.ownerActionAssignment.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz, idempotencyKey: randomUUID(), actionId: "a1", actionDomain: "finance", assignedTo: "manager", assignedById: user, createdBy: user, status: "COMPLETED", createdAt: ago(3), updatedAt: ago(1) } });
    const m = await measureOwnerWorkload(ws, NOW);
    expect(m.current).toMatchObject({ ownerDecisions: 2, handledByOpsIQ: 6, delegated: 1, delegatedCompleted: 1 });
    expect(m.current.ownerShare).toBeCloseTo(2 / 8);
    expect(m.previous.ownerDecisions).toBe(5);
    expect(m.ownerDecisionsChange).toBe(-3);
    expect((await measureOwnerWorkload(other, NOW)).current.ownerDecisions).toBe(1);
  });
});
