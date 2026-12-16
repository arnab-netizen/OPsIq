/**
 * P0-08 — Canonical production task-handler registry.
 *
 * Every taskName a producer can enqueue MUST have exactly one entry here.
 * processDue() (src/infra/scheduler.ts) fails an unclaimed-handler task
 * closed (bounded retry, then dead-letter — never silent infinite pending),
 * so an entry missing from this map is a real, owner-visible defect, not a
 * silent no-op.
 *
 * Handlers receive `context.workspaceId` from the CLAIMED task row itself
 * (never from payload) and must use it — not any workspaceId that might
 * appear inside payload — for workspace isolation.
 */
import type { TaskHandler, HandlerResult } from "@/infra/scheduler";
import { retryEmailAlert } from "@/services/alerts/alert-email-retry.service";
import { recoverPendingApprovalSignals } from "@/services/owner-mode/approval-resolution.service";
import { recoverVerifiedOutcomeSideEffects } from "@/services/owner-mode/owner-outcome-verification.service";
import { reconcileMissingFinanceLearningSignals } from "@/services/owner-finance/learning-bridge.service";
import { scanDueReassessments } from "@/services/owner-budget/due-reassessment.service";
import { evaluateStallDetection } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { SCHEDULER_SYSTEM_ACTOR } from "@/domain/owner-budget/system-actor";
import { scanOverdueRiskAlertsForWorkspace } from "@/services/owner-mode/business-risk.service";
import { scanPendingApprovalAlertsForWorkspace } from "@/services/owner-mode/approval-pending-alerts.service";
import { raiseDailyBriefsForWorkspace } from "@/services/owner-mode/owner-daily-brief.service";
import { scanOverdueOutcomeAlertsForWorkspace } from "@/services/owner-mode/overdue-outcome-alerts.service";
import { TASK_NAME_QBO_SYNC, createQboSyncTaskHandler } from "@/services/quickbooks/qbo-sync-scheduling";
import { TASK_NAME_FIRST_DIAGNOSIS, firstDiagnosisTaskHandler } from "@/services/owner-first-run/first-diagnosis-scheduling";
import { reconcileExpiredCapabilityReservations } from "@/services/entitlement.service";
import { TASK_NAME_PADDLE_RECONCILE, paddleReconcileTaskHandler } from "@/services/billing/paddle-reconcile.service";
import { TASK_NAME_ACTION_BLOCKER_REEVALUATION, actionBlockerReEvaluationHandler } from "@/services/action-reevaluation-scheduling";

export const TASK_NAME_ALERT_EMAIL_RETRY = "alert-email-retry";
export const TASK_NAME_FINANCE_LEARNING_BRIDGE = "finance-learning-bridge";
export const TASK_NAME_REASSESSMENT_SCAN = "reassessment-scan";
export const TASK_NAME_RISK_REVIEW_SCAN = "risk-review-scan";
export const TASK_NAME_APPROVAL_PENDING_SCAN = "approval-pending-scan";
export const TASK_NAME_OUTCOME_OVERDUE_SCAN = "outcome-overdue-scan";
export const TASK_NAME_DAILY_BRIEF = "daily-brief";
export const TASK_NAME_QUOTA_RESERVATION_SWEEP = "quota-reservation-sweep";
export const TASK_NAME_ASSIGNMENT_MONITOR = "assignment-monitor";
export const TASK_NAME_OUTCOME_SIDE_EFFECT_RECOVERY = "outcome-side-effect-recovery";
export const TASK_NAME_APPROVAL_SIGNAL_RECOVERY = "approval-signal-recovery";

/**
 * retryEmailAlert() never throws for a normal delivery outcome (it returns
 * SENT/FAILED/SKIPPED/ALREADY_TERMINAL and owns its own attempt-count/audit
 * trail on the Alert row). A thrown NotFoundError/ConflictError here means
 * the producer enqueued a stale/invalid alertId, a genuine task-level defect
 * the scheduler's own retry/dead-letter path should govern.
 *
 * F-SCHED-FALSE-SUCCESS fix: a resolved Promise is not evidence of business
 * success. FAILED is returned as PARTIAL_FAILURE — not lost (the Alert row's
 * own emailDeliveryStatus/emailError durably records it independent of this
 * ScheduledTask), but now also owner-visible on /owner/automation rather than
 * only discoverable by reading the Alert record directly.
 *
 * F-AUDIT-CRON-ACTOR fix: previously passed the now-removed CRON_ACTOR_ID
 * sentinel ("00000000-…-0001"), which never corresponded to a real `users`
 * row and defaulted emitAuditEvent's actorType to "user", raising
 * audit_events_actor_id_fkey on every call. Now passes SCHEDULER_SYSTEM_ACTOR
 * (the same canonical sentinel reassessment-scan already uses), and
 * retryEmailAlert()'s own emitAuditEvent calls route it through
 * toAuditActor() to the correct {actorType:"system"}/NULL-actorId
 * representation.
 */
const alertEmailRetryHandler: TaskHandler = async (payload, context): Promise<HandlerResult> => {
  const alertId = payload?.alertId;
  if (typeof alertId !== "string" || !alertId) {
    throw new Error("alert-email-retry task payload missing alertId");
  }
  if (!context.workspaceId) {
    throw new Error("alert-email-retry task missing workspaceId — cannot enforce workspace isolation");
  }
  const result = await retryEmailAlert(alertId, context.workspaceId, SCHEDULER_SYSTEM_ACTOR);
  if (result.status === "FAILED") {
    return {
      status: "PARTIAL_FAILURE",
      summary: `Alert ${alertId} email delivery failed (attempt ${result.attemptCount}): ${result.message ?? "no message"}`,
      counts: { failed: 1 },
    };
  }
  return { status: "SUCCESS" };
};

/**
 * reconcileMissingFinanceLearningSignals() never throws — it collects
 * per-verification errors internally and returns them in `errors[]`,
 * exactly mirroring the previous inline cron-route sweep's behavior (a
 * partial per-workspace failure does not abort the tick; any verification
 * still gapped after this run is naturally picked up by the next day's
 * producer scan, since the gap query is state-driven, not queue-driven).
 *
 * F-SCHED-FALSE-SUCCESS fix: errors[] is now read, not discarded. A
 * non-empty errors[] means the SEC-005-governed finance learning pipeline
 * has an item that did not bridge — this must be visible, not silently
 * absorbed into an undifferentiated "completed".
 *
 * F-AUDIT-CRON-ACTOR fix: see alertEmailRetryHandler's doc comment above —
 * identical fix, now passes SCHEDULER_SYSTEM_ACTOR instead of the removed
 * CRON_ACTOR_ID sentinel.
 */
const financeLearningBridgeHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) {
    throw new Error("finance-learning-bridge task missing workspaceId — cannot enforce workspace isolation");
  }
  const result = await reconcileMissingFinanceLearningSignals(context.workspaceId, SCHEDULER_SYSTEM_ACTOR);
  if (result.errors.length > 0) {
    return {
      status: "PARTIAL_FAILURE",
      summary: `${result.errors.length} of ${result.gapsFound} finance-learning-bridge gap(s) failed to bridge: ${result.errors.slice(0, 3).join("; ")}${result.errors.length > 3 ? ` (+${result.errors.length - 3} more)` : ""}`,
      counts: { gapsFound: result.gapsFound, gapsBridged: result.gapsBridged, gapsSkipped: result.gapsSkipped, errors: result.errors.length },
    };
  }
  if (result.gapsFound === 0) return { status: "NO_WORK" };
  return { status: "SUCCESS", counts: { gapsFound: result.gapsFound, gapsBridged: result.gapsBridged } };
};

/**
 * P0-09 — governed re-evaluation: overdue, still-open budget actions.
 *
 * Uses SCHEDULER_SYSTEM_ACTOR, correctly represented as a NULL/"system"
 * audit actor by toAuditActor() (src/domain/owner-budget/system-actor.ts)
 * throughout the reassessBudget call graph — the same canonical system-actor
 * sentinel the other two handlers above now also use (F-AUDIT-CRON-ACTOR).
 * scanDueReassessments never throws for a business-level failure — it
 * isolates and reports each business's outcome in its own result array.
 *
 * F-SCHED-FALSE-SUCCESS fix: a per-business ok:false is now read, not
 * discarded. Without this, a business whose reassessment deterministically
 * fails would be silently re-attempted every day forever with the
 * ScheduledTask reporting "completed" each time — exactly the false-success
 * pattern this fix closes. A thrown error here (the scan's own DB read
 * failing) is still a task-level defect the scheduler's retry/dead-letter
 * path should govern, unchanged.
 */
const reassessmentScanHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) {
    throw new Error("reassessment-scan task missing workspaceId — cannot enforce workspace isolation");
  }
  const result = await scanDueReassessments(new Date(), { actorId: SCHEDULER_SYSTEM_ACTOR, workspaceId: context.workspaceId });
  if (result.skipped > 0) {
    const failedBusinessIds = result.businesses.filter((b) => !b.ok).map((b) => b.businessId);
    return {
      status: "PARTIAL_FAILURE",
      summary: `${result.skipped} of ${result.scanned} due business reassessment(s) failed: ${failedBusinessIds.slice(0, 5).join(", ")}${failedBusinessIds.length > 5 ? ` (+${failedBusinessIds.length - 5} more)` : ""}`,
      counts: { scanned: result.scanned, reassessed: result.reassessed, skipped: result.skipped },
    };
  }
  if (result.scanned === 0) return { status: "NO_WORK" };
  return { status: "SUCCESS", counts: { scanned: result.scanned, reassessed: result.reassessed } };
};

/**
 * Overdue risk reviews: raise/resolve "Risk review overdue" alerts for one workspace. A risk becomes
 * overdue by time passing, so this is the explicit process for it (never a read path — the owner Now
 * View GET writes nothing). Alerts go to the workspace's active owner; resolutions are system events.
 */
function scanCounts(r: { attempted: number; created: number; reactivated: number; alreadyActive: number; resolved: number }): string {
  return `${r.attempted} overdue risk(s) checked: ${r.created} alert(s) created, ${r.reactivated} reactivated, ${r.alreadyActive} already active; ${r.resolved} resolved`;
}

const riskReviewScanHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) {
    throw new Error("risk-review-scan task missing workspaceId — cannot enforce workspace isolation");
  }
  const result = await scanOverdueRiskAlertsForWorkspace(context.workspaceId, new Date());
  if (!result.recipientFound) {
    return { status: "PARTIAL_FAILURE", summary: "No active workspace owner to receive overdue risk review alerts." };
  }
  // A failed alert is never reported as a successful scan.
  if (result.failed > 0) {
    return {
      status: "PARTIAL_FAILURE",
      summary: `${result.failed} risk alert(s) could not be raised or resolved (${scanCounts(result)}).`,
    };
  }
  return { status: "SUCCESS", summary: scanCounts(result) };
};

/**
 * Pending approvals: raise/resolve "Approval waiting for your decision" alerts for one workspace. A request stays
 * pending by time passing, so this is the explicit scheduled process (never a read path).
 */
const approvalPendingScanHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) {
    throw new Error("approval-pending-scan task missing workspaceId — cannot enforce workspace isolation");
  }
  const r = await scanPendingApprovalAlertsForWorkspace(context.workspaceId, new Date());
  if (!r.recipientFound) return { status: "PARTIAL_FAILURE", summary: "No active workspace owner to receive approval-waiting alerts." };
  const summary = `${r.attempted} pending approval(s) checked: ${r.created} alert(s) created, ${r.reactivated} reactivated, ${r.alreadyActive} already active; ${r.resolved} resolved`;
  if (r.failed > 0) return { status: "PARTIAL_FAILURE", summary: `${r.failed} approval alert(s) could not be raised or resolved (${summary}).` };
  if (r.attempted === 0 && r.resolved === 0) return { status: "NO_WORK" };
  return { status: "SUCCESS", summary };
};

/**
 * Overdue outcomes: raise/resolve "outcome overdue" alerts (and the long-overdue escalation) for one workspace.
 * An outcome becomes overdue by time passing, so this is the explicit scheduled process (never a read path).
 */
const outcomeOverdueScanHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) {
    throw new Error("outcome-overdue-scan task missing workspaceId — cannot enforce workspace isolation");
  }
  const r = await scanOverdueOutcomeAlertsForWorkspace(context.workspaceId, new Date());
  if (!r.recipientFound) return { status: "PARTIAL_FAILURE", summary: "No active workspace owner to receive overdue-outcome alerts." };
  const summary = `${r.attempted} overdue outcome(s): ${r.created} alert(s) created, ${r.reactivated} reactivated, ${r.alreadyActive} already active, ${r.escalated} escalated; ${r.resolved} resolved${r.moreRemaining ? " (more remain for the next scan)" : ""}`;
  if (r.failed > 0) return { status: "PARTIAL_FAILURE", summary: `${r.failed} overdue-outcome alert(s) could not be raised or resolved (${summary}).` };
  if (r.attempted === 0 && r.resolved === 0) return { status: "NO_WORK" };
  return { status: "SUCCESS", summary };
};

/** Opt-in daily briefing: one consolidated in-app briefing per opted-in owner per day (never a read path). */
const dailyBriefHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) {
    throw new Error("daily-brief task missing workspaceId — cannot enforce workspace isolation");
  }
  const r = await raiseDailyBriefsForWorkspace(context.workspaceId, new Date());
  const summary = `${r.recipients} opted-in owner(s): ${r.created} briefing(s) raised, ${r.alreadyRaised} already raised, ${r.skippedEmpty} skipped (nothing to report); ${r.resolvedPrior} earlier briefing(s) superseded`;
  if (r.failed > 0) return { status: "PARTIAL_FAILURE", summary: `${r.failed} briefing(s) could not be raised (${summary}).` };
  if (r.recipients === 0 || (r.created === 0 && r.resolvedPrior === 0)) return { status: "NO_WORK" };
  return { status: "SUCCESS", summary };
};

/**
 * Plan-quota crash recovery: return the unsettled units of this workspace's quota reservations that
 * expired without being finalized (see reconcileExpiredCapabilityReservations). Settled units are kept;
 * idempotent, so a retried or duplicated task returns nothing twice. A full batch means more may remain;
 * the next producer scan enqueues them again.
 */
const quotaReservationSweepHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) {
    throw new Error("quota-reservation-sweep task missing workspaceId — cannot enforce workspace isolation");
  }
  const result = await reconcileExpiredCapabilityReservations(context.workspaceId, new Date());
  if (result.examined === 0) return { status: "NO_WORK" };
  return {
    status: "SUCCESS",
    summary: `${result.finalized} abandoned plan-quota reservation(s) finalized; ${result.unitsReturned} unit(s) returned.`,
    counts: { examined: result.examined, finalized: result.finalized, unitsReturned: result.unitsReturned },
  };
};

/**
 * Monitoring of delegated work: assignments past their due date that were never executed are marked stalled and
 * routed into governed reassessment (evaluateStallDetection is idempotent: a stalled row is not re-detected).
 */
const assignmentMonitorHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) {
    throw new Error("assignment-monitor task missing workspaceId — cannot enforce workspace isolation");
  }
  const { stalled } = await evaluateStallDetection({ workspaceId: context.workspaceId, actorId: SCHEDULER_SYSTEM_ACTOR });
  if (stalled.length === 0) return { status: "NO_WORK" };
  return { status: "SUCCESS", summary: `${stalled.length} overdue assignment(s) marked stalled and sent to reassessment.`, counts: { stalled: stalled.length } };
};

/** Recovers verified outcomes whose reassessment/learning side effects failed (state-driven gap, never throws). */
const outcomeSideEffectRecoveryHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) throw new Error("outcome-side-effect-recovery task missing workspaceId — cannot enforce workspace isolation");
  const r = await recoverVerifiedOutcomeSideEffects(context.workspaceId, SCHEDULER_SYSTEM_ACTOR);
  if (r.errors.length > 0) return { status: "PARTIAL_FAILURE", summary: `${r.errors.length} of ${r.gapsFound} outcome side-effect gap(s) not recovered: ${r.errors.slice(0, 3).join("; ")}`, counts: { gapsFound: r.gapsFound, recovered: r.recovered, errors: r.errors.length } };
  if (r.gapsFound === 0) return { status: "NO_WORK" };
  return { status: "SUCCESS", counts: { gapsFound: r.gapsFound, recovered: r.recovered } };
};

/** Re-drives rejected-approval rescope signals whose delivery did not complete (state-driven, idempotent per approval). */
const approvalSignalRecoveryHandler: TaskHandler = async (_payload, context): Promise<HandlerResult> => {
  if (!context.workspaceId) throw new Error("approval-signal-recovery task missing workspaceId — cannot enforce workspace isolation");
  const n = await recoverPendingApprovalSignals(context.workspaceId, SCHEDULER_SYSTEM_ACTOR);
  if (n === 0) return { status: "NO_WORK" };
  return { status: "SUCCESS", counts: { recovered: n } };
};

/** The one production handler registry — pass to processDue() unmodified. */
export function getProductionTaskHandlers(): Map<string, TaskHandler> {
  return new Map<string, TaskHandler>([
    [TASK_NAME_ALERT_EMAIL_RETRY, alertEmailRetryHandler],
    [TASK_NAME_FINANCE_LEARNING_BRIDGE, financeLearningBridgeHandler],
    [TASK_NAME_REASSESSMENT_SCAN, reassessmentScanHandler],
    [TASK_NAME_RISK_REVIEW_SCAN, riskReviewScanHandler],
    [TASK_NAME_APPROVAL_PENDING_SCAN, approvalPendingScanHandler],
    [TASK_NAME_OUTCOME_OVERDUE_SCAN, outcomeOverdueScanHandler],
    [TASK_NAME_DAILY_BRIEF, dailyBriefHandler],
    [TASK_NAME_QUOTA_RESERVATION_SWEEP, quotaReservationSweepHandler],
    [TASK_NAME_ASSIGNMENT_MONITOR, assignmentMonitorHandler],
    [TASK_NAME_OUTCOME_SIDE_EFFECT_RECOVERY, outcomeSideEffectRecoveryHandler],
    [TASK_NAME_APPROVAL_SIGNAL_RECOVERY, approvalSignalRecoveryHandler],
    // QuickBooks Online V1 read-only synchronisation (see src/services/quickbooks/qbo-sync-scheduling.ts).
    [TASK_NAME_QBO_SYNC, createQboSyncTaskHandler(() => ({ env: process.env }))],
    // Unattended first read once canonical evidence is sufficient (see src/services/owner-first-run/first-diagnosis-scheduling.ts).
    [TASK_NAME_FIRST_DIAGNOSIS, firstDiagnosisTaskHandler],
    // Deferred governed re-evaluation of a newly blocked action (see src/services/action-reevaluation-scheduling.ts).
    [TASK_NAME_ACTION_BLOCKER_REEVALUATION, actionBlockerReEvaluationHandler],
    // Missed-webhook recovery for lapsed Paddle subscriptions (see src/services/billing/paddle-reconcile.service.ts).
    [TASK_NAME_PADDLE_RECONCILE, paddleReconcileTaskHandler],
  ]);
}
