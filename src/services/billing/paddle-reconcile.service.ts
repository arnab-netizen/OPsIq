/**
 * Missed-webhook recovery. A local Paddle subscription whose paid period (+ the existing grace) has lapsed without a renewal/cancel
 * webhook is re-read from the provider and applied through the SAME event path as a webhook (stale-event guard, tenant resolution,
 * audit), so a lost delivery can neither keep access open nor deny a genuinely renewed customer. Read-only toward the provider.
 */
import { db } from "@/lib/db";
import { DatabaseSchedulerProvider } from "@/infra/scheduler";
import type { HandlerResult, TaskHandler } from "@/infra/scheduler";
import { PAST_DUE_GRACE_DAYS } from "@/domain/billing/paddle";
import { getSubscription } from "@/services/billing/paddle-client";
import { processPaddleEvent } from "@/services/billing/paddle-webhook.service";

export const TASK_NAME_PADDLE_RECONCILE = "paddle-subscription-reconcile";
const MAX_PER_SCAN = 50;

/** Re-read one subscription from the provider and apply it as a subscription.updated event. */
export async function reconcilePaddleSubscription(paddleSubscriptionId: string): Promise<string> {
  const data = await getSubscription(paddleSubscriptionId);
  const at = typeof data.updated_at === "string" ? data.updated_at : new Date().toISOString();
  return processPaddleEvent({
    event_id: `reconcile_${paddleSubscriptionId}_${at}`,
    event_type: "subscription.updated",
    occurred_at: at,
    data,
  });
}

/** Producer: one idempotent task per lapsed local subscription (per day), bounded. */
export async function enqueueDuePaddleReconcileTasks(now: Date = new Date()): Promise<{ candidatesFound: number; enqueued: number }> {
  const cutoff = new Date(now.getTime() - PAST_DUE_GRACE_DAYS * 86400000);
  const lapsed = await db.subscription.findMany({
    where: { paddleSubscriptionId: { not: null }, status: { in: ["active", "past_due"] }, currentPeriodEnd: { lt: cutoff } },
    select: { paddleSubscriptionId: true, billingAccount: { select: { workspaceId: true } } },
    take: MAX_PER_SCAN,
    orderBy: { currentPeriodEnd: "asc" },
  }) as { paddleSubscriptionId: string; billingAccount: { workspaceId: string } }[];
  const scheduler = new DatabaseSchedulerProvider();
  const day = now.toISOString().slice(0, 10);
  for (const s of lapsed) {
    await scheduler.schedule({
      taskName: TASK_NAME_PADDLE_RECONCILE, payload: { paddleSubscriptionId: s.paddleSubscriptionId }, scheduledFor: now, maxAttempts: 3,
      workspaceId: s.billingAccount.workspaceId, idempotencyKey: `${TASK_NAME_PADDLE_RECONCILE}:${s.paddleSubscriptionId}:${day}`,
    });
  }
  return { candidatesFound: lapsed.length, enqueued: lapsed.length };
}

export const paddleReconcileTaskHandler: TaskHandler = async (payload): Promise<HandlerResult> => {
  const id = payload?.paddleSubscriptionId;
  if (typeof id !== "string" || !id.startsWith("sub_")) throw new Error("paddle-subscription-reconcile payload missing paddleSubscriptionId");
  const outcome = await reconcilePaddleSubscription(id);
  return { status: "SUCCESS", summary: `reconciled ${id}: ${outcome}` };
};
