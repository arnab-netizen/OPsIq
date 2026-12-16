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
import { Prisma } from "@/generated/prisma/client";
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

/** SQL for a task's measurement deadline: completion + window, or a later progress-recorded extension (mirrors measurementDeadline). */
function deadlineSql(): Prisma.Sql {
  return Prisma.sql`GREATEST(t.completed_at + t.verification_window_days * interval '1 day',
    (SELECT max(p.revised_due_at) FROM process_execution_task_progress p
      WHERE p.workspace_id = t.workspace_id AND p.task_id = t.id AND p.revised_due_at IS NOT NULL))`;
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

  // Candidates are selected in SQL as the tasks that still NEED work: overdue (deadline, including any progress
  // extension, passed) AND missing their standing alert, or past the escalation threshold and missing the
  // escalation alert. Taking the oldest N overdue tasks unconditionally would starve every newer one once more
  // than MAX_PER_SCAN stay overdue (the already-alerted oldest rows fill every batch); selecting only what still
  // needs an alert makes each scan advance and a backlog drain in ceil(n / MAX_PER_SCAN) bounded scans. The same
  // pure overdueDays() is still applied in code below, so the rule has one definition.
  const nowIso = now.toISOString();
  const rows: Row[] = await (db as unknown as Pick<Prisma.TransactionClient, "$queryRaw">).$queryRaw<Row[]>(Prisma.sql`
    SELECT t.id AS "id", t.task_key AS "taskKey", t.completed_at AS "completedAt",
           t.verification_window_days AS "verificationWindowDays", t.outcome_id AS "outcomeId",
           t.status AS "status", t.owner_visible_summary AS "ownerVisibleSummary"
    FROM process_execution_tasks t
    WHERE t.workspace_id = ${workspaceId}::uuid AND t.status = 'COMPLETED' AND t.outcome_id IS NULL
      AND t.is_fixture_record = false AND t.completed_at IS NOT NULL AND t.verification_window_days > 0
      AND ${deadlineSql()} < ${nowIso}::timestamp
      AND (
        NOT EXISTS (SELECT 1 FROM alerts a WHERE a.workspace_id = t.workspace_id AND a.resolved_at IS NULL
                    AND a.idempotency_key = ${OUTCOME_OVERDUE_ALERT_PREFIX} || t.id::text)
        OR (${deadlineSql()} + ${OUTCOME_OVERDUE_ESCALATION_DAYS} * interval '1 day' <= ${nowIso}::timestamp
            AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.workspace_id = t.workspace_id AND a.resolved_at IS NULL
                    AND a.idempotency_key = ${OUTCOME_OVERDUE_ESCALATED_PREFIX} || t.id::text))
      )
    ORDER BY t.completed_at ASC, t.id ASC
    LIMIT ${MAX_PER_SCAN + 1}`);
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
  const actor = toAuditActor(SCHEDULER_SYSTEM_ACTOR);
  for (const row of batch) {
    const days = overdueDays({ ...row, extendedUntil: extension.get(row.id) ?? null }, now);
    if (days === null) continue;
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

  // Resolve open alerts whose task no longer qualifies (outcome recorded, extended past the deadline, status moved
  // on, or no longer past the escalation threshold). Selected in SQL from the open alerts themselves, bounded per
  // scan, so a long list of still-valid alerts can never crowd a cleared one out.
  const staleRows = await (db as unknown as Pick<Prisma.TransactionClient, "$queryRaw">).$queryRaw<Array<{ key: string }>>(Prisma.sql`
    SELECT a.idempotency_key AS "key"
    FROM alerts a
    WHERE a.workspace_id = ${workspaceId}::uuid AND a.resolved_at IS NULL
      AND a.idempotency_key LIKE ${OUTCOME_OVERDUE_ALERT_PREFIX + "%"}
      AND NOT EXISTS (
        SELECT 1 FROM process_execution_tasks t
        WHERE t.workspace_id = a.workspace_id AND t.status = 'COMPLETED' AND t.outcome_id IS NULL
          AND t.is_fixture_record = false AND t.completed_at IS NOT NULL AND t.verification_window_days > 0
          AND ${deadlineSql()} < ${nowIso}::timestamp
          AND (CASE WHEN a.idempotency_key LIKE ${OUTCOME_OVERDUE_ESCALATED_PREFIX + "%"}
                    THEN ${deadlineSql()} + ${OUTCOME_OVERDUE_ESCALATION_DAYS} * interval '1 day' <= ${nowIso}::timestamp
                         AND a.idempotency_key = ${OUTCOME_OVERDUE_ESCALATED_PREFIX} || t.id::text
                    ELSE a.idempotency_key = ${OUTCOME_OVERDUE_ALERT_PREFIX} || t.id::text END))
    ORDER BY a.created_at ASC
    LIMIT ${MAX_PER_SCAN}`);
  const staleKeys: string[] = staleRows.map((r) => r.key);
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
