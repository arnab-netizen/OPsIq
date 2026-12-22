/**
 * P0-08 — Canonical production task producers.
 *
 * A scheduler with no producers dispatches nothing (the defect P0-08
 * closes). Each producer here scans the domain state that already defines
 * "there is outstanding work" (Alert.emailDeliveryStatus,
 * OwnerFinanceVerification.outcomeSignal) and enqueues a canonical
 * ScheduledTask for each gap found, so processDue() — with the real handler
 * registry (src/infra/scheduler-handlers.ts) — is the single execution path
 * for both jobs, replacing the two previously-inline, independently-retried
 * cron-route sweeps.
 *
 * Idempotency-key design note: ScheduledTask.idempotencyKey carries a HARD
 * database unique constraint, so a key must never be reused across two
 * logically-different pieces of work — including the SAME entity's next
 * legitimate attempt after a prior task for it has already reached a
 * terminal state. Both keys below embed a value that changes between
 * logically-distinct attempts (the alert's own attempt counter; a
 * day-bucket for the workspace-level finance sweep), so a fresh attempt
 * always gets a fresh key instead of being silently blocked forever by an
 * already-completed row occupying the same key.
 *
 * Uses DatabaseSchedulerProvider directly, NOT getScheduler(): the latter is
 * an env-configurable singleton (SCHEDULER_PROVIDER, defaulting to
 * "in-memory" per src/lib/config.ts and .env.example, set explicitly nowhere
 * in this repo's CI workflows or vercel.json) whose in-memory implementation
 * stores tasks in a process-local Map that vanishes with the process — a
 * durable producer enqueuing into it would silently produce nothing durable
 * at all. The cron route's own drain side already avoids this exact trap by
 * instantiating DatabaseSchedulerProvider explicitly; producers must match.
 */
import { db } from "@/lib/db";
import { DatabaseSchedulerProvider } from "@/infra/scheduler";
import { TASK_NAME_ALERT_EMAIL_RETRY, TASK_NAME_FINANCE_LEARNING_BRIDGE, TASK_NAME_REASSESSMENT_SCAN, TASK_NAME_RISK_REVIEW_SCAN, TASK_NAME_APPROVAL_PENDING_SCAN, TASK_NAME_OUTCOME_OVERDUE_SCAN, TASK_NAME_DAILY_BRIEF, TASK_NAME_QUOTA_RESERVATION_SWEEP, TASK_NAME_ASSIGNMENT_MONITOR, TASK_NAME_OUTCOME_SIDE_EFFECT_RECOVERY, TASK_NAME_APPROVAL_SIGNAL_RECOVERY } from "@/infra/scheduler-handlers";
import { findOutcomesMissingReassessment } from "@/services/owner-mode/owner-outcome-verification.service";
import { findWorkspacesWithExpiredCapabilityReservations } from "@/services/entitlement.service";
import { OPEN_BUDGET_ACTION_STATUSES } from "@/domain/owner-budget/action-mapping";

const EMAIL_MAX_ATTEMPTS = 3;
/**
 * Minimum gap between two delivery attempts of the SAME alert email. The cron
 * cadence must never decide retry spacing: when the scheduler ran once a day the
 * producer implicitly gave one attempt per day; moving the cron to every 15
 * minutes (for QuickBooks freshness) would otherwise burn all attempts in
 * ~45 minutes. 23h (not 24h) so a daily tick that fires slightly early still
 * qualifies. Email delivery semantics are independent of QBO freshness.
 */
export const EMAIL_RETRY_MIN_SPACING_MS = 23 * 60 * 60 * 1000;
const BRIDGEABLE_STATUSES = ["verified_improved", "verified_not_improved", "disputed"] as const;

/** Bound on how many gaps one producer scan enqueues per invocation. */
const MAX_ENQUEUE_PER_SCAN = 200;

export interface ProducerScanResult {
  candidatesFound: number;
  enqueued: number;
}

/**
 * Enqueue one alert-email-retry ScheduledTask per currently-retriable alert
 * that does not already have an outstanding (pending/running) task for its
 * current attempt generation.
 */
export async function enqueueDueEmailRetryTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();

  const retriable = await db.alert.findMany({
    where: {
      emailDeliveryStatus: "FAILED",
      emailAttemptCount: { lt: EMAIL_MAX_ATTEMPTS },
      OR: [
        { emailLastAttemptAt: null },
        { emailLastAttemptAt: { lte: new Date(Date.now() - EMAIL_RETRY_MIN_SPACING_MS) } },
      ],
    },
    select: { id: true, workspaceId: true, emailAttemptCount: true },
    take: MAX_ENQUEUE_PER_SCAN,
    orderBy: { emailLastAttemptAt: "asc" },
  });

  let enqueued = 0;
  for (const alert of retriable) {
    await scheduler.schedule({
      taskName: TASK_NAME_ALERT_EMAIL_RETRY,
      payload: { alertId: alert.id },
      scheduledFor: new Date(),
      maxAttempts: 3,
      workspaceId: alert.workspaceId,
      idempotencyKey: `${TASK_NAME_ALERT_EMAIL_RETRY}:${alert.id}:${alert.emailAttemptCount}`,
    });
    enqueued++;
  }

  return { candidatesFound: retriable.length, enqueued };
}

/**
 * Enqueue one finance-learning-bridge ScheduledTask per workspace that
 * currently has at least one un-bridged OwnerFinanceVerification, scoped to
 * today (UTC) so a bridge attempt exhausting itself does not permanently
 * occupy the idempotency key — a fresh gap tomorrow gets a fresh key.
 */
export async function enqueueDueFinanceLearningBridgeTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();

  const gapWorkspaces = await db.ownerFinanceVerification.findMany({
    where: {
      status: { in: [...BRIDGEABLE_STATUSES] },
      outcomeSignal: null,
    },
    select: { workspaceId: true },
    distinct: ["workspaceId"],
    take: MAX_ENQUEUE_PER_SCAN,
  });

  const dayBucket = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)

  let enqueued = 0;
  for (const { workspaceId } of gapWorkspaces) {
    await scheduler.schedule({
      taskName: TASK_NAME_FINANCE_LEARNING_BRIDGE,
      scheduledFor: new Date(),
      maxAttempts: 3,
      workspaceId,
      idempotencyKey: `${TASK_NAME_FINANCE_LEARNING_BRIDGE}:${workspaceId}:${dayBucket}`,
    });
    enqueued++;
  }

  return { candidatesFound: gapWorkspaces.length, enqueued };
}

/**
 * P0-09 — enqueue one reassessment-scan ScheduledTask per workspace that
 * currently has at least one overdue, still-open OwnerBudgetAction. Scoped
 * to the day bucket for the same reason as the finance-bridge producer above:
 * a fresh gap tomorrow gets a fresh idempotency key rather than being
 * permanently blocked by a terminal row from today's attempt. The handler
 * (src/infra/scheduler-handlers.ts) re-scopes scanDueReassessments to this
 * one workspace via the task's own claimed workspaceId — never from payload.
 */
export async function enqueueDueReassessmentScanTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const now = new Date();

  const dueWorkspaces = await db.ownerBudgetAction.findMany({
    where: { dueAt: { not: null, lte: now }, status: { in: Array.from(OPEN_BUDGET_ACTION_STATUSES) } },
    select: { workspaceId: true },
    distinct: ["workspaceId"],
    take: MAX_ENQUEUE_PER_SCAN,
  });

  const dayBucket = now.toISOString().slice(0, 10); // YYYY-MM-DD (UTC)

  let enqueued = 0;
  for (const { workspaceId } of dueWorkspaces) {
    await scheduler.schedule({
      taskName: TASK_NAME_REASSESSMENT_SCAN,
      scheduledFor: now,
      maxAttempts: 3,
      workspaceId,
      idempotencyKey: `${TASK_NAME_REASSESSMENT_SCAN}:${workspaceId}:${dayBucket}`,
    });
    enqueued++;
  }

  return { candidatesFound: dueWorkspaces.length, enqueued };
}

/**
 * Enqueue one risk-review-scan per workspace that has an open, overdue, non-fixture risk, or an
 * unresolved "Risk review overdue" alert (whose risk may since have been resolved). Day-bucketed
 * idempotency key, as above. The handler re-scopes to the task's own claimed workspaceId.
 */
export async function enqueueDueRiskReviewScanTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const now = new Date();

  const [overdue, openAlerts] = await Promise.all([
    db.businessRiskEntry.findMany({
      where: { reviewDueDate: { lt: now }, status: { notIn: ["RESOLVED", "CLOSED"] }, isFixtureRecord: false },
      select: { workspaceId: true },
      distinct: ["workspaceId"],
      take: MAX_ENQUEUE_PER_SCAN,
    }),
    db.alert.findMany({
      where: { idempotencyKey: { startsWith: "risk_overdue_" }, resolvedAt: null },
      select: { workspaceId: true },
      distinct: ["workspaceId"],
      take: MAX_ENQUEUE_PER_SCAN,
    }),
  ]);
  const workspaceIds = [...new Set([...overdue, ...openAlerts].map((r: { workspaceId: string }) => r.workspaceId))].slice(0, MAX_ENQUEUE_PER_SCAN);

  const dayBucket = now.toISOString().slice(0, 10); // YYYY-MM-DD (UTC)

  let enqueued = 0;
  for (const workspaceId of workspaceIds) {
    await scheduler.schedule({
      taskName: TASK_NAME_RISK_REVIEW_SCAN,
      scheduledFor: now,
      maxAttempts: 3,
      workspaceId,
      idempotencyKey: `${TASK_NAME_RISK_REVIEW_SCAN}:${workspaceId}:${dayBucket}`,
    });
    enqueued++;
  }

  return { candidatesFound: workspaceIds.length, enqueued };
}

/**
 * Enqueue one approval-pending-scan per workspace that has a PENDING approval request or an unresolved
 * "approval waiting" alert (whose request may since have been decided). Day-bucketed idempotency key; the
 * handler re-scopes to the task's own claimed workspaceId.
 */
export async function enqueueDueApprovalPendingScanTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const now = new Date();
  const [pending, openAlerts] = await Promise.all([
    db.ownerApprovalRequest.findMany({ where: { status: "PENDING" }, select: { workspaceId: true }, distinct: ["workspaceId"], take: MAX_ENQUEUE_PER_SCAN }),
    db.alert.findMany({ where: { idempotencyKey: { startsWith: "approval_pending_" }, resolvedAt: null }, select: { workspaceId: true }, distinct: ["workspaceId"], take: MAX_ENQUEUE_PER_SCAN }),
  ]);
  const workspaceIds = [...new Set([...pending, ...openAlerts].map((r: { workspaceId: string }) => r.workspaceId))].slice(0, MAX_ENQUEUE_PER_SCAN);
  const dayBucket = now.toISOString().slice(0, 10);
  let enqueued = 0;
  for (const workspaceId of workspaceIds) {
    await scheduler.schedule({
      taskName: TASK_NAME_APPROVAL_PENDING_SCAN,
      scheduledFor: now,
      maxAttempts: 3,
      workspaceId,
      idempotencyKey: `${TASK_NAME_APPROVAL_PENDING_SCAN}:${workspaceId}:${dayBucket}`,
    });
    enqueued++;
  }
  return { candidatesFound: workspaceIds.length, enqueued };
}

/**
 * Enqueue one outcome-overdue-scan per workspace with a completed, un-outcomed, windowed action (the deadline is
 * applied by the handler) or an unresolved overdue alert whose condition may since have cleared. Day-bucketed key.
 */
export async function enqueueDueOutcomeOverdueScanTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const now = new Date();
  const [tasks, openAlerts] = await Promise.all([
    db.processExecutionTask.findMany({
      where: { status: "COMPLETED", outcomeId: null, isFixtureRecord: false, verificationWindowDays: { gt: 0 }, completedAt: { lt: new Date(now.getTime() - 86_400_000) } },
      select: { workspaceId: true }, distinct: ["workspaceId"], take: MAX_ENQUEUE_PER_SCAN,
    }),
    db.alert.findMany({ where: { idempotencyKey: { startsWith: "outcome_overdue_" }, resolvedAt: null }, select: { workspaceId: true }, distinct: ["workspaceId"], take: MAX_ENQUEUE_PER_SCAN }),
  ]);
  const workspaceIds = [...new Set([...tasks, ...openAlerts].map((r: { workspaceId: string }) => r.workspaceId))].slice(0, MAX_ENQUEUE_PER_SCAN);
  const dayBucket = now.toISOString().slice(0, 10);
  let enqueued = 0;
  for (const workspaceId of workspaceIds) {
    await scheduler.schedule({
      taskName: TASK_NAME_OUTCOME_OVERDUE_SCAN, scheduledFor: now, maxAttempts: 3, workspaceId,
      idempotencyKey: `${TASK_NAME_OUTCOME_OVERDUE_SCAN}:${workspaceId}:${dayBucket}`,
    });
    enqueued++;
  }
  return { candidatesFound: workspaceIds.length, enqueued };
}

/** Enqueue one daily-brief per workspace with at least one opted-in owner (day-bucketed key; handler re-scopes). */
export async function enqueueDueDailyBriefTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const now = new Date();
  const rows = await db.ownerDailyBriefPreference.findMany({ where: { enabled: true }, select: { workspaceId: true }, distinct: ["workspaceId"], take: MAX_ENQUEUE_PER_SCAN });
  const dayBucket = now.toISOString().slice(0, 10);
  let enqueued = 0;
  for (const { workspaceId } of rows) {
    await scheduler.schedule({
      taskName: TASK_NAME_DAILY_BRIEF, scheduledFor: now, maxAttempts: 3, workspaceId,
      idempotencyKey: `${TASK_NAME_DAILY_BRIEF}:${workspaceId}:${dayBucket}`,
    });
    enqueued++;
  }
  return { candidatesFound: rows.length, enqueued };
}

/** Enqueue one assignment-monitor per workspace with an assigned, overdue, not-yet-stalled assignment (day-bucketed key). */
export async function enqueueDueAssignmentMonitorTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const now = new Date();
  const due = await db.ownerActionAssignment.findMany({
    where: { status: "ASSIGNED", stallDetected: false, dueAt: { lt: now } },
    select: { workspaceId: true },
    distinct: ["workspaceId"],
    take: MAX_ENQUEUE_PER_SCAN,
  });
  const dayBucket = now.toISOString().slice(0, 10);
  let enqueued = 0;
  for (const { workspaceId } of due) {
    await scheduler.schedule({
      taskName: TASK_NAME_ASSIGNMENT_MONITOR,
      scheduledFor: now,
      maxAttempts: 3,
      workspaceId,
      idempotencyKey: `${TASK_NAME_ASSIGNMENT_MONITOR}:${workspaceId}:${dayBucket}`,
    });
    enqueued++;
  }
  return { candidatesFound: due.length, enqueued };
}

/**
 * Enqueue one quota-reservation-sweep per workspace holding a plan-quota reservation that expired without
 * being finalized (its process died between reserving the units and finalizing them). Hour-bucketed
 * idempotency key, so a later invocation the same day can still recover reservations that expired since.
 * The handler re-scopes to the task's own claimed workspaceId.
 */
export async function enqueueDueQuotaReservationSweepTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const now = new Date();
  const workspaceIds = (await findWorkspacesWithExpiredCapabilityReservations(now)).slice(0, MAX_ENQUEUE_PER_SCAN);
  const hourBucket = now.toISOString().slice(0, 13); // YYYY-MM-DDTHH (UTC)

  let enqueued = 0;
  for (const workspaceId of workspaceIds) {
    await scheduler.schedule({
      taskName: TASK_NAME_QUOTA_RESERVATION_SWEEP,
      scheduledFor: now,
      maxAttempts: 3,
      workspaceId,
      idempotencyKey: `${TASK_NAME_QUOTA_RESERVATION_SWEEP}:${workspaceId}:${hourBucket}`,
    });
    enqueued++;
  }

  return { candidatesFound: workspaceIds.length, enqueued };
}

/** One recovery task per workspace holding a verified outcome whose reassessment is missing (day-bucketed idempotency, like the finance bridge). */
export async function enqueueDueOutcomeSideEffectRecoveryTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const gaps = await findOutcomesMissingReassessment(null, 200);
  const workspaces = [...new Set(gaps.map((g) => g.workspaceId))].slice(0, MAX_ENQUEUE_PER_SCAN);
  const dayBucket = new Date().toISOString().slice(0, 10);
  let enqueued = 0;
  for (const workspaceId of workspaces) {
    await scheduler.schedule({ taskName: TASK_NAME_OUTCOME_SIDE_EFFECT_RECOVERY, scheduledFor: new Date(), maxAttempts: 3, workspaceId, idempotencyKey: `${TASK_NAME_OUTCOME_SIDE_EFFECT_RECOVERY}:${workspaceId}:${dayBucket}` });
    enqueued++;
  }
  return { candidatesFound: workspaces.length, enqueued };
}

/** One recovery task per workspace holding a REJECTED approval whose rescope signal was not delivered (day-bucketed idempotency). */
export async function enqueueDueApprovalSignalRecoveryTasks(): Promise<ProducerScanResult> {
  const scheduler = new DatabaseSchedulerProvider();
  const rows = (await db.ownerApprovalRequest.findMany({ where: { status: "REJECTED", rescopeTriggered: false }, select: { workspaceId: true }, take: 200 })) as { workspaceId: string }[];
  const workspaces = [...new Set(rows.map((r) => r.workspaceId))].slice(0, MAX_ENQUEUE_PER_SCAN);
  const dayBucket = new Date().toISOString().slice(0, 10);
  let enqueued = 0;
  for (const workspaceId of workspaces) {
    await scheduler.schedule({ taskName: TASK_NAME_APPROVAL_SIGNAL_RECOVERY, scheduledFor: new Date(), maxAttempts: 3, workspaceId, idempotencyKey: `${TASK_NAME_APPROVAL_SIGNAL_RECOVERY}:${workspaceId}:${dayBucket}` });
    enqueued++;
  }
  return { candidatesFound: workspaces.length, enqueued };
}
