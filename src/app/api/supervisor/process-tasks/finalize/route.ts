/**
 * POST /api/supervisor/process-tasks/finalize  { delegatedTaskId }
 * Routine closure of a delegated process task by a supervisor who holds gep:approve_routine_completion (TASK_FINALIZE).
 * No gate logic here: package completeness, accepted proof, the owner-approval boundary (completeProcessTask refuses a
 * non-owner for OWNER_APPROVAL_REQUIRED work) and separation of duty live in finalizeDelegatedProcessTask. Outcome
 * verification stays owner-only and is not reachable from this route.
 */
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { finalizeDelegatedProcessTask } from "@/services/execution/process-task-delegation.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({ delegatedTaskId: z.string().uuid() });

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, bodySchema);
    const r = await finalizeDelegatedProcessTask({ workspaceId: ctx.verifiedWorkspaceId, delegatedTaskId: input.delegatedTaskId, actorId: ctx.verifiedActorId, actorRole: "manager", requireIndependentFinalizer: true, enforceActorScope: true });
    return canonicalJson(r, { status: r.ok ? 200 : r.code === "SEPARATION_OF_DUTY" || r.code === "OUT_OF_SCOPE" ? 403 : 409 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.TASK_FINALIZE], requireWorkspace: true }
);
