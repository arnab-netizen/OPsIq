/**
 * Activation context: what is switched on for this workspace right now, composed from the existing stores only —
 * standing policies (active / expired / revoked / superseded), delegated work and its bottlenecks, open reassessments,
 * and the measured workload split. Read-only, workspace-scoped; no new source of truth.
 */
import { db } from "@/lib/db";
import { getBottleneckSummary } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { measureOwnerWorkload } from "@/services/owner-mode/owner-workload-measure.service";

const OPEN_REASSESSMENT_STATUSES = ["pending", "in_progress", "diagnosis_reopened", "corrective_action_issued", "blocked_awaiting_human_review"];

export async function getAutomationContext(workspaceId: string, now: Date = new Date()) {
  const [instructions, delegation, openAssigned, openReassessments, awaitingOwner, workload] = await Promise.all([
    db.ownerStandingInstruction.findMany({ where: { workspaceId }, select: { status: true, validUntil: true }, take: 1000 }),
    getBottleneckSummary({ workspaceId }),
    db.ownerActionAssignment.count({ where: { workspaceId, status: "ASSIGNED" } }),
    db.ownerReassessmentEvent.count({ where: { workspaceId, status: { in: OPEN_REASSESSMENT_STATUSES } } }),
    db.ownerAttentionEvent.count({ where: { workspaceId, ownerDecisionRequired: true, disposition: "owner_decision" } }),
    measureOwnerWorkload(workspaceId, now),
  ]);
  const expired = (i: { status: string; validUntil: Date | null }) => i.status === "active" && i.validUntil !== null && i.validUntil.getTime() <= now.getTime();
  return {
    standingPolicies: {
      active: instructions.filter((i: { status: string; validUntil: Date | null }) => i.status === "active" && !expired(i)).length,
      expired: instructions.filter(expired).length,
      revoked: instructions.filter((i: { status: string }) => i.status === "revoked").length,
      superseded: instructions.filter((i: { status: string }) => i.status === "superseded").length,
    },
    delegation: { open: openAssigned, stalled: delegation.stalled, failed: delegation.failed, completed: delegation.completed },
    reassessment: { open: openReassessments },
    ownerDecisionsRaised: awaitingOwner,
    workload: workload.current,
  };
}
