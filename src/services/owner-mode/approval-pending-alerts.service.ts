/**
 * Approval-waiting alerts (G3, approvals): a pending approval is an owner decision that is blocking governed
 * work, so the workspace owner gets one idempotent in-app alert per PENDING request, resolved when it is decided.
 * It is a state-driven scan run by the scheduler (never a read path), the same pattern as the overdue-risk scan:
 * alerts are raised and resolved as the scheduler (a system event), and every raise/resolve commits with its
 * audit event through the shared alert service. No new notification channel and no email: delivery stays on
 * the existing Alert rows.
 */
import { db } from "@/lib/db";
import { logger } from "@/infra/logger";
import { Prisma } from "@/generated/prisma/client";
import { SCHEDULER_SYSTEM_ACTOR, toAuditActor } from "@/domain/owner-budget/system-actor";
import { raiseIdempotentAlert, resolveIdempotentAlerts, type IdempotentAlertOutcome } from "@/services/alerts/alert-service";

export const APPROVAL_PENDING_ALERT_PREFIX = "approval_pending_";
const MAX_PER_SCAN = 200;

export interface ApprovalPendingAlertResult {
  recipientFound: boolean;
  attempted: number;
  created: number;
  reactivated: number;
  alreadyActive: number;
  resolved: number;
  failed: number;
}

export const approvalPendingAlertKey = (approvalId: string): string => `${APPROVAL_PENDING_ALERT_PREFIX}${approvalId}`;

function messageFor(actionDomain: string | null): string {
  return actionDomain ? `Approval waiting for your decision: ${actionDomain}` : "Approval waiting for your decision";
}

export async function scanPendingApprovalAlertsForWorkspace(workspaceId: string, now: Date = new Date()): Promise<ApprovalPendingAlertResult> {
  const result: ApprovalPendingAlertResult = { recipientFound: false, attempted: 0, created: 0, reactivated: 0, alreadyActive: 0, resolved: 0, failed: 0 };
  const owner = await db.workspaceMembership.findFirst({
    where: { workspaceId, role: "owner", isActive: true, removedAt: null },
    orderBy: { addedAt: "asc" },
    select: { userId: true },
  });
  if (!owner) return result;
  result.recipientFound = true;

  // Selection is "pending requests that still NEED an alert" (no open alert for them), oldest first, bounded.
  // Selecting the oldest pending requests unconditionally would starve everything newer once more than
  // MAX_PER_SCAN requests stay pending: the same oldest rows (already alerted) would fill every batch. Excluding
  // already-alerted requests in SQL makes every scan advance, so any backlog is fully alerted in
  // ceil(backlog / MAX_PER_SCAN) scans while each scan stays bounded. QA-blueprint (fixture) businesses never
  // raise a real owner-visible alert.
  const pending = await (db as unknown as Pick<Prisma.TransactionClient, "$queryRaw">).$queryRaw<Array<{ id: string; actionDomain: string | null }>>(Prisma.sql`
    SELECT ar.id AS "id", ar.action_domain AS "actionDomain"
    FROM owner_approval_requests ar
    WHERE ar.workspace_id = ${workspaceId}::uuid
      AND ar.status = 'PENDING'
      AND NOT EXISTS (SELECT 1 FROM owner_businesses b WHERE b.id = ar.business_id AND b.is_fixture_business)
      AND NOT EXISTS (
        SELECT 1 FROM alerts a
        WHERE a.workspace_id = ar.workspace_id AND a.resolved_at IS NULL
          AND a.idempotency_key = ${APPROVAL_PENDING_ALERT_PREFIX} || ar.id::text)
    ORDER BY ar.created_at ASC, ar.id ASC
    LIMIT ${MAX_PER_SCAN}`);

  const count: Record<IdempotentAlertOutcome, "created" | "reactivated" | "alreadyActive"> = { created: "created", reactivated: "reactivated", already_active: "alreadyActive" };
  for (const req of pending) {
    result.attempted++;
    try {
      const { outcome }: { outcome: IdempotentAlertOutcome } = await db.$transaction((tx: Prisma.TransactionClient) =>
        raiseIdempotentAlert(tx, {
          workspaceId, userId: owner.userId, type: "blocked", channel: "in_app", severity: "medium",
          message: messageFor(req.actionDomain), entityType: "OwnerApprovalRequest", entityId: req.id,
          idempotencyKey: approvalPendingAlertKey(req.id), auditActor: toAuditActor(SCHEDULER_SYSTEM_ACTOR),
        }, now)
      );
      result[count[outcome]]++;
    } catch (error) {
      result.failed++;
      logger.warn("Approval-waiting alert could not be raised", { workspaceId, approvalId: req.id, error: error instanceof Error ? error.name : "unknown" });
    }
  }

  // Resolve the open alerts of requests that are no longer pending (decided, withdrawn). Selected in SQL as
  // "open alert whose request is not PENDING" so a bounded list can neither leave a stale alert behind forever
  // (the oldest still-valid alerts cannot crowd it out) nor grow unbounded: at most MAX_PER_SCAN per scan.
  const staleRows = await (db as unknown as Pick<Prisma.TransactionClient, "$queryRaw">).$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT substring(a.idempotency_key FROM ${APPROVAL_PENDING_ALERT_PREFIX.length + 1}::int) AS "id"
    FROM alerts a
    WHERE a.workspace_id = ${workspaceId}::uuid AND a.resolved_at IS NULL
      AND a.idempotency_key LIKE ${APPROVAL_PENDING_ALERT_PREFIX + "%"}
      AND NOT EXISTS (
        SELECT 1 FROM owner_approval_requests ar
        WHERE ar.workspace_id = a.workspace_id AND ar.status = 'PENDING'
          AND ar.id::text = substring(a.idempotency_key FROM ${APPROVAL_PENDING_ALERT_PREFIX.length + 1}::int))
    ORDER BY a.created_at ASC
    LIMIT ${MAX_PER_SCAN}`);
  const stale = staleRows.map((r) => r.id);
  if (stale.length > 0) {
    try {
      result.resolved += await db.$transaction((tx: Prisma.TransactionClient) =>
        resolveIdempotentAlerts(tx, { workspaceId, idempotencyKeys: stale.map(approvalPendingAlertKey), auditActor: toAuditActor(SCHEDULER_SYSTEM_ACTOR), reason: "approval_decided" }, now)
      );
    } catch (error) {
      result.failed++;
      logger.warn("Stale approval-waiting alerts could not be resolved", { workspaceId, error: error instanceof Error ? error.name : "unknown" });
    }
  }
  return result;
}
