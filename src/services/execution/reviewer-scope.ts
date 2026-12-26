/**
 * Independent verification must stay inside the reviewer's business scope (A-08 GAP-3). A reviewer is a restricted member: when a
 * task's business has active sites they must be scoped to one of them (owner/admin are portfolio-wide), exactly the rule the
 * work-breakdown and assignment paths already apply through assertBusinessEligibility. No new authorization concept: reuse only.
 * An out-of-scope proof is answered exactly like a proof that does not exist, so a proof id is never an existence oracle.
 */
import { db } from "@/lib/db";
import { BadRequestError } from "@/infra/errors";
import { assertBusinessEligibility } from "@/services/execution/process-task-delegation.service";

export async function reviewerMayReviewBusiness(workspaceId: string, reviewerId: string, businessId: string | null): Promise<boolean> {
  try {
    await assertBusinessEligibility(db as never, workspaceId, businessId, reviewerId, null);
    return true;
  } catch (e) {
    if (e instanceof BadRequestError) return false;
    throw e;
  }
}

/** Business of the delegated task a proof belongs to (null when the task has no process source / business). */
export async function businessOfDelegatedTasks(workspaceId: string, taskIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!taskIds.length) return out;
  const tasks = await db.delegatedTask.findMany({ where: { workspaceId, id: { in: taskIds } }, select: { id: true, processExecutionTaskKey: true } });
  const keys = [...new Set(tasks.map((t: { processExecutionTaskKey: string | null }) => t.processExecutionTaskKey).filter((k: string | null): k is string => !!k))];
  const sources = keys.length ? await db.processExecutionTask.findMany({ where: { workspaceId, taskKey: { in: keys } }, select: { taskKey: true, businessId: true } }) : [];
  const bizByKey = new Map<string, string | null>(sources.map((s: { taskKey: string; businessId: string | null }) => [s.taskKey, s.businessId]));
  for (const t of tasks as Array<{ id: string; processExecutionTaskKey: string | null }>) out.set(t.id, t.processExecutionTaskKey ? (bizByKey.get(t.processExecutionTaskKey) ?? null) : null);
  return out;
}
