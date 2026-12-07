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
  ownerDecisions: number;
  handledByOpsIQ: number;
  /** ownerDecisions / (ownerDecisions + handledByOpsIQ); null when nothing was recorded. */
  ownerShare: number | null;
  delegated: number;
  delegatedCompleted: number;
}
export interface OwnerWorkloadMeasure {
  basis: "counted";
  windowDays: number;
  current: WorkloadWindow;
  previous: WorkloadWindow;
  /** current − previous owner decisions (negative = the owner decided less); null when either window recorded nothing. */
  ownerDecisionsChange: number | null;
}

async function windowCounts(workspaceId: string, from: Date, to: Date): Promise<WorkloadWindow> {
  const range = { gte: from, lt: to };
  const [ownerDecisions, handledByOpsIQ, delegated, delegatedCompleted] = await Promise.all([
    db.ownerAttentionEvent.count({ where: { workspaceId, createdAt: range, ownerDecisionRequired: true } }),
    db.ownerAttentionEvent.count({ where: { workspaceId, createdAt: range, handledByOpsIQ: true } }),
    db.ownerActionAssignment.count({ where: { workspaceId, createdAt: range } }),
    db.ownerActionAssignment.count({ where: { workspaceId, status: "COMPLETED", updatedAt: range } }),
  ]);
  const handled = ownerDecisions + handledByOpsIQ;
  return { from: from.toISOString(), to: to.toISOString(), ownerDecisions, handledByOpsIQ, ownerShare: handled > 0 ? ownerDecisions / handled : null, delegated, delegatedCompleted };
}

export async function measureOwnerWorkload(workspaceId: string, now: Date = new Date(), windowDays = 7): Promise<OwnerWorkloadMeasure> {
  const ms = windowDays * 86400000;
  const split = new Date(now.getTime() - ms);
  const [current, previous] = await Promise.all([
    windowCounts(workspaceId, split, new Date(now.getTime() + 1)),
    windowCounts(workspaceId, new Date(split.getTime() - ms), split),
  ]);
  const recorded = (w: WorkloadWindow) => w.ownerDecisions + w.handledByOpsIQ + w.delegated > 0;
  return { basis: "counted", windowDays, current, previous, ownerDecisionsChange: recorded(current) && recorded(previous) ? current.ownerDecisions - previous.ownerDecisions : null };
}
