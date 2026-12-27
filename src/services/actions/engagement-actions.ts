/**
 * Canonical read of an engagement's actions with their EFFECTIVE priority and due date.
 *
 * The Action table has no `priority` and no `dueDate` column (prisma/schema.prisma: the field is `dueAt`; the action's priority lives on its
 * linked Recommendation). Several engagement read-models (decision evidence/control/confidence, execution drift, engagement health, owner
 * dashboard) read `action.priority` / `action.dueDate` directly, so "overdue" and "critical" actions were never detected and the
 * "overdue critical action -> immediate decision" rules could never fire. This loader is the single place that resolves them, with the same
 * semantics as services/escalation.ts: dueDate = dueAt; priority = the linked recommendation's priority (workspace-scoped lookup), "medium"
 * when the action has no (readable) recommendation — never an invented critical.
 */
import { db } from "@/lib/db";
import type { Action } from "@/generated/prisma/client";

type ActionRow = { recommendationId?: string | null; dueAt?: Date | null; priority?: string | null; dueDate?: Date | null };

export async function withEffectiveActionFields<T extends ActionRow>(workspaceId: string, rows: T[]): Promise<Array<T & { priority: string; dueDate: Date | null }>> {
  const ids = Array.from(new Set(rows.map((r) => r.recommendationId).filter((id): id is string => typeof id === "string" && id.length > 0)));
  const priorityById = new Map<string, string>();
  if (ids.length > 0) {
    const recs: Array<{ id: string; priority: string }> = await db.recommendation.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true, priority: true } });
    for (const r of recs) priorityById.set(r.id, r.priority);
  }
  return rows.map((r) => ({
    ...r,
    priority: r.priority ?? (r.recommendationId ? priorityById.get(r.recommendationId) : undefined) ?? "medium",
    dueDate: r.dueDate ?? r.dueAt ?? null,
  }));
}

export async function findEngagementActions(engagementId: string, workspaceId: string): Promise<Array<Action & { priority: string; dueDate: Date | null }>> {
  const rows: Action[] = await db.action.findMany({ where: { engagementId, engagement: { workspaceId } } });
  return withEffectiveActionFields(workspaceId, rows);
}
