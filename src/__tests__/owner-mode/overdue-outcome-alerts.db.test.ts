/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows and seeded payloads are untyped */
/**
 * Overdue-outcome alerts (G3) on real Postgres: one idempotent in-app "overdue" alert per completed, un-outcomed
 * action past its authorised measurement deadline; an open window or a missing window raises nothing; a valid
 * extension suppresses/clears it; long-overdue escalates; recording the outcome resolves both alerts.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/overdue-outcome-alerts.db.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { scanOverdueOutcomeAlertsForWorkspace, outcomeOverdueAlertKey, outcomeOverdueEscalatedKey } from "@/services/owner-mode/overdue-outcome-alerts.service";

const actor = randomUUID();
const DAY = 86_400_000;
const now = new Date("2026-12-16T00:00:00Z");

beforeAll(async () => {
  await db.user.upsert({ where: { id: actor }, update: {}, create: { id: actor, email: `ooa-${actor}@example.com`, name: "OOA QA", isActive: true, updatedAt: new Date() } });
});

async function seed(withOwner = true) {
  const ws = randomUUID();
  await db.workspace.create({ data: { id: ws, name: "OOA WS", slug: `ooa-${ws.substring(0, 8)}` } });
  if (withOwner) await db.workspaceMembership.create({ data: { workspaceId: ws, userId: actor, role: "owner", isActive: true } as any });
  return ws;
}
const task = (ws: string, extra: Record<string, unknown> = {}) =>
  db.processExecutionTask.create({
    data: {
      id: randomUUID(), workspaceId: ws, taskKey: `ooa-${randomUUID()}`, sourceFamily: "PROCESS_CORRECTION", sourceFindingKey: "f", executionRoute: "OWNER_ACTION",
      actionOwner: "owner", approvalLevel: "NONE", status: "COMPLETED", requiredEvidence: [], evidenceRefs: [], completionCriteria: "c", reassessmentTrigger: "r",
      riskIfIgnored: "x", ownerVisibleSummary: "Fix the quote template", severity: "medium", priorityRank: 1,
      completedAt: new Date(now.getTime() - 10 * DAY), verificationWindowDays: 7, ...extra,
    } as any,
  });
async function cleanup(ws: string) {
  await db.alert.deleteMany({ where: { workspaceId: ws } });
  await db.processExecutionTaskProgress.deleteMany({ where: { workspaceId: ws } });
  await db.processExecutionTask.deleteMany({ where: { workspaceId: ws } });
  await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
  await db.workspace.delete({ where: { id: ws } }).catch(() => undefined);
}

describe("[db] overdue-outcome alerts", () => {
  it("raises one system-actor alert, is idempotent, and resolves it when the outcome is recorded", async () => {
    const ws = await seed();
    const t = await task(ws);
    const first = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(first).toMatchObject({ recipientFound: true, attempted: 1, created: 1, escalated: 0, failed: 0 });
    const alert = await db.alert.findFirst({ where: { workspaceId: ws, idempotencyKey: outcomeOverdueAlertKey(t.id) } });
    expect(alert).toMatchObject({ userId: actor, type: "overdue", channel: "in_app", severity: "medium", resolvedAt: null, entityId: t.id });
    const second = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(second).toMatchObject({ attempted: 0, created: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws } })).toBe(1);
    await db.processExecutionTask.update({ where: { id: t.id }, data: { status: "OUTCOME_RECORDED", outcomeId: "outcome-1" } });
    const third = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(third).toMatchObject({ attempted: 0, resolved: 1, failed: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws, resolvedAt: null } })).toBe(0);
    await cleanup(ws);
  });

  it("raises nothing for an open window, a missing window, or a fixture task", async () => {
    const ws = await seed();
    await task(ws, { completedAt: new Date(now.getTime() - 3 * DAY) });
    await task(ws, { verificationWindowDays: null });
    await task(ws, { isFixtureRecord: true });
    const r = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(r).toMatchObject({ recipientFound: true, attempted: 0, created: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws } })).toBe(0);
    await cleanup(ws);
  });

  it("a valid extension suppresses the alert and clears one already raised", async () => {
    const ws = await seed();
    const t = await task(ws);
    await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    await db.processExecutionTaskProgress.create({ data: { workspaceId: ws, taskId: t.id, actorId: actor, revisedDueAt: new Date(now.getTime() + 5 * DAY) } as any });
    const r = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(r).toMatchObject({ attempted: 0, resolved: 1 });
    expect(await db.alert.count({ where: { workspaceId: ws, resolvedAt: null } })).toBe(0);
    await cleanup(ws);
  });

  it("escalates a long-overdue outcome with a second high-severity alert and resolves both together", async () => {
    const ws = await seed();
    const t = await task(ws, { completedAt: new Date(now.getTime() - 30 * DAY) });
    const r = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(r).toMatchObject({ attempted: 1, created: 1, escalated: 1 });
    const esc = await db.alert.findFirst({ where: { workspaceId: ws, idempotencyKey: outcomeOverdueEscalatedKey(t.id) } });
    expect(esc).toMatchObject({ severity: "high", type: "overdue" });
    await db.processExecutionTask.update({ where: { id: t.id }, data: { status: "OUTCOME_RECORDED", outcomeId: "outcome-2" } });
    const done = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(done.resolved).toBe(2);
    expect(await db.alert.count({ where: { workspaceId: ws, resolvedAt: null } })).toBe(0);
    await cleanup(ws);
  });

  it("reports and raises nothing when the workspace has no active owner", async () => {
    const ws = await seed(false);
    await task(ws);
    const r = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(r).toMatchObject({ recipientFound: false, attempted: 0, created: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws } })).toBe(0);
    await cleanup(ws);
  });

  it("does not starve newer overdue tasks when more than one batch is overdue (eventual, bounded, idempotent)", async () => {
    const ws = await seed();
    const total = 205; // > MAX_PER_SCAN (200)
    for (let i = 0; i < total; i += 41) {
      await Promise.all(Array.from({ length: Math.min(41, total - i) }, (_, k) => task(ws, { completedAt: new Date(now.getTime() - 10 * DAY + (i + k) * 1000) })));
    }
    const first = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(first).toMatchObject({ attempted: 200, created: 200, failed: 0, moreRemaining: true });
    const second = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(second).toMatchObject({ attempted: 5, created: 5, failed: 0, moreRemaining: false });
    expect(await db.alert.count({ where: { workspaceId: ws, resolvedAt: null } })).toBe(total);
    const third = await scanOverdueOutcomeAlertsForWorkspace(ws, now);
    expect(third).toMatchObject({ attempted: 0, created: 0, resolved: 0, failed: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws } })).toBe(total);
    await cleanup(ws);
  }, 180_000);
});
