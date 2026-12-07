/**
 * Measured owner workload: what the owner had to decide versus what OpsIQ (standing instructions, approval memory,
 * automation) or a delegate handled, over two consecutive windows. Counts only — read from the persisted attention
 * events and delegated assignments (existing stores). No minutes, no money and no "saving" is ever inferred; a window
 * with nothing recorded reports null, not zero progress.
 */
import { db } from "@/lib/db";

export interface WorkloadWindow {
  from: string;
  to: string;
  /** Attention events that REQUIRED an owner decision (a request for attention, not a completed decision). */
  decisionsRequested: number;
  /** Owner approval requests actually decided in the window (decidedAt set by a person). */
  decisionsCompleted: number;
  /** Events OpsIQ handled WITHOUT needing the owner (handled and not decision-required). */
  handledByOpsIQ: number;
  /** Events flagged both decision-required and handled: counted once, in decisionsRequested only. */
  overlapping: number;
  /** All attention events in the window: the business-activity volume the counts above sit inside. */
  activityVolume: number;
  /** decisionsRequested / (decisionsRequested + handledByOpsIQ); null when nothing was recorded. */
  ownerShare: number | null;
  delegated: number;
  delegatedCompleted: number;
}
export interface OwnerWorkloadMeasure {
  basis: "counted";
  windowDays: number;
  current: WorkloadWindow;
  previous: WorkloadWindow;
  /** current − previous requested decisions; null when either window recorded nothing. Compare with activityVolume: a quieter week is not a reduction. */
  decisionsRequestedChange: number | null;
  /** current − previous owner share (the activity-normalised comparison); null unless both shares are known. */
  ownerShareChange: number | null;
}

async function windowCounts(workspaceId: string, from: Date, to: Date): Promise<WorkloadWindow> {
  const range = { gte: from, lt: to };
  const [decisionsRequested, handledOnly, overlapping, activityVolume, decisionsCompleted, delegated, delegatedCompleted] = await Promise.all([
    db.ownerAttentionEvent.count({ where: { workspaceId, createdAt: range, ownerDecisionRequired: true } }),
    db.ownerAttentionEvent.count({ where: { workspaceId, createdAt: range, handledByOpsIQ: true, ownerDecisionRequired: false } }),
    db.ownerAttentionEvent.count({ where: { workspaceId, createdAt: range, handledByOpsIQ: true, ownerDecisionRequired: true } }),
    db.ownerAttentionEvent.count({ where: { workspaceId, createdAt: range } }),
    db.ownerApprovalRequest.count({ where: { workspaceId, decidedAt: range, decidedById: { not: null } } }),
    db.ownerActionAssignment.count({ where: { workspaceId, createdAt: range } }),
    db.ownerActionAssignment.count({ where: { workspaceId, status: "COMPLETED", updatedAt: range } }),
  ]);
  const base = decisionsRequested + handledOnly;
  return { from: from.toISOString(), to: to.toISOString(), decisionsRequested, decisionsCompleted, handledByOpsIQ: handledOnly, overlapping, activityVolume, ownerShare: base > 0 ? decisionsRequested / base : null, delegated, delegatedCompleted };
}

export async function measureOwnerWorkload(workspaceId: string, now: Date = new Date(), windowDays = 7): Promise<OwnerWorkloadMeasure> {
  const ms = windowDays * 86400000;
  const split = new Date(now.getTime() - ms);
  const [current, previous] = await Promise.all([
    windowCounts(workspaceId, split, new Date(now.getTime() + 1)),
    windowCounts(workspaceId, new Date(split.getTime() - ms), split),
  ]);
  const recorded = (w: WorkloadWindow) => w.activityVolume + w.delegated + w.decisionsCompleted > 0;
  const both = recorded(current) && recorded(previous);
  return {
    basis: "counted", windowDays, current, previous,
    decisionsRequestedChange: both ? current.decisionsRequested - previous.decisionsRequested : null,
    ownerShareChange: current.ownerShare !== null && previous.ownerShare !== null ? current.ownerShare - previous.ownerShare : null,
  };
}
