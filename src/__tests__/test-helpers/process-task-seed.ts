import { randomUUID } from "crypto";
import { db } from "@/lib/db";

/**
 * Seeds the trusted server-side fact a delegated approval needs: a canonical process-execution task for the action with a
 * RECORDED zero cost estimate and no owner-approval requirement. `costEstimate: null` models "exposure unknown".
 */
export function seedProcessTask(o: { workspaceId: string; businessId: string; taskKey: string; costEstimate?: number | null; approvalLevel?: string }) {
  return db.processExecutionTask.create({ data: {
    id: randomUUID(), workspaceId: o.workspaceId, businessId: o.businessId, taskKey: o.taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "routine-check",
    executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: o.approvalLevel ?? "NONE", status: "PROPOSED", requiredEvidence: ["note"], evidenceRefs: [],
    completionCriteria: "Done.", reassessmentTrigger: "Re-check.", riskIfIgnored: "Drift.", ownerVisibleSummary: "Routine check",
    severity: "LOW", priorityRank: 3, costEstimate: o.costEstimate === undefined ? 0 : o.costEstimate, updatedAt: new Date() } as never });
}
