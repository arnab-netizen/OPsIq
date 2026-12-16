/**
 * Overdue-outcome alerts (G3, owner decision 2026-12-16). A completed action whose authorised measurement
 * deadline has passed while its outcome is still unrecorded is a learning/accountability gap the owner must
 * see. Definition (all must hold):
 *   - the underlying ProcessExecutionTask is COMPLETED (an action taken; OUTCOME_* statuses are past the gap);
 *   - an authorised measurement deadline exists: `verificationWindowDays` set on the task, deadline =
 *     completedAt + window (a task without a window has a scheduling gap, which is NOT an overdue outcome);
 *   - the deadline has passed (an open observation window is never overdue);
 *   - no valid extension: the latest progress row's `revisedDueAt`, when later, replaces the deadline;
 *   - no outcome has been recorded (a COMPLETED task has no `outcomeId`).
 * State-driven scan run by the scheduler (never a read path), the same pattern as the approval-waiting scan:
 * idempotent per-task keys, bounded batch, automatic resolution once the outcome is recorded (or the task
 * leaves COMPLETED), escalation to a second high-severity alert when it is long overdue. Reuses the shared Alert
 * service and its audit events; no new notification channel and no email.
 */
import { db } from "@/lib/db";
import { logger } from "@/infra/logger";
import type { Prisma } from "@/generated/prisma/client";
import { SCHEDULER_SYSTEM_ACTOR, toAuditActor } from "@/domain/owner-budget/system-actor";
import { raiseIdempotentAlert, resolveIdempotentAlerts, type IdempotentAlertOutcome } from "@/services/alerts/alert-service";

export const OUTCOME_OVERDUE_ALERT_PREFIX = "outcome_overdue_";
export const OUTCOME_OVERDUE_ESCALATED_PREFIX = "outcome_overdue_esc_";
/** Overdue longer than this raises the high-severity escalation alert in addition to the standing one. */
export const OUTCOME_OVERDUE_ESCALATION_DAYS = 14;
const MAX_PER_SCAN = 200;
const DAY_MS = 86_400_000;

export const outcomeOverdueAlertKey = (taskId: string): string => `${OUTCOME_OVERDUE_ALERT_PREFIX}${taskId}`;
export const outcomeOverdueEscalatedKey = (taskId: string): string => `${OUTCOME_OVERDUE_ESCALATED_PREFIX}${taskId}`;

export interface OverdueCandidate {
  status: string;
  completedAt: Date | null;
  verificationWindowDays: number | null;
  outcomeId: string | null;
  /** Latest `revisedDueAt` recorded on the task's progress history, if any. */
  extendedUntil: Date | null;
}

/** Pure: the measurement deadline of a completed action, or null when none is authorised (scheduling gap). */
export function measurementDeadline(c: OverdueCandidate): Date | null {
  if (c.status !== "COMPLETED" || c.completedAt == null) return null;
  if (c.verificationWindowDays == null || c.verificationWindowDays <= 0) return null;
  const base = c.completedAt.getTime() + c.verificationWindowDays * DAY_MS;
  const extended = c.extendedUntil?.getTime() ?? 0;
  return new Date(Math.max(base, extended));
}

/** Pure: whole days past the deadline (0 when not overdue); null when the outcome is not overdue at all. */
export function overdueDays(c: OverdueCandidate, now: Date): number | null {
  if (c.outcomeId != null) return null;
  const deadline = measurementDeadline(c);
  if (!deadline || deadline.getTime() >= now.getTime()) return null;
  return Math.floor((now.getTime() - deadline.getTime()) / DAY_MS);
}

export interface OverdueOutcomeAlertResult {
  recipientFound: boolean;
  attempted: number;
  created: number;
  reactivated: number;
  alreadyActive: number;
  escalated: number;
  resolved: number;
  failed: number;
  /** True when the bounded batch was full, so a later scan continues with the remainder. */
  moreRemaining: boolean;
}

type Row = { id: string; taskKey: string; completedAt: Date | null; verificationWindowDays: number | null; outcomeId: string | null; status: string; ownerVisibleSummary: string };

export async function scanOverdueOutcomeAlertsForWorkspace(workspaceId: string, now: Date = new Date()): Promise<OverdueOutcomeAlertResult> {
  const result: OverdueOutcomeAlertResult = { recipientFound: false, attempted: 0, created: 0, reactivated: 0, alreadyActive: 0, escalated: 0, resolved: 0, failed: 0, moreRemaining: false };
  const owner = await db.workspaceMembership.findFirst({
    where: { workspaceId, role: "owner", isActive: true, removedAt: null },
    orderBy: { addedAt: "asc" },
    select: { userId: true },
  });
  if (!owner) return result;
  result.recipientFound = true;

  // Candidates narrowed in SQL to completed, un-outcomed, windowed, non-fixture tasks; the deadline (and any
  // extension) is applied in code, then bounded. Oldest completion first so a backlog drains deterministically.
  const rows: Row[] = await db.processExecutionTask.findMany({
    where: { workspaceId, status: "COMPLETED", outcomeId: null, isFixtureRecord: false, completedAt: { not: null }, verificationWindowDays: { gt: 0 } },
    select: { id: true, taskKey: true, completedAt: true, verificationWindowDays: true, outcomeId: true, status: true, ownerVisibleSummary: true },
    orderBy: [{ completedAt: "asc" }, { id: "asc" }],
    take: MAX_PER_SCAN + 1,
  });
  result.moreRemaining = rows.length > MAX_PER_SCAN;
  const batch = rows.slice(0, MAX_PER_SCAN);
  const progress: Array<{ taskId: string; revisedDueAt: Date | null }> = batch.length > 0
    ? await db.processExecutionTaskProgress.findMany({
        where: { workspaceId, taskId: { in: batch.map((r) => r.id) }, revisedDueAt: { not: null } },
        select: { taskId: true, revisedDueAt: true },
      })
    : [];
  const extension = new Map<string, Date>();
  for (const p of progress) {
    if (p.revisedDueAt && (!extension.has(p.taskId) || p.revisedDueAt > (extension.get(p.taskId) as Date))) extension.set(p.taskId, p.revisedDueAt);
  }

  const count: Record<IdempotentAlertOutcome, "created" | "reactivated" | "alreadyActive"> = { created: "created", reactivated: "reactivated", already_active: "alreadyActive" };
  const stillOverdue = new Set<string>();
  const stillEscalated = new Set<string>();
  const actor = toAuditActor(SCHEDULER_SYSTEM_ACTOR);
  for (const row of batch) {
    const days = overdueDays({ ...row, extendedUntil: extension.get(row.id) ?? null }, now);
    if (days === null) continue;
    stillOverdue.add(row.id);
    result.attempted++;
    const summary = row.ownerVisibleSummary.length > 120 ? `${row.ownerVisibleSummary.slice(0, 117)}...` : row.ownerVisibleSummary;
    try {
      const { outcome }: { outcome: IdempotentAlertOutcome } = await db.$transaction((tx: Prisma.TransactionClient) =>
        raiseIdempotentAlert(tx, {
          workspaceId, userId: owner.userId, type: "overdue", channel: "in_app", severity: "medium",
          message: `Outcome overdue: ${summary}. The measurement deadline has passed and no outcome is recorded.`,
          entityType: "ProcessExecutionTask", entityId: row.id, idempotencyKey: outcomeOverdueAlertKey(row.id), auditActor: actor,
        }, now)
      );
      result[count[outcome]]++;
      if (days >= OUTCOME_OVERDUE_ESCALATION_DAYS) {
        stillEscalated.add(row.id);
        const esc = await db.$transaction((tx: Prisma.TransactionClient) =>
          raiseIdempotentAlert(tx, {
            workspaceId, userId: owner.userId, type: "overdue", channel: "in_app", severity: "high",
            message: `Outcome ${days} days overdue: ${summary}. Record the outcome or document why it is not measurable.`,
            entityType: "ProcessExecutionTask", entityId: row.id, idempotencyKey: outcomeOverdueEscalatedKey(row.id), auditActor: actor,
          }, now)
        );
        if (esc.outcome !== "already_active") result.escalated++;
      }
    } catch (error) {
      result.failed++;
      logger.warn("Overdue-outcome alert could not be raised", { workspaceId, taskId: row.id, error: error instanceof Error ? error.name : "unknown" });
    }
  }

  // Resolve open alerts whose task is no longer overdue (outcome recorded, extended, status moved on). Read from
  // the open alerts themselves, so a bounded candidate list can never leave a stale one behind. A task beyond the
  // bounded batch keeps its alert (it is still COMPLETED/un-outcomed); only provably-cleared ones resolve.
  const open: Array<{ idempotencyKey: string | null }> = await db.alert.findMany({
    where: { workspaceId, resolvedAt: null, idempotencyKey: { startsWith: OUTCOME_OVERDUE_ALERT_PREFIX } },
    select: { idempotencyKey: true },
    orderBy: { createdAt: "asc" },
    take: 1000,
  });
  const parse = (key: string): { id: string; escalated: boolean } =>
    key.startsWith(OUTCOME_OVERDUE_ESCALATED_PREFIX) ? { id: key.slice(OUTCOME_OVERDUE_ESCALATED_PREFIX.length), escalated: true } : { id: key.slice(OUTCOME_OVERDUE_ALERT_PREFIX.length), escalated: false };
  const parsed = open.map((a) => parse(String(a.idempotencyKey)));
  const ids = [...new Set(parsed.map((p) => p.id))];
  const stillQualifying: Array<{ id: string }> = ids.length > 0
    ? await db.processExecutionTask.findMany({ where: { workspaceId, id: { in: ids }, status: "COMPLETED", outcomeId: null }, select: { id: true } })
    : [];
  const qualifying = new Set(stillQualifying.map((t) => t.id));
  const staleKeys: string[] = [];
  for (const p of parsed) {
    const cleared = !qualifying.has(p.id);
    // A task still COMPLETED/un-outcomed but now extended past its (new) deadline is also no longer overdue.
    const extendedAway = qualifying.has(p.id) && batch.some((b) => b.id === p.id) && !stillOverdue.has(p.id);
    const deEscalated = p.escalated && qualifying.has(p.id) && batch.some((b) => b.id === p.id) && !stillEscalated.has(p.id);
    if (cleared || extendedAway || deEscalated) staleKeys.push(p.escalated ? outcomeOverdueEscalatedKey(p.id) : outcomeOverdueAlertKey(p.id));
  }
  if (staleKeys.length > 0) {
    try {
      result.resolved += await db.$transaction((tx: Prisma.TransactionClient) =>
        resolveIdempotentAlerts(tx, { workspaceId, idempotencyKeys: staleKeys, auditActor: actor, reason: "outcome_no_longer_overdue" }, now)
      );
    } catch (error) {
      result.failed++;
      logger.warn("Stale overdue-outcome alerts could not be resolved", { workspaceId, error: error instanceof Error ? error.name : "unknown" });
    }
  }
  return result;
}
