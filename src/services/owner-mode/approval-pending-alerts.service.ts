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
import type { Prisma } from "@/generated/prisma/client";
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

  // A QA blueprint's business must never raise a real owner-visible alert.
  const fixtureBusinesses: Array<{ id: string }> = await db.ownerBusiness.findMany({ where: { workspaceId, isFixtureBusiness: true }, select: { id: true } });
  const fixtureIds = fixtureBusinesses.map((b) => b.id);
  const pending: Array<{ id: string; actionDomain: string | null }> = await db.ownerApprovalRequest.findMany({
    where: { workspaceId, status: "PENDING", ...(fixtureIds.length > 0 ? { businessId: { notIn: fixtureIds } } : {}) },
    select: { id: true, actionDomain: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_PER_SCAN,
  });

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

  // Resolve the open alerts of requests that are no longer pending (decided, withdrawn): read from the open alerts
  // themselves so a bounded pending list can never leave a stale one behind.
  const open: Array<{ idempotencyKey: string | null }> = await db.alert.findMany({
    where: { workspaceId, resolvedAt: null, idempotencyKey: { startsWith: APPROVAL_PENDING_ALERT_PREFIX } },
    select: { idempotencyKey: true },
    orderBy: { createdAt: "asc" },
    take: 1000,
  });
  const openIds = [...new Set(open.map((a) => String(a.idempotencyKey).slice(APPROVAL_PENDING_ALERT_PREFIX.length)))];
  const stillPending: Array<{ id: string }> = openIds.length > 0
    ? await db.ownerApprovalRequest.findMany({ where: { workspaceId, id: { in: openIds }, status: "PENDING" }, select: { id: true } })
    : [];
  const pendingSet = new Set(stillPending.map((r) => r.id));
  const stale = openIds.filter((id) => !pendingSet.has(id));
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
