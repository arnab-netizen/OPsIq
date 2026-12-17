/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows and seeded payloads are untyped */
/**
 * Simulated L3/L4 execution consumer (G11) on real Postgres: current-fact re-read, fail-closed, idempotent, audited, task untouched.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-strategy/transfer-execution.db.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { runSimulatedTransferExecution } from "@/services/owner-strategy/transfer-execution.service";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";

const actor = randomUUID();
beforeAll(async () => {
  await db.user.upsert({ where: { id: actor }, update: {}, create: { id: actor, email: `te-${actor}@example.com`, name: "TE QA", isActive: true, updatedAt: new Date() } });
});
async function seed(extra: Record<string, unknown> = {}) {
  const ws = randomUUID();
  await db.workspace.create({ data: { id: ws, name: "TE WS", slug: `te-${ws.substring(0, 8)}` } });
  const taskKey = `te-${randomUUID()}`;
  const t = await db.processExecutionTask.create({ data: {
    id: randomUUID(), workspaceId: ws, taskKey, sourceFamily: "PROCESS_CORRECTION", sourceFindingKey: "f", executionRoute: "OWNER_ACTION", actionOwner: "owner",
    approvalLevel: "NONE", status: "APPROVED", requiredEvidence: [], evidenceRefs: [], completionCriteria: "c", reassessmentTrigger: "r", riskIfIgnored: "x",
    ownerVisibleSummary: "s", severity: "MEDIUM", priorityRank: 1, costEstimate: 100, ...extra } as any });
  return { ws, taskKey, id: t.id };
}
async function cleanup(ws: string) {
  await db.processExecutionTask.deleteMany({ where: { workspaceId: ws } });
  await db.workspace.delete({ where: { id: ws } }).catch(() => undefined);
}
const base = (ws: string, taskKey: string) => ({ workspaceId: ws, actorId: actor, taskKey, level: 3 as const, exposureLimit: 500 });

describe("[db] simulated transfer execution", () => {
  it("L3: executes once on a live approval, audits it, never mutates the task, and refuses a duplicate", async () => {
    const { ws, taskKey, id } = await seed();
    const r = await runSimulatedTransferExecution(base(ws, taskKey));
    expect(r).toMatchObject({ decision: "execute", executed: true, simulated: true });
    expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: id, eventName: AUDIT_EVENTS.OWNER_TRANSFER_EXECUTION_SIMULATED } })).toBe(1);
    expect((await db.processExecutionTask.findUnique({ where: { id } }))!.status).toBe("APPROVED");
    const again = await runSimulatedTransferExecution(base(ws, taskKey));
    expect(again).toMatchObject({ decision: "refuse", executed: false });
    expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: id, eventName: AUDIT_EVENTS.OWNER_TRANSFER_EXECUTION_SIMULATED } })).toBe(1);
    await cleanup(ws);
  });
  it("holds without approval, refuses over-limit/unknown exposure and closed tasks, and needs the owner for critical risk", async () => {
    const a = await seed({ status: "PROPOSED" });
    expect(await runSimulatedTransferExecution(base(a.ws, a.taskKey))).toMatchObject({ decision: "needs_owner", executed: false });
    const b = await seed({ costEstimate: 900 });
    expect(await runSimulatedTransferExecution(base(b.ws, b.taskKey))).toMatchObject({ decision: "refuse" });
    const c = await seed({ costEstimate: null });
    expect(await runSimulatedTransferExecution(base(c.ws, c.taskKey))).toMatchObject({ decision: "refuse" });
    const d = await seed({ status: "COMPLETED" });
    expect(await runSimulatedTransferExecution(base(d.ws, d.taskKey))).toMatchObject({ decision: "refuse" });
    const e = await seed({ severity: "CRITICAL" });
    expect(await runSimulatedTransferExecution(base(e.ws, e.taskKey))).toMatchObject({ decision: "needs_owner" });
    expect(await db.auditEvent.count({ where: { workspaceId: a.ws, eventName: AUDIT_EVENTS.OWNER_TRANSFER_EXECUTION_HELD } })).toBe(1);
    for (const x of [a, b, c, d, e]) await cleanup(x.ws);
  });
  it("L4 needs a live standing instruction and independent verification; absent ones hold", async () => {
    const { ws, taskKey } = await seed({ status: "PROPOSED" });
    const noStanding = await runSimulatedTransferExecution({ ...base(ws, taskKey), level: 4, independentVerification: true });
    expect(noStanding).toMatchObject({ decision: "needs_owner", executed: false });
    const noScope = await runSimulatedTransferExecution({ ...base(ws, taskKey), level: 4, standing: { scope: "marketing", actionType: "post" }, independentVerification: true });
    expect(noScope).toMatchObject({ decision: "needs_owner", executed: false });
    await cleanup(ws);
  });
  it("unknown task is not found", async () => {
    const { ws } = await seed();
    await expect(runSimulatedTransferExecution(base(ws, "nope"))).rejects.toThrow();
    await cleanup(ws);
  });
});
