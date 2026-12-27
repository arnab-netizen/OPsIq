import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

/**
 * Canonical effective action fields (dueAt + linked-recommendation priority) — DB proof.
 *
 * The Action table has no priority and no dueDate column. services/actions/engagement-actions.ts resolves them for the engagement
 * read-models, the lifecycle (critical-block re-evaluation, state listing order) and impact-delta. These tests pin the contract that
 * matters: tenant isolation of the recommendation lookup, a missing/dangling/non-critical recommendation never becomes critical, the
 * dueAt value is passed through unchanged, and the ordering/trigger consumers behave on real rows. Only the re-evaluation fan-out is stubbed.
 */
const { triggerReEvaluation } = vi.hoisted(() => ({ triggerReEvaluation: vi.fn().mockResolvedValue({ auditEventId: "ae" }) }));
vi.mock("@/services/re-evaluation", () => ({ triggerReEvaluation }));

import { findEngagementActions, withEffectiveActionFields } from "@/services/actions/engagement-actions";
import { getActionsByEngagementAndState, transitionActionState } from "@/services/action-lifecycle";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] effective action fields (dueAt + linked recommendation priority)", () => {
  const stamp = randomUUID();
  const actor = randomUUID();
  const wsA = randomUUID();
  const wsB = randomUUID();
  const clientId = randomUUID();
  const engA = randomUUID();
  const engB = randomUUID();
  const actionIds: string[] = [];
  const recIds: string[] = [];
  const DAY = 86_400_000;

  async function rec(workspaceId: string, engagementId: string, priority: string): Promise<string> {
    const id = randomUUID();
    recIds.push(id);
    await db.recommendation.create({ data: { id, engagementId, workspaceId, title: `rec-${priority}`, priority, status: "pending" } });
    return id;
  }
  async function act(engagementId: string, over: { status?: string; dueAt?: Date | null; recommendationId?: string | null; title?: string } = {}): Promise<string> {
    const id = randomUUID();
    actionIds.push(id);
    await db.action.create({
      data: { id, engagementId, title: over.title ?? "loader-action", status: over.status ?? "in_progress", dueAt: over.dueAt ?? null, recommendationId: over.recommendationId ?? null, updatedAt: new Date() },
    });
    return id;
  }

  beforeAll(async () => {
    await db.user.create({ data: { id: actor, email: `eff-actions-${stamp}@test.local`, updatedAt: new Date() } });
    await db.workspace.create({ data: { id: wsA, name: "Eff A", slug: `eff-a-${stamp}` } });
    await db.workspace.create({ data: { id: wsB, name: "Eff B", slug: `eff-b-${stamp}` } });
    await db.clientAccount.create({ data: { id: clientId, name: "Eff client", createdBy: actor, updatedAt: new Date() } });
    for (const [id, workspaceId, code] of [[engA, wsA, "A"], [engB, wsB, "B"]] as const) {
      await db.engagement.create({
        data: { id, code: `EFF-${code}-${stamp}`, title: `Eff ${code}`, clientId, serviceTier: "tier_1", engagementMode: "strategic_planning", workspaceId, updatedAt: new Date() },
      });
    }
  });
  beforeEach(() => triggerReEvaluation.mockClear());

  afterAll(async () => {
    try {
      await db.action.deleteMany({ where: { id: { in: actionIds } } });
      await db.recommendation.deleteMany({ where: { id: { in: recIds } } });
      await db.engagement.deleteMany({ where: { id: { in: [engA, engB] } } });
      await db.clientAccount.deleteMany({ where: { id: clientId } });
      await db.auditEvent.deleteMany({ where: { workspaceId: { in: [wsA, wsB] } } });
      await db.workspace.deleteMany({ where: { id: { in: [wsA, wsB] } } });
      await db.user.deleteMany({ where: { id: actor } });
    } catch {
      // best-effort cleanup
    }
  });

  it("[db] priority comes from the linked recommendation; dueDate is the stored dueAt unchanged", async () => {
    const due = new Date(Date.now() + 5 * DAY);
    const r = await rec(wsA, engA, "critical");
    const id = await act(engA, { recommendationId: r, dueAt: due });
    const row = (await findEngagementActions(engA, wsA)).find((a) => a.id === id)!;
    expect(row.priority).toBe("critical");
    expect(row.dueDate?.getTime()).toBe(due.getTime());
  });

  it("[db] an action with no recommendation, or a dangling recommendation id, is medium — never an invented critical", async () => {
    const unlinked = await act(engA);
    const dangling = await act(engA, { recommendationId: randomUUID() });
    const rows = await findEngagementActions(engA, wsA);
    expect(rows.find((a) => a.id === unlinked)).toMatchObject({ priority: "medium", dueDate: null });
    expect(rows.find((a) => a.id === dangling)?.priority).toBe("medium");
  });

  it("[db] TENANCY: a critical recommendation of another workspace never makes this workspace's action critical, and another workspace's actions are not returned", async () => {
    const foreign = await rec(wsB, engB, "critical");
    const mine = await act(engA, { recommendationId: foreign });
    const foreignAction = await act(engB, { recommendationId: foreign });
    // Resolved for workspace A: the foreign recommendation is invisible -> medium.
    const rowsA = await findEngagementActions(engA, wsA);
    expect(rowsA.find((a) => a.id === mine)?.priority).toBe("medium");
    // Asking workspace A for workspace B's engagement returns nothing (engagement scope).
    expect(await findEngagementActions(engB, wsA)).toEqual([]);
    // Workspace B resolves its own recommendation normally.
    const rowsB = await findEngagementActions(engB, wsB);
    expect(rowsB.find((a) => a.id === foreignAction)?.priority).toBe("critical");
  });

  it("[db] a priority already present on a row is kept (loader is idempotent over already-resolved rows)", async () => {
    const out = await withEffectiveActionFields(wsA, [{ recommendationId: null, priority: "high", dueDate: new Date(0) }]);
    expect(out[0]).toMatchObject({ priority: "high" });
    expect(out[0].dueDate?.getTime()).toBe(0);
  });

  it("[db] getActionsByEngagementAndState no longer orders by phantom columns: critical first, then by dueAt, undated last, scoped to the workspace", async () => {
    const crit = await rec(wsA, engA, "critical");
    const low = await rec(wsA, engA, "low");
    const eng = engA;
    const tag = `ord-${randomUUID()}`;
    const mk = (title: string, o: Parameters<typeof act>[1]) => act(eng, { ...o, status: "blocked", title: `${tag}-${title}` });
    const lowSoon = await mk("low-soon", { recommendationId: low, dueAt: new Date(Date.now() + 1 * DAY) });
    const critLate = await mk("crit-late", { recommendationId: crit, dueAt: new Date(Date.now() + 9 * DAY) });
    const critSoon = await mk("crit-soon", { recommendationId: crit, dueAt: new Date(Date.now() + 2 * DAY) });
    const critUndated = await mk("crit-undated", { recommendationId: crit, dueAt: null });
    const listed = (await getActionsByEngagementAndState(eng, "blocked", wsA)).filter((a) => a.title.startsWith(tag)).map((a) => a.id);
    expect(listed).toEqual([critSoon, critLate, critUndated, lowSoon]);
    expect((await getActionsByEngagementAndState(eng, "blocked", wsB)).filter((a) => a.title.startsWith(tag))).toEqual([]);
  });

  it("[db] blocking an action linked to a CRITICAL recommendation triggers the unresolved-critical-blocker re-evaluation; a non-critical or unlinked one does not", async () => {
    const crit = await rec(wsA, engA, "critical");
    const low = await rec(wsA, engA, "low");
    const critAction = await act(engA, { recommendationId: crit });
    const lowAction = await act(engA, { recommendationId: low });
    const unlinked = await act(engA);
    for (const id of [lowAction, unlinked, critAction]) {
      await transitionActionState(id, "blocked", { actorId: actor, reason: "waiting on supplier", workspaceId: wsA });
    }
    const calls = triggerReEvaluation.mock.calls.map((c) => c[0]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ changeType: "unresolved_critical_blocker", entityId: critAction, workspaceId: wsA, severity: "critical" });
  });
});
